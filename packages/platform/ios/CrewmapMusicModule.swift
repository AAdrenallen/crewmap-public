import ExpoModulesCore
import MediaPlayer
import UIKit

/**
 * D148: the iOS Music app as the crew queue's player, through `MPMusicPlayerController.systemMusicPlayer` (no MusicKit
 * entitlement, only `NSAppleMusicUsageDescription`). It plays Apple Music catalog songs by store id (the iTunes trackId
 * guests send), lists the user's library playlists, and reports the now-playing item so the shared track-end detector
 * advances the queue. Track info stays on this phone. Unverified: written without a Mac; compiled by the first EAS /
 * Xcode build.
 */
public class CrewmapMusicModule: Module {
  private var observing = false
  private var tokens: [NSObjectProtocol] = []

  private static func authString(_ s: MPMediaLibraryAuthorizationStatus) -> String {
    switch s {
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

  private static var player: MPMusicPlayerController { MPMusicPlayerController.systemMusicPlayer }

  private static let artLock = NSLock()
  private static var lastArtKey: String?
  private static var lastArtUri: String?
  private static var artInFlightKey: String?

  private static func sanitizeArtKey(_ raw: String) -> String {
    let cleaned = raw.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    return cleaned.isEmpty ? "item" : String(cleaned.prefix(40))
  }

  private static func nowPlayingArt(_ item: MPMediaItem) -> String? {
    let rawKey = item.playbackStoreID.isEmpty ? String(item.persistentID) : item.playbackStoreID
    let key = sanitizeArtKey(rawKey)
    artLock.lock()
    let cachedKey = lastArtKey
    let cachedUri = lastArtUri
    let inFlight = artInFlightKey
    artLock.unlock()
    if key == cachedKey, let uri = cachedUri, let u = URL(string: uri), FileManager.default.fileExists(atPath: u.path) {
      return uri
    }
    if inFlight == key { return nil }
    guard let art = item.artwork, let img = art.image(at: CGSize(width: 160, height: 160)) else {
      return nil
    }
    artLock.lock()
    artInFlightKey = key
    artLock.unlock()
    DispatchQueue.global(qos: .utility).async {
      defer {
        artLock.lock()
        if artInFlightKey == key { artInFlightKey = nil }
        artLock.unlock()
      }
      guard let data = img.jpegData(compressionQuality: 0.85) else { return }
      let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("music-art", isDirectory: true)
      try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let f = dir.appendingPathComponent("nowplaying-\(key).jpg")
      if let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
        for old in files where old.lastPathComponent.hasPrefix("nowplaying-") && old != f {
          try? FileManager.default.removeItem(at: old)
        }
      }
      guard (try? data.write(to: f, options: .atomic)) != nil else { return }
      artLock.lock()
      lastArtKey = key
      lastArtUri = f.absoluteString
      artLock.unlock()
    }
    return nil
  }

  private static func clearNowPlayingArt() {
    artLock.lock()
    let had = lastArtUri != nil || lastArtKey != nil
    lastArtKey = nil
    lastArtUri = nil
    artInFlightKey = nil
    artLock.unlock()
    if had {
      DispatchQueue.global(qos: .utility).async {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("music-art", isDirectory: true)
        if let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
          for old in files where old.lastPathComponent.hasPrefix("nowplaying-") {
            try? FileManager.default.removeItem(at: old)
          }
        }
      }
    }
  }

  private static func nowPlaying() -> [String: Any]? {
    let p = player
    guard let item = p.nowPlayingItem else {
      clearNowPlayingArt()
      return nil
    }
    var d: [String: Any] = [
      "pkg": "music",
      "app": "Apple Music",
      "playing": p.playbackState == .playing,
      "canPrev": true,
      "canNext": true,
      "canNextPlaylist": false,
    ]
    if let t = item.title { d["title"] = t }
    if let a = item.artist { d["artist"] = a }
    if let uri = nowPlayingArt(item) { d["art"] = uri }
    if item.playbackDuration > 0 { d["duration"] = item.playbackDuration * 1000 }
    if !item.playbackStoreID.isEmpty { d["storeId"] = item.playbackStoreID }
    return d
  }

  private static func artFile(_ pl: MPMediaPlaylist) -> String? {
    guard let art = pl.representativeItem?.artwork, let img = art.image(at: CGSize(width: 300, height: 300)),
          let data = img.jpegData(compressionQuality: 0.8) else { return nil }
    let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("music-art", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let f = dir.appendingPathComponent("pl-\(pl.persistentID).jpg")
    guard (try? data.write(to: f, options: .atomic)) != nil else { return nil }
    return f.absoluteString
  }

  public func definition() -> ModuleDefinition {
    Name("CrewmapMusic")

    Events("onMusic")

    Function("auth") { () -> String in
      Self.authString(MPMediaLibrary.authorizationStatus())
    }

    AsyncFunction("requestAuth") { (promise: Promise) in
      MPMediaLibrary.requestAuthorization { s in promise.resolve(Self.authString(s)) }
    }

    // mode "now": plays at once; while something plays it is inserted next and skipped to, so the current queue
    // (a pinned playlist) resumes after it. mode "next": inserted after the current item only.
    AsyncFunction("playStoreId") { (id: String, mode: String, promise: Promise) in
      guard !id.isEmpty, id.count <= 15, id.allSatisfy({ $0.isASCII && $0.isNumber }) else {
        promise.resolve(false)
        return
      }
      DispatchQueue.main.async {
        let p = Self.player
        let d = MPMusicPlayerStoreQueueDescriptor(storeIDs: [id])
        if p.nowPlayingItem != nil {
          p.prepend(d)
          if mode == "now" {
            p.skipToNextItem()
            p.play()
          }
          promise.resolve(true)
        } else {
          p.setQueue(with: d)
          p.prepareToPlay { err in
            DispatchQueue.main.async {
              if err == nil { p.play() }
              promise.resolve(err == nil)
            }
          }
        }
      }
    }

    AsyncFunction("playlists") { (promise: Promise) in
      guard MPMediaLibrary.authorizationStatus() == .authorized else {
        promise.resolve([[String: Any]]())
        return
      }
      DispatchQueue.global(qos: .userInitiated).async {
        let lists = (MPMediaQuery.playlists().collections ?? []).compactMap { $0 as? MPMediaPlaylist }
        let out: [[String: Any]] = lists.prefix(60).map { pl in
          var d: [String: Any] = ["id": String(pl.persistentID), "title": pl.name ?? "", "count": pl.count]
          if let a = Self.artFile(pl) { d["art"] = a }
          return d
        }
        promise.resolve(out)
      }
    }

    AsyncFunction("playPlaylist") { (id: String, promise: Promise) in
      guard let pid = UInt64(id), MPMediaLibrary.authorizationStatus() == .authorized else {
        promise.resolve(false)
        return
      }
      DispatchQueue.main.async {
        let lists = (MPMediaQuery.playlists().collections ?? []).compactMap { $0 as? MPMediaPlaylist }
        guard let pl = lists.first(where: { $0.persistentID == pid }) else {
          promise.resolve(false)
          return
        }
        let p = Self.player
        p.setQueue(with: pl)
        p.play()
        promise.resolve(true)
      }
    }

    // MPMusicPlayerController is main-thread only: these run on the main queue.
    AsyncFunction("nowPlaying") { () -> [String: Any]? in
      Self.nowPlaying()
    }.runOnQueue(.main)

    AsyncFunction("control") { (action: String) -> Bool in
      let p = Self.player
      switch action {
      case "play": p.play()
      case "pause": p.pause()
      case "toggle": if p.playbackState == .playing { p.pause() } else { p.play() }
      case "next": p.skipToNextItem()
      case "previous": p.skipToPreviousItem()
      default: return false
      }
      return true
    }.runOnQueue(.main)

    OnStartObserving {
      DispatchQueue.main.async { [weak self] in
        guard let self = self, !self.observing else { return }
        self.observing = true
        let p = Self.player
        p.beginGeneratingPlaybackNotifications()
        let nc = NotificationCenter.default
        let names: [Notification.Name] = [.MPMusicPlayerControllerNowPlayingItemDidChange, .MPMusicPlayerControllerPlaybackStateDidChange]
        for n in names {
          self.tokens.append(nc.addObserver(forName: n, object: p, queue: .main) { [weak self] _ in
            self?.sendEvent("onMusic", Self.nowPlaying() ?? ["none": true])
          })
        }
        // Current state right away, so JS has it without a separate call.
        self.sendEvent("onMusic", Self.nowPlaying() ?? ["none": true])
      }
    }

    OnStopObserving {
      DispatchQueue.main.async { [weak self] in
        guard let self = self, self.observing else { return }
        self.observing = false
        for t in self.tokens { NotificationCenter.default.removeObserver(t) }
        self.tokens.removeAll()
        Self.player.endGeneratingPlaybackNotifications()
      }
    }
  }
}
