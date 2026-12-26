import CoreMotion
import ExpoModulesCore
import ImageIO
import UIKit

public class CrewmapPlatformModule: Module {
  private let activityManager = CMMotionActivityManager()
  private let activityQueue: OperationQueue = {
    let q = OperationQueue()
    q.name = "app.crewmap.platform.activity"
    q.maxConcurrentOperationCount = 1
    q.qualityOfService = .utility
    return q
  }()
  private let motionManager = CMMotionManager()
  private let imuQueue: OperationQueue = {
    let q = OperationQueue()
    q.name = "app.crewmap.platform.imu"
    q.maxConcurrentOperationCount = 1
    q.qualityOfService = .utility
    return q
  }()
  private let lock = NSLock()
  private var lastActivityDict: [String: Any]?
  private var lastActivityEmittedMs: Int64 = 0
  private var activityRunning = false
  private var imuRunning = false
  private var imuGravity: (Double, Double, Double) = (0, 0, 0)
  private var imuSeeded = false
  private var imuTs: [Double] = []
  private var imuMs: [Double] = []
  private var imuLastFlushUptimeMs: Double = 0
  private var cachedInteractive = true
  private var cachedLocked = false
  private var screenObserving = false

  private static func authString(_ status: CMAuthorizationStatus) -> String {
    switch status {
    case .authorized:
      return "granted"
    case .denied, .restricted:
      return "denied"
    case .notDetermined:
      return "undetermined"
    @unknown default:
      return "undetermined"
    }
  }

  public func definition() -> ModuleDefinition {
    Name("CrewmapPlatform")

    Events("onActivity", "onScreen", "onImu")

    OnCreate {
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        let interactive = UIApplication.shared.applicationState == .active
        let locked = !UIApplication.shared.isProtectedDataAvailable
        self.lock.lock()
        self.cachedInteractive = interactive
        self.cachedLocked = locked
        self.lock.unlock()
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(self.onUnlocked), name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        nc.addObserver(self, selector: #selector(self.onLocked), name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
        nc.addObserver(self, selector: #selector(self.onActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        nc.addObserver(self, selector: #selector(self.onBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
      }
    }

    // --- CoreMotion hardware activity (zero-GPS drive/walk/still transitions) ---

    Function("activityPermission") { () -> String in
      return Self.authString(CMMotionActivityManager.authorizationStatus())
    }

    AsyncFunction("requestActivityPermission") { (promise: Promise) in
      guard CMMotionActivityManager.isActivityAvailable() else {
        promise.resolve("granted")
        return
      }
      let current = CMMotionActivityManager.authorizationStatus()
      if current != .notDetermined {
        promise.resolve(Self.authString(current))
        return
      }
      let now = Date()
      self.activityManager.queryActivityStarting(from: now.addingTimeInterval(-1), to: now, to: .main) { _, _ in
        promise.resolve(Self.authString(CMMotionActivityManager.authorizationStatus()))
      }
    }

    AsyncFunction("startActivityUpdates") { (_: Int) -> Bool in
      guard CMMotionActivityManager.isActivityAvailable() else { return false }
      let status = CMMotionActivityManager.authorizationStatus()
      if status == .denied || status == .restricted { return false }
      self.lock.lock()
      let already = self.activityRunning && status == .authorized
      self.activityRunning = true
      self.lock.unlock()
      if already { return true }

      self.activityManager.startActivityUpdates(to: self.activityQueue) { [weak self] act in
        guard let self = self, let act = act else { return }
        let kind: String
        if act.automotive {
          kind = "automotive"
        } else if act.running {
          kind = "running"
        } else if act.cycling {
          kind = "cycling"
        } else if act.walking {
          kind = "walking"
        } else if act.stationary {
          kind = "still"
        } else {
          kind = "unknown"
        }
        let conf: Int
        switch act.confidence {
        case .high: conf = 100
        case .medium: conf = 75
        case .low: conf = 50
        @unknown default: conf = 50
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let payload: [String: Any] = ["activity": kind, "confidence": conf, "t": nowMs]
        self.lock.lock()
        self.activityRunning = true
        let prevKind = self.lastActivityDict?["activity"] as? String
        let prevEmitted = self.lastActivityEmittedMs
        self.lastActivityDict = payload
        let shouldEmit = kind != prevKind || (kind != "still" && nowMs - prevEmitted >= 15_000)
        if shouldEmit {
          self.lastActivityEmittedMs = nowMs
        }
        self.lock.unlock()
        // Deduplicate steady-state repeats; stationary devices stay silent instead of waking JS every 15 s.
        if shouldEmit {
          self.sendEvent("onActivity", payload)
        }
      }
      return true
    }

    AsyncFunction("stopActivityUpdates") { () -> Bool in
      self.lock.lock()
      let was = self.activityRunning
      self.activityRunning = false
      self.lock.unlock()
      if was {
        self.activityManager.stopActivityUpdates()
      }
      return true
    }

    Function("getLastActivity") { () -> [String: Any]? in
      self.lock.lock()
      defer { self.lock.unlock() }
      return self.lastActivityDict
    }

    // --- Hardware batched accelerometer-only IMU (avoids 9-axis Gyro+Mag fusion drain during drives) ---

    Function("imuSource") { () -> String? in
      return self.motionManager.isAccelerometerAvailable ? "accel" : nil
    }

    Function("imuStart") { (hz: Double) -> Bool in
      guard self.motionManager.isAccelerometerAvailable else { return false }
      let clampedHz = min(50.0, max(1.0, hz))
      self.stopImuInternal()
      self.lock.lock()
      self.imuRunning = true
      self.imuSeeded = false
      self.imuTs.removeAll(keepingCapacity: true)
      self.imuMs.removeAll(keepingCapacity: true)
      self.imuLastFlushUptimeMs = ProcessInfo.processInfo.systemUptime * 1000.0
      self.lock.unlock()
      self.motionManager.accelerometerUpdateInterval = 1.0 / clampedHz
      self.motionManager.startAccelerometerUpdates(to: self.imuQueue) { [weak self] data, _ in
        guard let self = self, let acc = data?.acceleration else { return }
        let g = 9.80665
        var x = acc.x * g
        var y = acc.y * g
        var z = acc.z * g
        // Fixed ~0.5 s gravity low-pass time constant regardless of sampling rate.
        let alpha = exp(-1.0 / (clampedHz * 0.5))
        let nowMs = Double(Date().timeIntervalSince1970 * 1000.0)
        let uptimeMs = ProcessInfo.processInfo.systemUptime * 1000.0
        var flush: [String: Any]?
        self.lock.lock()
        if !self.imuRunning {
          self.lock.unlock()
          return
        }
        if !self.imuSeeded {
          self.imuGravity = (x, y, z)
          self.imuSeeded = true
        }
        self.imuGravity.0 = alpha * self.imuGravity.0 + (1.0 - alpha) * x
        self.imuGravity.1 = alpha * self.imuGravity.1 + (1.0 - alpha) * y
        self.imuGravity.2 = alpha * self.imuGravity.2 + (1.0 - alpha) * z
        x -= self.imuGravity.0
        y -= self.imuGravity.1
        z -= self.imuGravity.2
        let mag = sqrt(x * x + y * y + z * z)
        self.imuTs.append(nowMs)
        self.imuMs.append(mag)
        if uptimeMs - self.imuLastFlushUptimeMs >= 250.0 || self.imuTs.count >= 64 {
          self.imuLastFlushUptimeMs = uptimeMs
          flush = ["t": self.imuTs, "m": self.imuMs, "src": "accel"]
          self.imuTs.removeAll(keepingCapacity: true)
          self.imuMs.removeAll(keepingCapacity: true)
        }
        self.lock.unlock()
        if let payload = flush {
          self.sendEvent("onImu", payload)
        }
      }
      return true
    }

    Function("imuStop") {
      self.stopImuInternal()
    }

    // --- True iOS screen lock / unlock state (lock-cached, never DispatchQueue.main.sync) ---

    Function("getScreenState") { () -> [String: Bool] in
      self.lock.lock()
      let interactive = self.cachedInteractive
      let locked = self.cachedLocked
      self.lock.unlock()
      return ["interactive": interactive, "locked": locked]
    }

    OnStartObserving("onScreen") {
      self.lock.lock()
      self.screenObserving = true
      self.lock.unlock()
    }

    OnStopObserving("onScreen") {
      self.lock.lock()
      self.screenObserving = false
      self.lock.unlock()
    }

    // --- Fast ImageIO / JPEG photo compressor (HEIC/PNG/WebP/JPEG -> EXIF-stripped JPEG <= maxBytes) ---

    AsyncFunction("photoCompress") { (uri: String, maxEdge: Int, maxBytes: Int) -> [String: Any]? in
      return Self.compressPhoto(uri: uri, maxEdge: max(64, maxEdge), maxBytes: max(4096, maxBytes))
    }

    OnDestroy {
      self.activityManager.stopActivityUpdates()
      self.stopImuInternal()
      NotificationCenter.default.removeObserver(self)
    }
  }

  private func stopImuInternal() {
    self.lock.lock()
    let was = self.imuRunning
    self.imuRunning = false
    self.imuTs.removeAll(keepingCapacity: false)
    self.imuMs.removeAll(keepingCapacity: false)
    self.lock.unlock()
    if was {
      self.motionManager.stopAccelerometerUpdates()
    }
  }

  private func emitScreen(_ kind: String, interactive: Bool? = nil, locked: Bool? = nil) {
    self.lock.lock()
    if let i = interactive { self.cachedInteractive = i }
    if let l = locked { self.cachedLocked = l }
    let obs = self.screenObserving
    self.lock.unlock()
    if obs {
      sendEvent("onScreen", ["kind": kind, "t": Int64(Date().timeIntervalSince1970 * 1000)])
    }
  }

  @objc private func onUnlocked() {
    emitScreen("unlocked", locked: false)
  }

  @objc private func onLocked() {
    emitScreen("screenOff", interactive: false, locked: true)
  }

  @objc private func onActive() {
    emitScreen("screenOn", interactive: true, locked: false)
  }

  @objc private func onBackground() {
    emitScreen("screenOff", interactive: false)
  }

  private static func loadImageSource(uri: String) -> CGImageSource? {
    // Only file:// or plain paths are accepted (DocumentPicker copies PhotoKit picks to cache; calling PHAsset read
    // APIs without NSPhotoLibraryUsageDescription triggers an iOS TCC SIGABRT crash).
    let url: URL
    if uri.hasPrefix("file://") {
      if let u = URL(string: uri) {
        url = u
      } else {
        let stripped = String(uri.dropFirst("file://".count))
        let decoded = stripped.removingPercentEncoding ?? stripped
        url = URL(fileURLWithPath: decoded)
      }
    } else if uri.contains("://") {
      return nil
    } else {
      url = URL(fileURLWithPath: uri)
    }
    return CGImageSourceCreateWithURL(url as CFURL, nil)
  }

  private static func compressPhoto(uri: String, maxEdge: Int, maxBytes: Int) -> [String: Any]? {
    guard let src = loadImageSource(uri: uri) else { return nil }
    let opts: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxEdge,
    ]
    guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
    var img = UIImage(cgImage: cg)
    var quality: CGFloat = 0.82
    var bestData: Data?
    var outW = cg.width
    var outH = cg.height

    while true {
      var done = false
      var failed = false
      autoreleasepool {
        guard let data = img.jpegData(compressionQuality: quality) else {
          failed = true
          return
        }
        if data.count <= maxBytes {
          bestData = data
          done = true
          return
        }
        if quality > 0.50 {
          quality -= 0.08
        } else {
          let nextW = Int((Double(outW) * 0.75).rounded())
          let nextH = Int((Double(outH) * 0.75).rounded())
          if nextW < 64 || nextH < 64 {
            failed = true
            return
          }
          let format = UIGraphicsImageRendererFormat()
          format.scale = 1
          format.opaque = true
          let renderer = UIGraphicsImageRenderer(size: CGSize(width: nextW, height: nextH), format: format)
          img = renderer.image { _ in
            img.draw(in: CGRect(x: 0, y: 0, width: nextW, height: nextH))
          }
          outW = nextW
          outH = nextH
          quality = 0.70
        }
      }
      if done || failed { break }
    }

    guard let finalData = bestData else { return nil }
    let outUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("crewmap-photo-\(UUID().uuidString).jpg")
    do {
      try finalData.write(to: outUrl, options: .atomic)
    } catch {
      return nil
    }
    return [
      "uri": outUrl.absoluteString,
      "width": outW,
      "height": outH,
      "bytes": finalData.count,
    ]
  }
}
