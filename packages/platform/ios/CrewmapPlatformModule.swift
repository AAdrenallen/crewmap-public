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
  private let lock = NSLock()
  private var lastActivityDict: [String: Any]?
  private var activityRunning = false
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

    Events("onActivity", "onScreen")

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
      if status == .authorized {
        self.activityRunning = true
      }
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
        let prevT = self.lastActivityDict?["t"] as? Int64 ?? 0
        self.lastActivityDict = payload
        self.lock.unlock()
        // Deduplicate steady-state repeats so JS is not woken every second while stationary.
        if kind != prevKind || nowMs - prevT >= 15_000 {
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
      NotificationCenter.default.removeObserver(self)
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

  private static func compressPhoto(uri: String, maxEdge: Int, maxBytes: Int) -> [String: Any]? {
    let url: URL
    if uri.hasPrefix("file://"), let u = URL(string: uri) {
      url = u
    } else {
      url = URL(fileURLWithPath: uri)
    }
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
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
