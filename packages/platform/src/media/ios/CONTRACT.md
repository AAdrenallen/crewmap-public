# iOS: MediaService
- **Native API:** none for other apps. `MPNowPlayingInfoCenter` only publishes *our own* now-playing info; iOS gives no
  API to read or control another app's session (Spotify, YouTube Music, …), and there is no split screen on iPhone.
- **Apple Music (D148):** `ios/CrewmapMusicModule.swift` (module `CrewmapMusic`) drives the Music app through
  `MPMusicPlayerController.systemMusicPlayer` (MediaPlayer, `NSAppleMusicUsageDescription`, no MusicKit entitlement):
  - `auth()` / `requestAuth()` → `MPMediaLibrary` authorisation.
  - `playStoreId(id, 'now' | 'next')` → `MPMusicPlayerStoreQueueDescriptor`; while something plays it is `prepend`ed (and
    skipped to for `now`), so a playing library playlist continues after it.
  - `playlists()` / `playPlaylist(id)` → `MPMediaQuery.playlists()` (persistent ids, art written to the cache as JPEG).
  - `nowPlaying()` + `onMusic` events (`NowPlayingItemDidChange`, `PlaybackStateDidChange`) feed `current()` /
    `onChange`, so the shared track-end detector (`shared/music/detect.ts`) advances the queue; `control()` maps
    play/pause/toggle/next/previous.
  - `hasAccess()` is true only when the module is present, authorised, and the player picked Apple Music (or Automatic).
  - Unverified: written without a Mac; the first Xcode / EAS build compiles it. Without it everything falls back to links.
- **Other apps:** `installed()` → apps from a fixed list whose URL scheme answers `canOpenURL` (schemes in
  `LSApplicationQueriesSchemes`). `playSearch()` opens the app's search URL (Spotify `spotify:search:`, YouTube Music
  `youtubemusic://search`, Apple Music `music://…/search`), `playUri()` opens an exact song link (`spotify:track:<id>`,
  `https://music.apple.com/…/song/<id>`). `openURL` only works while CrewMap is in the foreground; Next is manual.
- **Privacy:** same rule as Android: track info is never logged, stored or sent off-device.
- **Crew music queue:** an iPhone can be a guest (it sends song text and ids) and a player (Apple Music with the module:
  auto next; other apps: one tap per song and manual Next).
