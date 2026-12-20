# iOS parity and Android <-> iOS interop audit (2026-12-19)

**Status / what is left:** §0 to §4 are complete, including the music queue (§2) and the ordered fix list (§4).
Per the owner, this audit adds no new tests. Next: run the §4 fix items as separate agents (start with #1 under D137,
#3, then #4).

Scope: every shipped feature, its iOS status, how Android and iOS phones interoperate in one crew, and an ordered fix
list. Target: the owner's iPhone on SideStore with a **free Apple ID** (IPA from `.github/workflows/ios-sidestore.yml`).
D123 stands: no iOS nav overlay and no substitute for it.

Evidence labels (never "works" without one):
- **Test**: proven by a Vitest/Node test of the shared code path. Both OSes run the same JS bundle, but this is not a
  device run.
- **Modelled**: follows from code reading plus Apple/vendor docs. Nothing ran.
- **Unverified**: depends on iOS runtime behaviour that nobody has observed. No iPhone has run any build since the
  2026-12-13 IPA.

## 0. Free Apple ID: what the signing allows

Source: Apple, [Supported capabilities (iOS)](https://developer.apple.com/help/account/reference/supported-capabilities-ios).
The "Apple Developer" column is the free tier. Fetched 2026-12-19.

| Capability | Free | What it means for CrewMap |
|---|---|---|
| Background modes (location, audio, fetch, processing) | yes | Keeping the process alive with location is the only way to stay reachable. |
| Push notifications (APNs) | **no** | No silent push and no remote wake. The `remote-notification` background mode in `app.config.ts` does nothing. |
| Time Sensitive Notifications | **no** | `notify.ts` sets `interruptionLevel: 'timeSensitive'` for SOS. Without the entitlement it is delivered as `active` (Modelled). |
| Critical Alerts | not in the table (Apple grants it by request) | SOS cannot bypass Silent or Focus. |
| App groups | yes | A WidgetKit widget (D113) is possible. SideStore rewrites group ids when it refreshes ([SideStore FAQ](https://docs.sidestore.io/docs/faq)), so treat it as Unverified. |
| Access WiFi information | **no** | Without it, SSID reads ([CNCopyCurrentNetworkInfo](https://developer.apple.com/documentation/systemconfiguration/cncopycurrentnetworkinfo)) fail, so D105/D108 Wi-Fi place hashing has no iOS version. |
| Associated domains | **no** | No universal links. Invites stay on `crewmap://` / `crewmapdev://` custom schemes. |
| MusicKit (App ID service) | Modelled no | It is enabled in Certificates, Identifiers & Profiles ([MusicKit service](https://developer.apple.com/help/account/services/musickit)), which free accounts cannot edit. The plain MediaPlayer framework needs no capability. |
| SideStore limits | - | 3 active apps (SideStore counts as one), 10 App IDs per 7 days, refresh every 7 days ([SideStore FAQ](https://docs.sidestore.io/docs/faq)). Each app extension (widget) uses one more App ID. |

## 1. Feature inventory

How the iOS build gets each platform service: `packages/platform/src/impl.ios.ts`. Native iOS code is
`packages/platform/ios/CrewmapPlatformModule.swift` (activity, screen lock, photo compress, IMU).

**A. Shared TS. Runs on iOS without platform code** (Test for logic, Unverified on device): driving detection,
trips, scoring, stats, leaderboard (D56/D57), in-app navigation, route chooser, lanes, road warnings, tunnel/GPS-loss
(D94; IMU through `nativeIos.imuStart`), hazards and feeds (D61/D64/D70/D74/D95/D117/D120/D121), crews and invites,
chat (+ cards D88/D93), emotes, quips (D49), SOS wire (D73/D109), ring/ping wire, drive-along, convoy (D65/D96/D100/D110
topology), regroup (D90), meetup and arrive-together (D86/D115), pickup (D133), ETA share (D84/D97/D132), places and
arrivals (D89, fences capped at 20 in `tracking.ts`), trip memories (D68), ghost rider (D111), 3D postcards (D112),
walkie-horn (D110, same AAC), co-pilot logic (D107), low-battery last-known (D134), presence cadence (D124/D126/D128),
router, relays, group hub, replay cursors (D133-D136), offline maps (D79, Mapbox SDK on both), Supertonic TTS (CoreML EP),
explore (D87), parking (D67/D101), crew pulse data, music queue **guest** role and wire (D92).

**B-D. Platform-specific**

| Feature | Android | iOS today | Class | iOS API / limits | Free ID | Effort |
|---|---|---|---|---|---|---|
| Location + background (D124/D129) | FGS + patched expo-location | `location/ios.ts`, 4 profiles; `still` is never paused so the process stays alive | B | CLLocationManager `allowsBackgroundLocationUpdates` | yes | done; Unverified |
| Activity recognition | Activity API | Swift CMMotionActivityManager | B | - | yes | done |
| Geofences | 90 nearest | 20 nearest, re-sorted after a 2 km move | B | CoreLocation, max 20 ([doc](https://developer.apple.com/documentation/corelocation/monitoring-the-user-s-proximity-to-geographic-regions)); relaunches a non-running app | yes | done |
| Wake (ntfy / UnifiedPush) | distributor + sentinel socket | `wake/ios.ts`: BGAppRefresh (15 min minimum, at the system's discretion) | B (partial) | APNs is the only remote wake and is not available | **no APNs** | none possible; see §3 |
| Notifications (chat reply, actions) | channels | expo-notifications categories with text input | B | UNNotificationCategory | yes | done |
| Ongoing notification (D122 chip, D107 co-pilot bar) | ongoing | `postOngoing` sticky, passive | B | iOS has no ongoing notifications. A Live Activity (ActivityKit, local updates) would fit the **arrival chip only**, never nav (D123) | Modelled yes (needs a widget extension) | M |
| Phone-handling screen state (D17) | screen on/off | Swift protectedData lock/unlock | B (weaker) | - | yes | done |
| External nav launch | intents | `externalNav/ios.ts` (Apple Maps, Google Maps, Waze schemes) | B | URL schemes, `LSApplicationQueriesSchemes` | yes | done |
| Audio, TTS, clips, walkie | expo-audio | `audio/ios.ts` (duck / mix / doNotMix) | B | AVAudioSession | yes | done; background start Unverified |
| Photos, keys, crypto, WebRTC, haptics | - | shared adapters | B | Keychain, libsodium, react-native-webrtc | yes | done (Keychain caveat in §3) |
| Power / network | expo + NetWatch | expo-battery, expo-network | B | NWPathMonitor | yes | done |
| Crew music queue **player** (D92) | play-from-search + media session end detection | `media/ios.ts` opens a search page in Spotify, Apple Music or YT Music; Next is manual; `current()` is null | C (weak) | see §2 | partly | **M-H** |
| Wi-Fi place hash (D105/D108) | `WifiName.kt` | none (`platform.wifi` undefined; GPS fallback) | C | needs the wifi-info entitlement | **no** | not possible |
| Native caps diagnostics (D108) | `caps()` | none | C | - | yes | S (optional) |
| Crew pulse widget (D113) | AppWidget | `available()` false | C | WidgetKit extension + App Group | Modelled yes (+1 App ID) | H (new Xcode target via a config plugin) |
| Nav overlay (D123), alert bubble (D85) | SYSTEM_ALERT_WINDOW | none | D, by design | iOS cannot draw over other apps | - | never |
| External nav status reader (D25) | NotificationListener | none | D | iOS cannot read other apps' notifications | - | never |
| Third-party music remote / now-playing | MediaSession | none | D | `MPNowPlayingInfoCenter` only exposes **our own** app's info ([doc](https://developer.apple.com/documentation/mediaplayer/mpnowplayinginfocenter)) | - | never (Apple Music is the exception, §2) |
| SOS full-screen + DND bypass (D80) | full-screen intent + DND access | high-priority notification | D | Critical Alerts needs Apple approval; Time Sensitive needs a paid entitlement | **no** | never on a free ID |
| BLE convoy beacon (D69), Health | contract only | contract only | not shipped on either | - | - | - |

## 2. Crew music queue on iOS (D92)

**Recommendation for an iPhone player.** Use `MPMusicPlayerController.systemMusicPlayer`
([doc](https://developer.apple.com/documentation/mediaplayer/mpmusicplayercontroller/systemmusicplayer)). It controls
the Music app and keeps playing when CrewMap is in the background. Resolve each queued song to an Apple Music store id
with the iTunes Search API (`https://itunes.apple.com/search?term=…&entity=song&limit=5&country=<region>`, no key, about
20 calls/min, `trackId` = store id; [doc](https://performance-partners.apple.com/search-api)). Then call
`setQueue(with: [storeId])` + `play()`
([doc](https://developer.apple.com/documentation/mediaplayer/mpmusicplayercontroller/setqueue(with:)-8x6xb)). Detect
track end with `beginGeneratingPlaybackNotifications()` plus `MPMusicPlayerControllerNowPlayingItemDidChange` and
`PlaybackStateDidChange`, using `nowPlayingItem.playbackStoreID` and `playbackDuration`. These feed the existing
`shared/music/detect.ts` through `NowPlaying` (with `durationMs`), so the iPhone gets the Android-grade automatic Next.
No entitlement is needed, only `NSAppleMusicUsageDescription`
([doc](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapplemusicusagedescription))
and `MPMediaLibrary.requestAuthorization`. The player must have an Apple Music subscription (Modelled). When the player
prefers Spotify or YouTube Music, or has no subscription, keep today's URL path, improved as below.

| Candidate | Verdict on a free Apple ID |
|---|---|
| MediaPlayer `systemMusicPlayer` + iTunes Search | **Chosen.** No capability is needed. It plays and observes in the Music app, and playback survives CrewMap being suspended. The commands while CrewMap is only location-alive in the background are Unverified. |
| `applicationQueuePlayer` | Rejected: "When your app moves to the background, the music player stops playing" ([doc](https://developer.apple.com/documentation/mediaplayer/mpmusicplayercontroller/applicationqueueplayer)). |
| MusicKit `ApplicationMusicPlayer` / Apple Music API | Not possible: needs the MusicKit App ID service (developer portal, members only; Modelled). |
| Spotify iOS SDK (App Remote) | Rejected for v1. A Personal-tier app allows "the app owner and up to five other Spotify users" and "the app owner needs Spotify Premium" ([access tiers](https://developer.spotify.com/documentation/web-api/concepts/access-tiers)). Spotify recommends disconnecting App Remote while the app is inactive ([lifecycle](https://developer.spotify.com/documentation/ios/concepts/application-lifecycle)), so track end is not seen in the background. Text search also needs a Web API token. |
| `MPNowPlayingInfoCenter` / `MPRemoteCommandCenter` | Not possible for observation: they only publish and receive our own app's info. |
| URL schemes / share links (today) | Fallback. `spotify:track:<id>` (from a pasted open.spotify.com link) opens the exact song; text uses `spotify:search:` / `music://…search`. `openURL` only works while CrewMap is in the foreground. Next is manual. |
| Universal links | Not possible (Associated Domains not available to free accounts). |
| iTunes 30 s preview clips | Rejected: the terms limit previews to promoting store content, not playback for a crew. |

**Not possible on iOS:** playing into Spotify or YouTube Music from the background, reading their now-playing or track
end, or controlling them.

**Crew experience** (wire is shared TS, kind `music`, cap bit `musicQueue`, same on both OSes; Test for the codec,
Unverified on devices):

| Player / queuers | Experience |
|---|---|
| Android player, iOS queuers | Same as all-Android. iOS guests reach the queue from the crew screen row `crew-music`. Note: `MusicButton.tsx` is hidden on iOS, so there is no drive-screen shortcut. Queuing by text or link is identical. |
| iOS player (Apple Music, after fix #4), Android queuers | Fair order and automatic Next like Android. Text adds are searched on Apple's catalogue by the host only. Spotify or YT links with no title in the share text get "needs title", as on Android. |
| iOS player (Spotify / YT Music or no subscription) | The host must tap to play each song (it opens the search, or the exact track for Spotify links) and tap Next. While CrewMap is backgrounded, post a local notification "Up next: X", and tapping it opens the song. Queuers see the order as usual. |
| Mixed convoy "Follow crew queue" (`matchHostNow`) | On an iOS follower it opens a search: Apple Music plays automatically with the fix, other apps need a manual tap. |

Privacy: the iTunes lookup sends the queued **song text** (never names, positions or crew ids) from the host phone to
Apple. D92 rejected online lookups for cost, so fix #4 needs a new DECISIONS entry that records this trade-off.

## 3. Android <-> iOS interop matrix

Wire facts: one protocol (`packages/p2p/src/protocol.ts`, v17). `LOCAL_CAPS` is the **same static list on both OSes**,
and presence carries no OS tag. An iPhone therefore advertises every bit (`ring`, `walkie`, `musicQueue`, `groupHub`, …)
even where iOS degrades the experience. Cross-version decoding: `packages/p2p/test/compat.test.ts` (Test).

| Feature | Android -> iOS | iOS -> Android | Evidence | iOS-side caveat |
|---|---|---|---|---|
| Presence / live map | received while the iOS process is alive; otherwise the latest per friend on the next wake | normal | codec Test; delivery Unverified | Process alive only while the `still` request is never paused or a trip runs. Force-quit, memory kill or a reboot before first unlock stop it until the next launch, fence exit or BGAppRefresh (Unverified). |
| Chat (+ reply from notification) | local notification posted by the live process | normal | Test / Unverified | Unread in a suspended app arrives late (relay store-and-forward, TTL). |
| Emotes / quips / walkie | clip plays if the app is alive | normal | Test / Unverified | Starting audio from the background with `mixWithOthers` is Unverified. |
| SOS | high-priority notification | full SOS (full-screen, DND) | Test / Unverified | No DND or Focus bypass on iOS (free ID). Inbox kinds on every relay keep it reachable. |
| Ring / ping | horn loop + notification while alive | normal | Test / Unverified | Silent switch / Focus mute the notification sound. The in-app clip needs the live process (D139 area). |
| Drive-along / convoy / co-pilot / pickup | normal | normal | Test | iOS shows a passive sticky notification instead of the bubble (D85 by design). |
| ETA share / follow drive | normal | normal | Test | - |
| Places / arrivals | normal | normal | Test | iOS arrivals rely on 20 fences plus the software dwell clock. |
| Hazards / meetup / regroup / quips / memories / stats-agg | normal | normal | Test | Memory photos: Photos permission differs; same bytes on the wire. |
| Music queue | §2 | §2 | Test / Unverified | iOS player is weak until fix #4. |
| Invites / join (code + QR) | **broken in the reported case** | normal | Modelled (root cause below) | See finding J1. |
| Wake-ups | ntfy/UnifiedPush has no iOS path. iOS is reachable only via the live sentinel socket | iOS -> Android uses the Android sentinel as usual | Modelled | No APNs on a free ID (Apple table). Apple: silent pushes "don't try to send more than two or three per hour" even when paid ([doc](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app)). |
| Group hub (D135) | iPhone can be elected hub (Wi-Fi/charger score) | normal | Modelled | A suspended iOS hub stalls members for 25 s before they fall back. Restrict iOS to hubbing only while foreground or driving (fix #6). |
| Home warm links (D135 LAN) | - | - | Modelled | `NSLocalNetworkUsageDescription` is missing from `app.config.ts`. Apple: "Any app that uses the local network, directly or indirectly, should include this description" ([doc](https://developer.apple.com/documentation/bundleresources/information-property-list/nslocalnetworkusagedescription)). Without it the LAN ICE candidates may be blocked, so links go via STUN/relay. |
| Efficiency | Android: FGS + sentinel 4.5 min keep-alive | iOS: km-accuracy never-paused location (cell/Wi-Fi fixes, no GNSS) + the same sentinel socket | Unverified | iOS battery cost of the keep-alive request has never been measured (PROGRESS D124/D129 bullets). |

**Finding J1: iPhone "joining" loop after a reinstall (Modelled, hand to D137).**
1. iOS Keychain items survive deleting the app. Android SecureStore data is wiped on uninstall.
2. `loadOrCreateIdentity()` (`apps/mobile/src/core/circle.ts`) therefore restores the **old** device identity on the
   reinstalled iPhone, while the crew data is gone.
3. The crew still holds that deviceId: as a member (the issuer's `acceptJoinRequest` throws `already a member`,
   `invite.ts:140`) or as removed (`removed device cannot be re-added`, `crypto/circle.ts:128`).
4. The issuer's handler swallows the error (`catch { return; }`, `circle.ts` ~line 202).
5. The joiner keeps re-sending every 15 s for 10 min, which is the reported loop. On Android the reinstall generates a
   fresh id, which matches "iPhone only".

Fix, two parts:
- **Joiner:** on first launch with no local DB but a Keychain identity present, mint a new identity. Store an install
  marker in SQLite or AsyncStorage, which are deleted with the app.
- **Issuer:** for `already a member` with identical public keys, re-send the reply and the log (idempotent rejoin). For
  `removed`, send a sealed refusal so the joiner shows an error instead of spinning.

## 4. Ordered fix list

One agent per row. Model per CLAUDE.md. "iPhone" = needs the owner's real iPhone; "CI" = provable in tests or the iOS
compile job.

| # | Item | Hook points | Effort / model | Risk | Proof |
|---|---|---|---|---|---|
| 1 | J1 join loop: fresh identity on reinstall + idempotent rejoin + sealed refusal | `apps/mobile/src/core/circle.ts` (`loadOrCreateIdentity`, accept handler), `packages/p2p/src/crypto/invite.ts` (D137 owns them) | M, Opus medium | crypto/membership | CI (p2p test) + iPhone rejoin |
| 2 | Fresh IPA after the pending work lands (steps below) | CI only | S, Sonnet low | none | CI, then iPhone install |
| 3 | Add `NSLocalNetworkUsageDescription` (and `NSAppleMusicUsageDescription` for #4) to `ios.infoPlist`. Strings stay plain English like the other plist strings | `apps/mobile/app.config.ts` | S, Opus low | low | CI (`check-embedded-config`), iPhone prompt |
| 4 | iOS music player via `systemMusicPlayer` + iTunes Search: Swift `musicAuth/musicPlayStoreId/musicNowPlaying` + `onMusic` event in `CrewmapPlatformModule.swift` (add to `nativeIos.ts`); `media/ios.ts` `hasAccess/current/onChange/control/playSearch` (store-id path first, URL fallback); allow `access` on iOS in `app/music.tsx`, `core/musicQueue.ts` (`watchAccess`), show `MusicButton` on iOS; foreground-only `openURL` + "Up next" notification fallback; `spotify:track:` for Spotify links; DECISIONS entry (Apple lookup privacy) | listed | M-H, Opus medium-high | native + privacy | CI compile; iPhone with Apple Music |
| 5 | iOS ring/ping audibility: set the session to `playback` + `mixWithOthers`, `playsInSilentMode`, before the clip from the background; keep the notification `active` (time-sensitive is a no-op) | `packages/platform/src/audio/ios.ts`, after D139 lands in `ringPhone.ts` | S-M, Opus medium | low | iPhone |
| 6 | Group hub: an iOS phone is hub-eligible only while foreground or in the driving/navigating profile; claims are withdrawn on suspend | `apps/mobile/src/core/linkBoost.ts` status input (no wire change: eligibility is local) | S, Opus medium | transport | CI (sim row with a suspending iOS peer) |
| 7 | Arrival chip (D122) as a Live Activity (local updates only, never nav, D123) | new widget-extension config plugin, `notify.ts` `postOngoing` iOS branch | H, Opus medium-high | uses 1 App ID per week | iPhone |
| 8 | D113 widget (WidgetKit + App Group). Shares the extension with #7 | `pulseWidget/ios`, plugin | H, Opus medium-high | SideStore app-group rewrite | iPhone |
| 9 | Diagnostics on iOS: list `nativeIos` functions present (equivalent of `caps()`) | `impl.ios.ts`, `settings/diagnostics.tsx` | S, Sonnet low | none | CI |
| 10 | Measure iOS keep-alive battery (24 h, `still` profile) and record it in BATTERY.md | - | S, owner run | - | iPhone |

Not doable on a free Apple ID (do not schedule): APNs wake, Time Sensitive / Critical SOS, Wi-Fi SSID place match,
MusicKit, universal links, third-party music control, nav overlay (D123).

### Fresh IPA (after D136-D140 land on `main`)
The workflow runs on dispatch in the private repo, but macOS minutes are billed there. Build on the public snapshot:

1. `git pull && pnpm verify`, then `bash tools/publish-public.sh` (scrubbed HEAD to `crewmap-public`, L23/L24).
2. Compile-only check:
   `gh workflow run ios-sidestore.yml -R AAdrenallen/crewmap-public -f publish=false`,
   then `gh run watch -R AAdrenallen/crewmap-public $(gh run list -R AAdrenallen/crewmap-public -w ios-sidestore.yml -L 1 --json databaseId -q '.[0].databaseId')`.
   A green run proves prebuild, pods, the D129 patch, xcodebuild and the embedded-config check.
3. Publish:
   `gh workflow run ios-sidestore.yml -R AAdrenallen/crewmap-public -f publish=true`.
   This uploads `CrewMap-iOS.ipa` + `sidestore.json` to the `ios-preview` release.
4. On the iPhone: SideStore → Sources → refresh → update CrewMap Preview. Check the version is `1.0.<run_number>`.
