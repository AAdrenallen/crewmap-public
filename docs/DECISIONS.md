# Decisions

Each entry: decision, why, and what would make us revisit it. Newest at the bottom.

**D1 — Expo SDK 58 / React Native 0.88 / Hermes, New Architecture.** Current stable (npm `latest` 2026-11-23). Local
Gradle builds via `expo prebuild` + `npx expo run:android`; EAS only if local builds become impossible.

**D2 — Mapbox for tiles, Directions `driving-traffic`, Matrix, Search Box.** Free tier covers ~20 users with room to
spare (RESEARCH.md). Search uses Search Box `/forward` + `/suggest` billed **per request** (25k free) rather than
sessions (2.5k free); debounced at 350 ms and min 3 characters. Friend ETAs use Matrix (one request per refresh, ≤ 25
coordinates), refreshed only when a friend moved > 300 m or 5 min passed. No Navigation SDK: we build the guidance UI
from Directions data (needed for F11, and its free tier is 100 MAU / 1k trips). Revisit: MAU > 20k or a pricing change.

**D3 — Direct transport: WebRTC data channels, not Hyperswarm.** `react-native-webrtc` works under Expo with a config
plugin on both platforms and runs inside our location foreground service. Bare/Hyperswarm adds a second JS runtime and
worklet bundle and must stop I/O when backgrounded, which defeats background presence. Signalling over Nostr
(encrypted), public STUN only, **no TURN** (it costs money). When direct can't connect, Nostr carries the message.

**D4 — Store-and-forward: Nostr.** `nostr-tools`; default relays `relay.damus.io`, `nos.lol`, `relay.primal.net`,
`nostr.mom`, `offchain.pub` (all advertise NIP-40). Every message is published to ≥ 3 relays.
- Live location / emotes / signalling: ephemeral kind `21420` (relays don't store ephemeral kinds).
- Durable sync (Yjs updates), arrivals, reports: regular kind `1420` with NIP-40 `expiration` (7 days) so offline
  peers catch up.
- Authors are rotating per-circle pseudonymous keys: `HKDF(circleEpochKey, "nostr-author" || day)`, so relays can't link
  days or circles to devices. Tag `#t` = `HMAC(epochKey, "topic" || day)` truncated, so only members can subscribe.

**D5 — Wake-ups: UnifiedPush via ntfy.sh, content-free.** While sharing, the foreground service already holds Nostr
subscriptions open, so wake-ups are only for paused/backgrounded phones. If a UnifiedPush distributor (ntfy app) is
installed, we register a random per-device topic `up<32 random hex>` and peers POST an empty "sync" ping. Otherwise a
WorkManager periodic sync (15 min, the Android minimum) catches up. The topic URL is shared only inside the circle (E2E).

**D6 — Circle crypto: epoch keys with sender signatures (sender-keys style), not MLS.** ≤ 20 members.
- Device identity: Ed25519 signing key + X25519 box key (libsodium), private keys wrapped by `expo-secure-store`
  (Android Keystore AES-GCM; iOS Keychain). iOS Secure Enclave only supports P-256, so it isn't used for Ed25519.
- Circle state is a signed membership log (admin-signed add/remove ops, hash-chained).
- Content key: a 32-byte random `epochKey` per epoch, sealed (`crypto_box_seal`) to each current member's X25519 key.
  Removing a member starts a new epoch; the removed member never receives its key, so they can't read new data.
- Messages: `XChaCha20-Poly1305-IETF(epochKey, nonce=random24, aad=circleId||epoch||kind)` over
  `{senderDeviceId, sentAt, payload, sig=Ed25519(sender, …)}`. Recipients reject non-member or removed-member signers.
- Why not MLS: `ts-mls` is unaudited and needs WebCrypto/HPKE that Hermes lacks; a native OpenMLS binding is heavy
  work for a 20-person group. Trade-off: forward secrecy is per epoch, not per message. Epochs also rotate weekly.
- Revisit: group > 50 or a need for per-message forward secrecy.

**D7 — CRDT: Yjs.** Pure JS on Hermes (Automerge needs WASM). One `Y.Doc` per circle; updates encrypted (D6),
persisted in SQLite, exchanged as state-vector diffs on reconnect.

**D8 — Local storage: expo-sqlite.** First-party, both platforms. Raw location/trip history never leaves the phone,
except in the owner's own encrypted backup.

**D9 — Location, activity and geofencing.** `expo-location` + `expo-task-manager` (location-type foreground service).
Activity Recognition (Transition API) is a custom Expo module in `packages/platform/android`. Geofencing uses the OS API
(`expo-location` geofencing → `GeofencingClient`) with our own enter/exit hysteresis (dwell 60 s, exit margin
radius + 50 m).

**D10 — Waze adapter.** Honest requests to `live-map/api/georss` (bbox around the route/viewport, ≤ 1 req / 2 min /
area, only while someone in the circle drives or has the map open), schema-validated with zod. Public reports say the
endpoint now returns 403 to automated clients; if so, health = `blocked`, the in-app admin screen shows it, and hazards
come from the other sources. No captcha solving, proxy rotation or token spoofing.

**D11 — Paid Waze fallback (off by default).** Adapter for the OpenWeb Ninja Waze `alerts-and-jams` API
(~US$0.005 / request per its public pricing as cited in RESEARCH.md; 100 free / month), with a hard monthly cap
(`WAZE_PAID_MONTHLY_CAP_USD`, default 0 = disabled). At 1 req / 2 min of driving, 1 h/day/driver ≈ 900 req/month/driver ≈
US$4.50/month/driver before the cap. Only the circle's elected chore peer calls it, to share cost.

**D12 — No Google Maps police adapter.** No public or legitimate route exists (RESEARCH.md).

**D13 — Central relay = a tiny Nostr relay.** `relay/` implements NIP-01 + NIP-40 (Node, SQLite, Docker Compose). Moving
a function to the PC is a config change that swaps that function's relay list to the PC's URL. The relay holds no
keys and sees only ciphertext. Exposed via Tailscale Funnel or a Cloudflare Tunnel, never by opening router ports.

**D14 — Toolchain lives in `D:\Tools\CrewMap\.tools`** (portable Node 24, JDK 17, Android SDK, Blender); caches in
`.cache/` (npm, pnpm store, Gradle). C: has < 10 GB free. `tools/env.ps1` / `tools/env.sh` set PATH, JAVA_HOME,
ANDROID_HOME, GRADLE_USER_HOME.

**D15 — Health data merge plan (deferred).** When Health Connect/HealthKit import lands: import only `steps`/
`distance` sessions whose time range doesn't overlap an app-tracked walk/trip (interval-tree on start/end, ±2 min);
overlapping intervals keep the app-tracked record and mark the health record `shadowed`.

**D16 — Passenger override removes the whole trip from scoring** (not only phone-handling events): a passenger's
speed and braking aren't theirs either. `markPassenger()` → score null; stats exclude passenger trips.

**D17 — Phone-handling signal on Android.** Apps can't observe touches in other apps without an accessibility service
(which we won't use). Signal = screen unlocked + interactive while moving ≥ 15 km/h, plus touches inside CrewMap outside
the driving UI. Documented limit; iOS has an even weaker signal (unlock events only).

**D18 — Wake-ups for non-sharing phones.** ntfy (UnifiedPush) binds to our PushService, which counts as "foreground" for
Android background-start rules, so we start a 25 s headless JS sync task (CrewmapSync). If Android refuses, a
content-free notification appears. Periodic catch-up via expo-background-task (WorkManager, ≥ 15 min).

**D19 — Per-friend precision without N× events.** Approximate friends get a broadcast snapped to a ~1 km grid; precise
friends additionally get one event sealed with a per-sender key (`sender-key`, acked unicast, rotated when the precise
set changes). Common case (all precise) = one event.

**D20 — Windows build fixes.** (a) CMake 3.31.6 (ninja 1.12.1 supports > 260-char paths) via `local.properties
cmake.dir` (config plugin `withCmakeDir`); (b) `react-native-libsodium` passes a backslash path into CMake → pnpm patch
`patches/react-native-libsodium@1.7.0.patch`; (c) compile/target SDK from Expo SDK 58 defaults (compileSdk 37);
(d) Mapbox Android SDK downloads without a secret token now (verified anonymous 200 from the Maven repo), so only the
public `pk.` token is needed.

**D21 — Relay storage on Node's built-in `node:sqlite`** (no native deps; runs with `--experimental-strip-types`, so
relay code is erasable-syntax-only TypeScript).

**D22 — Waze fixture.** The contract-test fixture follows the documented Live Map shape (public projects) because live
requests were blocked from this machine; a capture script replaces it once a live request succeeds (F4c live smoke test
stays "unverified" until then).

**D23 — Paid Waze cost.** OpenWeb Ninja `GET /waze/alerts-and-jams`: US$0.003/request via their agent storefront
(US$0.03 per 10), ~US$0.005 on direct pay-as-you-go. Budgeted at US$0.005 in code (`PAID_COST_USD_PER_REQUEST`).

**D24 — CI minutes.** The repo is private: GitHub gives 2,000 free Actions minutes/month on 2-vCPU/7 GB runners.
`ci.yml` (lint, typecheck, tests, simulator, relay in Docker ≈ 3 min) runs on every push; `android.yml`
(debug + release native builds, ≈ 60–90 min each, swap added to fit 7 GB) runs only when app/native code changes or on
demand. At ~10 native-touching pushes a month that's ~1,500 min — inside the free tier; GitHub's default $0 spending
limit means it stops rather than bills if exceeded. Local builds on the PC remain the primary path.

**D25 —  Waze / Google Maps ETA via Notification Access.** Neither app exposes a data API to other apps, and
reading their screen through an AccessibilityService breaks their ToS and Play policy. While guiding, both post an
ongoing navigation notification (remaining time, distance, arrival, next maneuver); with the user's Notification Access
grant, `NavStatusListener` (NotificationListenerService) reads it. Privacy: the listener drops every notification whose
package is not `com.waze` / `com.google.android.apps.maps` or that is not an ongoing navigation one, before touching its
content; matching ones are forwarded raw to JS only while the app is running (nothing is persisted or queued) and are
parsed in place (`shared/navigation/externalNavParse.ts`). Only the derived arrival time + source app leave the phone,
inside the existing E2E presence `eta` (`etaSrc` marks it). No iOS equivalent (CONTRACT.md).

**D26 — Multiple crews + per-crew sharing policy.** Each crew keeps its own circle log, epoch keys, Yjs doc and
Nostr topics (one `CircleManager` + `Network` per crew in `core/crews.ts`); the device mailbox is one subscription
shared by all crews and dispatched by `circleId`. Tracking / hazards / emotes talk to a network-shaped facade
(`Crews`) so they did not need to know about crews. A `SharingPolicy` per crew (`packages/p2p/src/sharing.ts`:
location exact / ~2 km / ~20 km city / hidden; speed+driving status; battery; stats; trips; places+arrivals; emotes;
default = everything on, exact) is enforced only on the sending side, before sealing: presence via
`PresencePublisher.publish(…, { policy })` (hidden = the ghost marker; coarse = one broadcast, no precise channel),
profile/stats via `profileForPolicy` per crew doc, shared places only into docs of crews with places on, arrivals and
emotes routed only through a crew whose policy allows them (incoming ones from a crew we don't share them with are
ignored), own hazard reports skip hidden crews. Ghost mode stays global; per-friend precision still applies inside an
exact crew. A friend in several crews is shown once, merged by deviceId: most precise / newest position, unioned
fields — i.e. the most permissive data they shared with any crew we have in common. Leaving: admins (not the owner)
remove themselves so keys rotate; otherwise the crew is forgotten locally until an admin removes us. Migration: circle
logs and Yjs updates were always keyed by circle id, so only the kv index moves (`circleId` + `invites` →
`crews.v2` + `invites:<id>`, default policy), done once at load and idempotent; the old keys are left in place.

**D27 — Navigation voice: system TextToSpeech, mixed-language segments.** Spoken guidance uses the Android system
TTS engine (Google Speech Services) through our Kotlin `NavTts`: one engine bound at module start (binding costs
more than the ~300 ms start budget, synthesis afterwards is ~50–150 ms), offline voices only
(`!isNetworkConnectionRequired`, not `notInstalled`), `USAGE_ASSISTANCE_NAVIGATION_GUIDANCE` and transient may-duck
focus held over the whole queue, plus the existing expo-audio `duckOthers` mode. Neural on-device models were rejected
for now: Supertonic 3 covers en/fr/ru but its weights carry an OpenRAIL-M licence and the company is reported (unconfirmed)
to be dissolving with the repo archived; Piper/sherpa-onnx VITS voices are good but add ~60–75 MB per language and a
cold ONNX start; Kokoro has no Russian. The system engine is zero-APK, low-power and already tuned for the device.
Each instruction is split into segments (`navigation/nameLang.ts`): template words in the voice language, road/place
names (from step name, refs and banner text components of the current, next and following steps) in the language they
are written in (cue-word classifier; Cyrillic → ru; bare route numbers → voice language; ambiguous → French inside a
rough Québec outline, else English). Segments are queued with `QUEUE_ADD` and a per-utterance `Voice`, so they play
back-to-back. A "Voice language" setting (en/fr/ru, default = app language) drives both TTS and the Mapbox Directions
`language` (banners follow it too). A missing system voice is detected (`voiceStatus`); Settings offers the system
install screen once per language and speech falls back to English meanwhile. The UI gained a full `ru` locale.

**D28 — Map render path while navigating.** `CrewMapView` subscribes only to rarely-changing values (route,
candidates, nav active, driving, hasFix); the self marker, friend markers, hazards, places and ramp highlight are
memoised children with narrow selectors, so a fix re-renders only the self sprite. Every layer style, filter,
`StyleImport` config, `followPadding` and `defaultSettings` is a constant or memoised (new objects made the native
side re-apply them, and re-applying the Standard config looked like a map reload on each rotate). `onCameraChanged`
is gone: it ships the full camera state to JS every frame while following. A native `CameraGestureObserver`
(`maxIntervalMs` 500) drives gesture detection, the viewport and the sprite bearing (two `getCoordinateFromView`
calls), stored in a tiny `useMapBearing` store read only by markers. Camera rotation stays native
(FollowWithCourse moving / FollowWithHeading stopped, hysteresis 3 / 1.5 m/s). The fresh-hazard pulse is a static
halo. While navigating, Standard `show3dTrees` and `show3dFacades` are off (buildings, landmarks and raised bridge
decks stay); terrain exaggeration 1.4 → 1.15. Not measured on device yet. Avatars stay RN `MarkerView`s: a symbol
layer would need the baked sheets sliced into per-heading images and loses the reanimated bounce; with a handful of
markers this is not the bottleneck. `hazardsOnRoute` / `incidentsAlong` use a chunked bbox index
(`polylineChunks`), and `slicePolyline` binary-searches its start.

**D29 — One smoothed position source for camera and markers.** `MotionSmoother` (`packages/shared/src/motion.ts`)
dead-reckons from the last fix with speed, clamped acceleration and turn rate (CTRV), or along the route polyline
when navigating and matched (≤ 30 m, reported course within 60°); extrapolation stops 1.5 s past the fix or below
1 m/s; a new fix blends the shown-vs-predicted error out over 450 ms (ease-out, heading the short way; > 150 m snaps).
At each next 1 Hz fix (replay fixtures, `tools/replay/test/motion.test.ts`) the mean/max error goes from 24.7/32.0 m
(hold) to 2.0/4.8 m on the highway drive (the 2 m fixture jitter is the floor), 14.3/16.7 → 0.2/5.0 hard brake,
20.7/30 → 0.2/2 speeding, 10.6/11.1 → 0.1/2 sharp turn, and 13.8/13.9 → 0.0/0.0 on the matched two-turn route.
The app runs it on fix time (`core/replayClock.ts` scales it during dev replays) and publishes a pose at 10 Hz while
moving or blending into `useSelfPose`, read only by `SelfLocation` (an rnmapbox `CustomLocationProvider`, which the
native follow camera tracks instead of the platform provider) and `SelfMarker`. The custom provider sends a bearing,
not a course, so heading-up uses `FollowWithHeading` always and JS picks the bearing (`BearingSelector`): GPS course
above 3 m/s, compass below 1.5 m/s, cross-faded over 600 ms. The compass (`platform.location.watchHeading`, expo-location
`watchHeadingAsync`, true north else magnetic, low-accuracy readings dropped) runs only while heading-up and in the
foreground; `CompassFilter` low-passes it the short way (τ 300 ms), ≤ 10 Hz, ≥ 2° steps.
Option B (MarkerView fed from the pose) over a native puck: the puck would need a new top-down bake and drops the
pitched 3D sprite look; one marker at 10 Hz is cheap. Friends use the same smoother (6 s cap, 900 ms blend) on
receipt time, ticking at 4 Hz per marker only while moving. No per-fix bounce while driving. Dev replays pace fixes on
an absolute timeline (`offset / speedup`), so processing time never stretches the cadence.
*Amended after device test:* switching speakers mid-sentence (en-US default → fr-CA name) was jarring. Default is now
one speaker per utterance: the Canadian voice of the voice language (en-CA / fr-CA / ru-RU, specific installed voice,
local + highest quality; English without en-CA is matched to the fr-CA speaker's gender hint and tier). Name-language
detection only adjusts spelling (French abbreviations like "St-" → "Saint-" expanded, accents kept). Mixed speakers
remain opt-in ("Names in their own voice"), with voices paired by gender/tier.

**D30 — Place types, pins and per-place × per-crew sharing.** A place has a free-text name (≤ 40, enforced in
the editor) and a `type` (Home, Work, Second home, School, Gym, Family, Friend's place, Shop, Restaurant, Other) that
only sets the icon and default colour. Own places carry `sharedWith: circleId[]`, default none (privacy-first). A place
reaches a crew only if it lists that crew AND the crew's "Places & arrivals" policy is on; enforced on the sending side
by `applyPlaceSharing` (`shared/places/sharing.ts`), which writes the wire form (no `sharedWith`, so crews never learn
our other crews) into allowed crew docs and deletes it from all others. Arrivals and "driving home" go only through
crews whose doc holds the place (`arrivalCrews`, `sendTo(…, via)`). `icon`/`visibility` stay as derived fields for
older peers. Migration: legacy shared → every crew with places on at load, private → none; persisted once. Map pins:
data-driven colour disc + white PNG glyph (`assets/places/generate.mjs`), name from z13, radius ring from z14.5,
owner badge (initial, stable colour) on friends' places; constant styles (D28). Search matches accent/case-insensitive
name prefix > word prefix > substring > type name in en/fr/ru.

**D31 — Drive-along and deeper friend features.** A drive-along session (`shared/companions/session.ts`, pure) has
one organiser and invitees (a friend, a pick of friends or a whole crew) who accept, decline or ignore it (an invite
lapses after 15 min). It ends when the organiser stops it, nobody is left, companions go silent for 10 min, 8 min after
my drive ends, or after 12 h. Joined members send live presence (`presence-live`) only to one another: every 1.5 s
while driving, 10 s otherwise. It is driven by the store's fix updates, never a new GPS mode, and it is non-durable,
not acked and never wakes anyone. Session ops (`drive-along`), shared route lines (`route-share`, ≤ 300 points,
withdrawable), "ask for location" (`loc-request`) and live ETA shares (`eta-share`) are new router kinds.
Each payload is box-sealed to its recipient (`p2p/companions.ts`), so other crew members who see the relay event
cannot read it. `Crews.companionSend` picks the first crew shared with the recipient whose policy allows the kind, and
builds the payload with that crew's policy. Drive-along and routes need `location: exact` (and no ghost mode); locate
needs any location; ETA needs speed. The same check filters incoming messages. A locate request is answered by one
normal presence publish (`Tracking.publishNow`), so all policy, ghost and per-friend precision rules still apply,
limited to once a minute per requester. Protocol 3 adds the caps `driveAlong` / `locate` / `etaShare`. The UI offers
a feature only when `peerSupports` is `true` (null counts as old, so acked ops are never retried at old builds).
Render path (D28): live positions live in their own `useCompanionLive` store. `CompanionOverlay` (strip + edge blips)
recomputes at ≤ 4 Hz from its own interval: native `getPointInView` via `ui/map/projector.ts`, then
`edgePlacement`/`spreadBlips` (pure, tested). When the projection fails at high pitch, the bearing relative to the
camera is used instead. The safe rect excludes the banner, strip, speed badge, report button and footer. The map tree
only gains `CompanionRoutes` (constant style, changes about once a minute). Voice cues (`CompanionCues`: gap buckets
1/2/5/10/20 km with a 3 min cooldown, "different route" after 30 s off my route) are spoken only with voice `on`.
Regroup = the first of my places ahead (≥ 2 km) within 150 m of both routes. Receiver-side extras: battery-low alerts
(< 15 %, re-armed at 30 % or when charging), and one-shot arrival subscriptions (`once`), deleted by the subscriber
after they fire.

**D46 — Group drive ("Drive together").** A drive-along session may carry a destination picked by the host
(`session.dest`, `destRev`, `arrived`, `pendingDest`; pure in `shared/companions/session.ts` + `group.ts`).
Same router kind (`drive-along`, sealed per recipient, acked), same `v: 1`, new optional fields and ops (`dest`,
`arrive`); builds without capability `groupDrive` (512, protocol 5) ignore the extras and unknown ops, so they read it
as a plain drive-along invite. The picker only offers peers with `groupDrive`, and names the reason for the others
("Needs app update", "Location sharing is off" when no shared crew allows exact location). Flow: friend card / long-press
"Drive together" or a crew → `/search` (destination) → `/route` ("Invite crewmates") → `/drive-along` picker (preselected
with the crewmate I started from) → invites. Invitees get a notification plus `GroupDriveCards`: a card when browsing,
a pill with one-tap Join while driving (`noticePolicy('groupDrive')`: deferred right before a turn, never a modal). Join =
accept + the Navigator's preview/start to the host's destination. The strip shows each member's ETA (their own nav ETA
from the live presence, else a straight-line guess) or "Arrived" (distance ≤ 75 m, not "navigation ended"). Host changes
the destination from route preview ("Use as group destination"): members get a Go / Keep prompt. A leaving host hands
over to the joined member with the smallest id (every peer computes the same, no message); "End for everyone" is `stop`.
Live presence stops for me 5 min after I arrived, and when the drive ends; when all arrived a summary card lists order
and clock times. Root cause of "drive-along does not work": `tick` took `parkedSince` from the last drive of the day, so a
drive-along started while parked ended on its first tick (5 s) and withdrew the invites; invites were only visible on a
hidden screen; the capability stamp could be lost when crews merged presence; stationary members sent no live
position at all (live sends were only driven by fix changes).
## D32 — Production performance pass (2026-11-24)
- **Metro `inlineRequires: true`**: modules (three.js/avatar baker, charts, WebRTC, dev code) initialise on first use
  instead of at bundle start. Expected: 10–30 % faster TTI and lower startup JS heap; no UX change.
- **Minifier `pure_funcs` = console.log/info/debug** (release only): removes log formatting cost on hot paths.
  `console.error`/`console.warn` are kept, so `core/errorLog.ts` routing still works.
- **`useActiveInterval` (ui/useActiveInterval.ts)**: map light-preset (CrewMapView), hazard fresh-halo minute tick,
  walking sprite step (220 ms → ~4.5 renders/s per walking friend) and crewmate-sheet refresh now stop while the app
  is backgrounded and catch up once on resume. Expected: zero JS wake-ups from these timers in background.
- **MotionSmoother windowed track match** (shared/motion.ts): the per-fix route match searches 20 segments behind /
  200 ahead of the last match before falling back to a full scan. Bench, 7.5k-pt route: 572 → 16 µs per fix.
- **Mapbox telemetry off** (`setTelemetryEnabled(false)`): no event collection/uploads; privacy and radio.
  Tile cache left at the SDK default (disk-bounded by Mapbox); layers are all data-driven and conditionally mounted.
- **Sprite sheets**: URI cache LRU-capped at 48 and concurrent bakes of one config deduped. Decoded bitmaps
  (avatar 3072×576 ≈ 7 MB, car 3072×192 ≈ 2.4 MB) are shared per URI by the native image cache, which evicts on
  its own. A low-res distant variant needs a second bake per config, so it is deferred until device numbers call for it.
- **Selectors**: audit found no `useApp` selector returning a fresh object/array; reducers return primitives.
- **Deferred**: React Compiler (`experiments.reactCompiler`; Babel auto-configured from SDK 54). Enable it only
  after a device regression pass. Targeted `memo` already covers the map layers.
- Device check: `bash tools/device/perf-snapshot.sh` (startup, PSS/RSS, per-thread CPU, gfx jank).

**D40 — No Waze Live Map requests (supersedes D10).** The Live Map `georss` endpoint is a web page's private API with
bot protection; calling it from the app is scraping, whatever the request rate. The adapter is no longer wired
(`HazardService` has no live-map dependency, `wazeEnabled` defaults to false and is ignored); its parser stays only
so older peers' shared `waze` records still parse. The paid OpenWeb Ninja fallback (D11) is a third-party resale of
Waze data whose licence from Waze is not public: it stays off (cap 0) until the owner has checked its terms. Police
data now comes from crew reports, the anonymous network (D41) and MTMD events (cause "policier"). Google Maps / Waze
notifications (D25) carry ETA only, never police.

**D41 — Anonymous public hazard network (opt-in publish, default receive).** `packages/hazards/src/anon.ts`. A report
is a Nostr event (kind 1421, NIP-40 expiry = type TTL, ≤ 6 h) signed by a fresh secp256k1 key used once, with content
`{v, t, c, h}` only: type, geohash-7 cell (~150 m), heading sector of 8, `created_at` rounded to 2 min; tags `t`
(`crewmap-hz`), `g` (geohash-4 topic, ~40 × 20 km), `cap` (`crewmap-hz/1`, the version), `expiration`, NIP-13 `nonce`.
No device, crew, profile, exact position or exact time. Votes ("still there?") are the same shape with
`{v, vote}` and an `e` tag, also one-shot keys. Subscriptions use the gh4 cells along the route (≤ 12), so relays learn
the region, not the road. Abuse resistance: 16-bit proof of work on every event; acceptance caps (3 per cell + family
per 10 min, 60 per topic cell); one vote per key, ≤ 20 per report; local publish limit 1/min, 10/h, 30 votes/h;
readers reject unknown versions, extra content keys, a TTL longer than the type's, or a cell outside its topic. Crew
copies record `anonId` so a report seen both ways counts once; own events are remembered locally and never announced.
Publish is OFF until the user enables "Share my reports anonymously: no name, crew or exact spot"; receive is ON.
Relays still see the connecting IP, as for all Nostr traffic: the copy does not claim more. Uses the shared relay
pool and the public relays, never the crew topics. Potholes are not published (they would live for weeks).

**D42 — Hazard fusion and confidence.** `confidence.ts`. Reports are de-duplicated by type family, distance (+ the
anonymous cell radius) and time (merge.ts). Each independent report (one per friend device, per anonymous event, per
feed) has a probability (official 0.95, Mapbox 0.85, friends 0.8 ± votes, anonymous 0.4 ± votes) combined noisy-OR,
then decayed with age (police: full for 15 min, half-life 30 min). Anonymous-only clusters are capped at 0.55
(medium) unless two reports are ≥ 2 min apart. Levels: high ≥ 0.6, medium ≥ 0.35. `MergedHazard` exposes
`confidence`, `level`, `fade` (marker opacity ≥ 0.3) and `mix` (independent reports per source) for the hazard sheet.
Police and speed traps are spoken only at `high`; other types at `medium` (existing rules: no own reports, ≥ 150 m).

**D43 — Best route for the moment, continuously.** `shared/navigation/reevaluate.ts` + `Navigator.maybeReevaluate`.
While navigating: a check every 5 min, every 2 min when the last fresh response showed a jam (congestion_numeric ≥ 60,
heavy/severe, or live speed < 40 % of the limit over ≥ 300 m) or an incident ahead, and early (≥ 90 s apart) when a new
accident / closure / jam hazard appears on the corridor; none in the first 2 min, within 5 min / 2 km of arrival, or
beyond 40 per trip. A check is one Directions call with alternatives (same exclusions); when none of them follows the
remaining route, a second call prices it with 3 silent vias. All routes are scored by `recommend` (control delays,
learned corrections, habit tie-break). Offer when the best saves > max(2 min, 8 %), and either ≥ 2× that or seen at
two consecutive checks; never onto a closed road; a dismissed alternative is suppressed 10 min; the offer
auto-dismisses after 20 s; `settings.autoSwitchFaster` switches instead. State: `nav.faster` (FasterOffer);
actions `acceptFaster()` / `dismissFaster()`. Requests add `congestion_numeric,speed` annotations. Cost: 1.5 h/day of
navigation, a check every ~3.5 min, half of them needing the second call, 2 previews and 1 reroute a day ≈ 2 800
Directions requests per driver per month (`monthlyDirectionsEstimate`), so ~35 drivers fit in the 100 k free tier.

**D44 — More MTMD layers, conditional GET, state-tied polling.** Added `ms:evenements_inondation` (flood closures /
restrictions) and `ms:conditions_routieres` (winter surface + visibility; only non-normal segments become `hazard`
records with the condition as description, so the route preview and drive UI show them as route-condition warnings).
Every official feed goes through `withConditionalGet` (ETag / Last-Modified; 304 served from cache). Per layer:
events every 5 min while someone drives (15 otherwise), works and conditions every 20 min, photo radars every 6 h,
Montréal every 6 h; nothing while the whole crew is idle. Only the elected chore peer fetches, for the route bbox
(else viewport / crew), and shares over P2P. Other open feeds checked: the MTMD WFS also lists cameras (images only,
not hazards) and weather stations. A stable live entraves feed for Ville-Centre / Highlands municipalities was not found in this pass; none added.

## D33 — Battery: viewer demand + radio governor (2026-11-24)
- **Still means no GNSS**: the still tier is LOW_POWER at 5 min. Movement comes from AR transitions and a 150 m
  "here" exit geofence. AR sampling drops to 120 s and the housekeeping tick to 120 s.
- **Viewer demand** (protocol 4, `viewerDemand` cap, `watch` kind): background presence slows (driving 15 s, walking
  2 min, still 15 min) unless a friend has the app open; a friend opening it gets one fresh fix. Older builds always
  count as watching.
- **Radio governor**: backgrounded + still for 3 min, with nothing un-acked and no drive-along, closes all relay
  sockets and WebRTC links. Wake-ups via ntfy/WorkManager (same path as a dozing phone), and reopening replays from
  last-online. The simulator's idle-8h now models this: delivery unchanged, 20 % fewer relay events.
- A durable message already delivered directly keeps one relay copy, not three. `Router.stop` now closes direct links.
- The map's follow camera runs only in the foreground: its Mapbox location provider kept GNSS at 1 Hz in the background.
- Rejected for now: dropping the location FGS while still (no headless restart path yet), and patching
  expo-location for maxUpdateDelay batching (native change; deferred until device numbers).

**D45 — Friend drive times: demand-driven Matrix refresh.** `shared/etaRefresh.ts` (`planEtaRefresh`, `displayEtaS`),
driven from the housekeeping tick (`Tracking.refreshEtas`) and the friend card. Replaces "every 2 min or 300 m,
foreground or driving".
- **Only where shown**: map in the foreground (screen on); the Waze / Maps overlay (shown friends only, half rate,
  ≥ 2 min); nothing backgrounded without the overlay or with the screen off. Plain background driving no longer queries.
- **Adaptive staleness**: both still means no re-query; the last answer stays. Otherwise 30 s per straight-line km,
  clamped 1–15 min (near friends, where minutes matter, refresh more). Movement beyond max(300 m, 10 % of the
  distance) re-queries early. At most one batched call per 30 s, with only the due friends in it.
- **Friend card open**: that friend re-queries at once if anyone is moving and the value is > 20 s old.
- **Free numbers first**: a drive-along friend whose shared route ends within 300 m of me shows their own nav ETA and
  is never queried. Between calls the shown number is dead-reckoned: routed ETA + (straight-line change since the
  query × the routed s/m factor), from the P2P positions of both ends.
- **Budget** (Matrix free tier 100k elements/month; one element per due friend): typical active user ≈ 10 min of map
  time plus 1 h overlay drive a day, 3–5 friends: ≈ 15–40 calls, ≈ 40–80 elements a day, ≈ 2k/month. The old
  policy was ≈ 30 calls/h whenever the app was open or the user drove, with every friend in each call. The free tier
  covers ≈ 40 such users. Worst case (map open, a near friend driving): ≈ 60 calls/h.

**D47 — "Ask location" = "where do you want me?", plus "Ask to share once" (protocol 6, `askWhere`).** Pure logic in
`shared/companions/ask.ts` (state machine, rate limit, expiry), app side `core/asks.ts` + `core/asksStore.ts`, UI
`ui/drive/AskCards.tsx`, friend screen / card / long-press menu, search screen in answer mode.
- **Replaces** the old "ask location" (`loc-request`: asked a friend to publish a fresh presence). The kind and its
  handler stay so older builds that still send it are answered; this build no longer sends it.
- **One wire kind** `where-ask` (acked, durable, 30 min relay TTL), ops `ask` / `answer` / `share` / `decline`, each
  box-sealed to the one recipient like 1:1 chat. Carried by any crew policy (it holds no location itself).
- **where**: the recipient gets a card ("<Name> asks where you want them"), answers with a saved place, search result,
  current location or a dropped pin, plus an optional 80-char note. The asker gets "<Name> wants you at <place>" with
  Navigate / Drive together (route preview with the crewmate preselected, so it rides D46) / Dismiss.
- **once**: for crewmates whose policy shows me nothing (no presence), a coarse position, or ghost. The friend stays
  in the deck / sheet / friend screen with "Location not shared" and "Ask to share once". The recipient picks Share
  15 min / 1 h / Decline (or Decline and mute). The share bypasses the standing policy for that request only: it is
  honoured only against a pending ask of mine, clamped to 1 h, and the position is wiped at expiry on both sides
  (20 s tick, also on load). It overlays the friend's presence (precise, "Shared once · expires in N min").
  "Until I arrive" was left out: it needs a destination and arrival tracking on the sharer's side.
- **Anti-spam**: one pending per pair and kind, 10 min cooldown (sender refuses, receiver drops), unanswered asks lapse
  after 30 min; "Decline and mute" / "Mute asks" on the friend screen drops all asks from that friend silently.
- **Driving**: `noticePolicy('ask')` = a pill while moving (Here / Share 15 min / Navigate, never a modal), deferred
  before a turn, same as group drive. Notifications go silent while driving.
- **Compat**: peers that know their version lack the bit show "Needs app update". A friend who hides their location
  sends no presence, so their build is unknown and the ask is tried (acked ops simply lapse after 30 min).

**D48 — Riders on rides; cheaper sprite bakes.** The avatar now rides their vehicle on the map (the wire field stays
`car`; the UI calls it "Ride"). Fifteen rides: the six closed cars (panoramic see-through glass; the rider at half the
walking size, head through the roof so they stay recognisable at 64 dp), convertible (head and shoulders out, free arm waving), motorcycle (astride, hands on the bars, leaning in),
the hot dog (kept: open cockpit, rider pops out of the bun, mustard + ketchup, windscreen, chunkier wheels),
skateboard (standing sideways, arms out), kick scooter, rocket (astride, leaning), shopping cart (hands up), clawfoot
bathtub (arms on the rim, rubber duck) and magic carpet (cross-legged, waving). `build_assets.py` writes each ride's
map scale, seat (rider hip), rider scale and pose (hip/shoulder pivot angles, lean, yaw) to `manifest.json`; the app
(`kit.ts buildRide`) and `tools/blender/preview_rides.py` both read it, so the Blender preview is the pose check.
Compat: `normalizeCar` (shared) maps unknown ids from newer peers to the default model, keeping a valid colour;
older peers fail the bake of an unknown id and keep showing the walking avatar.
Performance (offline proxies; device bake time is logged in `__DEV__` as `sprite bake …`, still to be read on the
phone): meshes joined per part variant × pivot × material in Blender → draw calls per cell 75 → 30 (default look),
cars 46 → 8; avatar sheet 3,600 → 1,440 draws per bake. Toon materials (4-band ramp) replace PBR clear-coat/sheen,
so the per-bake PMREM environment pass is gone. GLBs: UVs dropped (untextured kit), dedup + weld + quantize
(`tools/blender/optimize.mjs`, KHR_mesh_quantization, read natively by GLTFLoader) → 2,009,083 → 1,297,638 B with 7 more
rides. Lists (`AvatarStill`) use a 1-cell portrait (192², ~150 KB decoded) instead of the 3072×576 sheet (~7 MB
each), snapshotted from the walk-sheet bake (no extra bake); the ride sheet is only baked/decoded while a friend drives (before, every marker baked its car sheet on
mount). Old-version sheets are deleted on the first bake of a launch.
Rejected: pre-baking atlases on the PC (the composed config space — parts × colours × rides — is far too large;
on-device per-config bake stays); Draco / EXT_meshopt_compression (need a WebAssembly decoder, which Hermes does not
have); KTX2/Basis (the kit has no textures); CC0 packs (Kenney car kit, Quaternius characters): textured palette
atlases break the single `paint` recolour material, and realistic rigs do not fit the chibi part-variant kit, at
64 dp the outline/shading/pose matter more than mesh detail. Symbol-layer markers instead of `MarkerView`s stay
deferred (D28): worth it only past roughly 15–20 visible friends and needs device numbers first.

**D49 — Custom quips; jokey friend-facing tone.** Emote presets, their popups/combo/streak texts and emote
notifications now use a cheeky biker-announcer voice (en/fr/ru, original lines only; ids, testIDs and preset sounds
unchanged; the tone applies only to friend interactions). Any crewmate can create a quip (voice <= 6 s, emoji, image or
GIF, caption <= 32), send it to a friend or the whole crew, and recipients "Save to my quips" (content id, "by <creator>"
kept) and re-send it. Transport (`packages/p2p/src/quips.ts`): content-addressed blobs (BLAKE2b-128). Total <= 20 KB
travels inline in the sealed `quip` message; bigger quips add `quip-blob` chunks of 16 KB (events stay ~30 KB, under the
~64 KB many relays enforce), reassembled in any order with hash verification, 72 h relay expiry (kinds
`quip` acked, `quip-blob` not). Receivers skip chunks for blobs they hold (saved quips are never re-downloaded); senders
skip blobs already sent to a friend. Limits: image <= 80 KB, GIF <= 250 KB, audio <= 60 KB / 6 s, whole quip 330 KB;
3 sends/min, 6 quips and 90 chunks per sender per minute accepted. Blob store: app documents dir, 30 MB LRU (blobs of
saved quips evicted last), metadata in kv. Crew sharing policy: both kinds follow `emotes`. Protocol 7, capability
`quips` (2048): older peers get the voice clip as a plain custom emote (text/emoji/image-only quips reach nobody there).
Driving: received quips follow the emote policy (popup pill only; sound only if allowed, ducked); "Save" only when
stopped. Image picking uses the already-installed expo-document-picker; with no on-device encoder (no
expo-image-manipulator), over-limit images are refused rather than compressed. Rejected: unsealed/public blob hosting.

**D50 — One-link invites: rolling preview APK + static join page.** The share text is the crew name plus one https
link, `https://aadrenallen.github.io/crewmap-public/join/#<token>` (GitHub Pages, `site/join/index.html`, orphan
`gh-pages` branch of the public repo). The token stays in the URL fragment, which browsers never send; the page loads
nothing (CSP `default-src 'none'`, no-referrer), decodes the crew name locally, auto-opens the app via
`intent://join#<token>#Intent;scheme=crewmap;package=app.crewmap.preview;S.browser_fallback_url=…?o=1#…;end` (plus an
"Open" button, since webviews often block intents without a tap) and shows one "Install CrewMap" button to the rolling
asset `releases/download/preview/CrewMap-Preview.apk` (the `preview` release's asset is replaced on every publish).
Tapping Install copies the https invite; the app's onboarding reads the clipboard once (lazy expo-clipboard), stashes
the invite, clears the clipboard and shows "Join {crew}?" first on the crew step: one tap joins, never automatic. Both
link forms are accepted everywhere (`extractInviteLink` normalises to `crewmap://join#…`; `+native-intent` routes https
links to /join); the QR carries the https form so a system camera without the app lands on the install page. Verified
App Links were rejected: a Pages project site cannot serve the host-root `/.well-known/assetlinks.json` (a copy ships
in `site/` for a future user/custom-domain site), so the https intent filter is unverified; on Android 12+ such links
open the browser unless the user enables the domain under "Open by default". Rejected: an install referrer (needs Play),
a URL shortener or our own server (sees the token).

**D51 — Riders never clip their ride.** Closed cars now have a painted roof with a sunroof opening. The rider stands
up through it, and the seat height is computed from the roof (`hip = roof + clearance - chin * k`), so the whole head
is above the roof at every heading. The pose rests one forearm on the roof and waves the other. Bar rides (scooter,
motorcycle) build their grips at the hands computed by the rider forward kinematics (`hand()` in build_assets.py),
so the fists always hold the bars. The shopping cart has a chassis (rails, rear uprights, caster forks and plates).
build_assets.py writes per-part boxes and grips to `tools/blender/rides-geometry.json`, which the app does not
bundle. `avatar-assets.test.ts` mirrors the kit.ts composition and checks that: no head is inside any part box; on
closed cars the chin is above the roof; every part, every wheel included, connects to the body through touching
boxes; and each hand is within 5 mm of its grip. Cars gain plates and an `accent` pinstripe (a separate recolourable
material; `paint` stays the single body colour). Closed-car riders are 0.65 (was 0.48), so they read at map size. Cars also gain A/C pillars, sills, door lines, grille slats and mirror glass, plus a feature per model: hatchback roof spoiler, SUV spare wheel and guard, sports wing and intakes, van sliding-door track, pickup tailgate. Wheel spokes are unbevelled to stay under 4k tris.

## D34 — Short join codes (2026-11-26)
A 6-character code (alphabet `23456789ABCDEFGHJKMNPQRSTUVWXYZ`: Crockford-style without 0/O/1/I/L, 31 symbols,
case-insensitive, shown `ABC 234`) as an alternative to the QR/link, without a server of ours. The admin taps
**Code**: the app mints a dedicated one-time invite valid 10 min, seals its full link with `crypto_secretbox`, and
publishes it as an expiring (NIP-40, 10 min) durable Nostr event on the crew relays plus the public defaults (the
joiner has no relay hints yet). The joiner types the code, derives topic + key, fetches and opens the blob, then
continues through the unchanged link join (`decodeInvite` → `buildJoinRequest` → admin `acceptJoinRequest` →
`completeJoin`), so the admin's phone must be online to answer the handshake, exactly as for links.
- **Derivation.** `master = argon2id(code, salt = BLAKE2b("crewmap-join-code-v1", 10-min bucket))` at libsodium's
  INTERACTIVE limits (the only ones react-native-libsodium exposes); `topic = keyed(master, "code-topic")`,
  `key = keyed(master, "code-key")`. The topic deliberately comes from the pwhash output, not a cheap hash of the
  code: tags are public, and a fast hash over ~30 bits is inverted in seconds. The time-bucket salt stops a one-off
  precomputed table for all codes. The joiner tries the current and previous bucket (plus the next near a boundary for
  clock skew): 2–3 argon2id runs.
- **Single use** is enforced by the one-time invite inside (`pending.used`, 10-min `e`), not by the event. On a
  successful join the admin also publishes a best-effort NIP-09 deletion signed with the event's throwaway key (our
  optional relay does not implement deletion; public relays mostly do). Max 3 live codes per crew.
- **Joiner rate limit:** 5 wrong codes → 60 s lockout (persisted). Malformed input is not counted. This is a UX guard
  only: an attacker does not use our app.
- **Threat model.** 6·log2(31) ≈ 29.7 bits. An online guesser must run argon2id per guess per bucket and query
  relays; within 10 minutes that is far from 2^29 for anyone but a well-resourced attacker. A relay operator (or anyone
  who scrapes the relays) holds the event, but cannot even tell which topic belongs to which code without the
  argon2id work: brute-forcing a captured event costs up to ~2^29.7 × argon2id(64 MiB) ≈ CPU-years, GPU-feasible for a
  determined attacker, and the race only matters if they finish and send a join request before the real joiner
  (single use) within 10 minutes. A winning attacker would appear as a new member the admin can see and remove.
  Codes are therefore for in-person or trusted-channel sharing; links/QR (256-bit secret) remain the strong path.
- **Cost.** argon2id runs synchronously on the JS thread through JSI (~0.3–1 s per run on a mid-range phone,
  unmeasured); the UI yields one frame first so the spinner shows.
- Rejected: a cheap topic hash (inverts the code); constant salt (precomputation); an expensive KDF only for the key
  (topic still leaks the code); a central code→link lookup (a server of ours that sees tokens).

**D52 — Sharing is per crew only, plus per-friend overrides; per-recipient presence tiers.** The global "Friends can
see" (stats visibility) and the per-friend "Precise location" switch are gone. Stats visibility is a field of each
crew's `SharingPolicy` (`statsVis`, shown on the crew's sharing screen under Stats; its `trips` row is folded into the
crew's Trips switch, which already removed trip counts). The full stats summary is computed once and every crew narrows
it (`profileForPolicy` → `restrictShared`). Migration (`migrateSharingGlobals`, flagged by `crews.v2.ver = 3`, runs
once in `Crews.load`): the old global visibility becomes the value of every crew without an explicit `statsVis`; an old
"approx" friend becomes an override `{ location: 'approx', speed: false }` (what approx used to strip); then the legacy
keys are dropped from persisted settings (`splitLegacySharing`).
- **Overrides** (`UserOverride`: location, speed — which still covers heading/activity/ETA —, battery, drive-along) are
  keyed by friend deviceId and resolved as `override ?? crew policy` (`resolveShare`) in every crew that carries that
  friend, so a restriction cannot leak through a second crew's merge. Companion kinds (drive-along, live presence,
  ETA share, locate) were already box-sealed per recipient; they now get the resolved policy (`driveAlongAllowed`:
  explicit override, else exact location only).
- **Presence**: `planPresence` takes the crew policy and the members' resolved views. No overrides (or overrides equal
  to the crew) = exactly today's single broadcast, no extra sends. Otherwise the crew broadcast carries the floor (the
  least any member may see; hidden = the one-time ghost marker) and each richer view becomes a tier: one
  'presence-tier' secretbox event per update per tier, under a tier key that is `crypto_box_seal`ed to each tier
  member's box key ('tier-key', durable + acked, rotated when the tier's members change). Cost: one extra event per
  distinct tier, only while overrides differ from the crew. The receiver merges a tier and the broadcast of the same
  fix (same `t` and precision) instead of letting the later one wipe fields.
- **Compatibility**: capability `userShare` (4096), protocol 8. Builds without it never get a tier: a grant to them
  falls back to the crew level; a restriction still holds (they only read the broadcast, which is lowered) — so while
  someone in a crew is restricted, older builds in that crew also see the lowered level. Unknown peers are tried.
- **Not per friend**: stats, trips, places, hazard reports and emotes/chat stay crew-level (a Hidden override does stop arrival/departure/driving-home messages to that friend). Stats/places live in the crew-wide Yjs doc,
  where a per-member restriction cannot be enforced without per-recipient profile sealing.
- **Old precise channel**: the pre-D52 'sender-key' was sent through the router's crew-epoch envelope, so any member
  could read it (the per-friend precision was cosmetic against a modified client). New senders no longer use it;
  receivers still read it from older senders.
- The first-time "each crew has its own sharing level" banner is removed from the crew sharing screen (it showed
  above the location options); the tip stays on Settings → Tips.

**D53 — Emotes: Crew Radio voice, edge pop-ins, ride mutes.** Preset emotes now speak an original gruff "Crew Radio"
biker-announcer persona (`tools/voice/lines.json`, en/fr/ru, 2 variants each, <= 2 s; no lines or audio from any game or
real person) synthesised offline with Piper (MIT) and public-domain/CC0 voices, pitched down with saturation, radio EQ
and a short slap reverb (`tools/voice/build.mjs`), mono Opus 20 kbps, ~160 KB with the stings; the old chiptune WAVs are
gone. Non-verbal stings (horn, whoosh, pop, cheer) layer under the voice; combos and live streaks escalate the sting
volume and rate (pitch) per layer, capped (`EDGE_AUDIO`), with a cheer finale. Presentation is Life360-style: emoji pop
in from the side edges and top/bottom in a staggered, bouncy cascade that grows with the count (<= 80 pieces, UI thread,
deterministic per emote id), plus a sender chip (avatar, name, xN). The planner (`shared/emoteBurst.ts`) never places
pieces or the chip on the occupied layout rects (top banners, speed, footer, MsgBlips column). Driving: two soft edge
pops and the chip only, voice ducked and only when allowed, no stings. Ride mutes (`shared/rideMutes.ts`): "Mute
{name}" (chip x or long-press, emote screen chip) and "Mute all" (chip bell, emote screen chip; a bell-off badge undoes
it while driving) silence emotes, quips and chat notices until the ride ends (navigation ends, or 5 min not driving).
Muted emotes still reach the friend log and are counted into the friend's emote digest. Rejected: imitating any
existing voice; on-device TTS for presets (voice quality and offline availability vary by phone).

**D54 — Two-colour looks: optional trims, lens colour, natural ride materials.** Audit: hair ties, top trims (jersey
collar/cuffs/number, hoodie strings, jacket pockets), bottom stitching/stripes, hat bands/pompoms/rims, extra straps
and chains, all lenses and most ride secondary parts were fixed colours; glasses had no finish; the cart basket, the
skateboard wheels and the scooter stem ignored the ride colours. Now: each fixed trim of a slot is its own
`<slot>2_<name>` material and one optional trim colour per item (`trim.{hair,top,bottom,hat,accessory}`) repaints them;
unset, every style keeps its built-in trims (hair ties and hat bands keep the auto accent). Optional `lens` (`#RRGGBB`
or `clear`): dark lenses (`lens_dark/mirror/neon`) take the colour as is, tinted ones (`lens_tint/pink/amber/red3d/
blue3d`) blend 0.6 toward it, the new clear lenses of open frames (round, wire, square, nerd, catEye, monocle) blend
0.3 and stay see-through; `clear` turns every lens see-through (opacity 0.25, no glow). `glasses` joined
`FINISH_ITEMS` (frame). Rides: `accent_<name>` parts (rims, seats, chrome frames, gold trims, tub rim) take the
optional accent, unset they keep their look; `paint_<name>` natural materials (hot dog bun, wooden skateboard deck,
rug) stay natural until the rider picks a paint colour (`tint: true`, blend 0.5). Every ride now has an accent. All new
fields are optional, so old payloads parse and old peers ignore them; no new palette slots (an old build's
`isAvatarConfig` still passes). Rejected: palette slots per trim (a default would repaint existing looks) and a `clear`
finish (finishes are wire-global and would also show for car paint). Old skateboard and carpet looks change from the
paint colour to the natural deck/rug until re-tinted.

## D55 — Crew clusters and group scenes on the home map (2026-11-26)
Friend markers closer than `CLUSTER.overlapPx` (52 dp; 64 while driving/navigating) on screen merge into one cluster
(single-link, `packages/shared/src/crewCluster.ts`). Screen points come from `getPointInView` when the camera settles
(existing CameraGestureObserver) or presence changes, throttled to 400 ms: no per-frame work, no onCameraChanged.
Tap: our own Web-Mercator fit (`fitZoom`, padded, capped at `maxZoom` 19) then `setCamera`, because rnmapbox
`fitBounds` has no max zoom and over-zooms on near-identical points; at max zoom the tap opens a list sheet whose rows
are the existing `LiveRow` and open the usual crewmate screen. Members within `sameSpotM` (25 m, same building) draw a
group scene: frozen cells of each member's EXISTING walk sheet (3 frames x 16 headings) placed by 2D transforms,
from a generated library (`groupPoses.ts`: 12 formations x 5 frame patterns x 4 leans x mirror, deduped; >=100 per
count 2..8), picked by FNV-1a of sorted member ids. Rejected: a new 3D group bake (cost, bake time per combo);
Mapbox ShapeSource clustering (works on symbol layers, our markers are RN MarkerViews with baked sprites).

## D56 — Per-friend sharing: Same as crew | Custom, stats overridable (2026-11-26)
- A friend's sharing is a two-way segmented control: **Same as crew** (no override; a read-only summary of what they
  see now: location level + the crew that grants it, speed, battery, stats) or **Custom** (a full `UserOverride`).
- Several shared crews: each crew sends its own `override ?? crew` data, so the summary is the most permissive crew
  (`shareSummary`, packages/p2p/src/shareSummary.ts); the location level names that crew.
- Switching to Custom pins every override field to what the friend sees now (`customFromSummary`), so nothing changes
  until a toggle does; back to Same as crew clears the override (`setOverride({})`), same persistence and re-publish.
- Mode is derived, not stored: override present => custom (`shareUserMode`).
- Stats became overridable per friend (`stats`, `trips`, partial `statsVis` on `UserOverride`) because the stats
  aggregate is sealed per recipient; `statsAllowed(resolvedPolicy, group)` is the one gate the sender calls. Places,
  emotes and chat stay crew-wide (crew Yjs doc / crew channel).
- Crew screen and Custom share one component (`ui/share/ShareFields.tsx`): location segmented, data switches, stats
  fields. Older peers ignore the new override fields (they are local only).

## D57 — Leaderboard aggregates and the You | Leaderboard stats tab (2026-11-26)
- **Headline stats** are km driven and km walked for the selected period (calendar week Monday-based / calendar month /
  all time, local time zone, existing `periodStart`). The active-day streak stays computed and shared (old peers and the
  weekStreak badge depend on it) but is shown only as a minor line.
- **Leaderboard data** is a new content-minimal `stats-agg` message (protocol 9, cap `statsAgg` = 8192): per period, only
  counts and totals (`packages/shared/src/stats/aggregate.ts`): drives, km driven/walked, walks, longest km, score +
  scored km, events/100 km, night/early starts, distinct places, home leaves/returns, no-hard-brake streak, plus a
  period key `k` so receivers drop last month after rollover. No routes, places, ids or coordinates.
- **Policy**: built per recipient and box-sealed to that friend (like companions), every field group passed through
  `statsAllowed(effective(crew, friend), group)` (D56) before sealing. Stats off = nothing sent. Home counts got their
  own visibility group `home` (default off) since they reveal routine. Receiver re-validates with a strict whitelist.
- **Cost**: event-driven only (start, maintenance every 6 h, after a saved drive, on policy change); per-peer dedup,
  unchanged payloads resent at most daily, at most one flush a minute; a member heard from for the first time this
  session gets ours once (late joiners, no polling). Known older builds are skipped; unknown kind is ignored by them.
- **Categories**: driven, walked, longest trip, drives, best score and smoothest (both need ≥ 20 km), no hard brakes,
  home runs, night owl, early bird, places. No top speed (don't reward speeding). "Time with the crew" skipped: no data
  source exists. Ties share a rank, order by km then id. A friend without a current aggregate, or hiding a group, is
  simply absent from that card.

## D58 — Friendly pings, smart quick picks and the catch-up fanfare (2026-11-26)
- **New presets without a protocol bump**: 7 pings (thinking of you, I'm here, need a ride?, welcome home, charge up,
  drive safe, you rock). On the wire they go out as their nearest legacy preset plus `p2` (`toWire`/`fromWire`):
  older builds validate and show the fallback, newer builds read `p2`, and an unknown `p2` from a future build degrades
  to the fallback. No capability bit needed, so `protocol.ts` is untouched. Pings reuse their fallback's voice lines
  and sting (no new audio).
- **Picker**: one vertical ScrollView is the formSheet's only scroller (detents 0.7/1). Root cause of the thin, stuck
  "Recent": the old layout put a flex:1 ScrollView between fixed siblings (mutes, banners, record button) in a 0.6 sheet;
  on Android the sheet only hands drags to a nested-scroll child, so the outer list never scrolled and only the inner
  nestedScrollEnabled Recent list did. Recent is now a horizontal snap row of chips (who · what · when, tap to resend).
- **Quick picks** (`shared/emoteSuggest`): reply to their last emote, their place moment (arrive home → welcome home),
  low battery (when shared) → charge up; while they drive only the driving-safe set. Favourites = long-press pins, then
  presets sent ≥ 2× in 30 days. ×1/×3/×5 bursts (one at a time to a driving friend). Two-way daily streak chip.
- **Notifications**: sent at receive time when not foreground (a JS timer may never fire in the background), one per
  sender with a running count and last 3 emoji; actions Send back + two quick pings; the notification is dismissed
  after an action; "Send back" before the engine runs is kept in the outbox.
- **Catch-up**: seen keys persisted (a relay replay after a cold start never re-celebrates), quips join the queue,
  one card per sender in a root box-none layer (works when opened from a tap onto another screen), tap to skip, Skip
  for all; driving/navigating: tiny toast, sound only under the existing driving-sound rule.

## D59 — Route chooser: corridor probes, road-class costs, corridor labels, colours, minimum fit span (2026-11-26)
- **Root causes (owner report: a back-street shortcut recommended over the motorway and the regional road).**
  (1) Discovery split on unplausible base routes (a long out-of-the-way alternative took two of three splits) and at
  peak hours never probed the motorway corridor: Directions' own 1–2 alternatives were both regional-road variants, and
  sibling-exit / divergence vias filled every slot with near-copies of one corridor. A forced via on the motorway came
  back within a few minutes of them. (2) `fastRoadM` classified each whole step by its first intersection, so steps
  entered by a ramp counted as non-motorway (base motorway route measured ~0.54 instead of ~0.85), weakening the tie-break.
  (3) The tie-break ignored time inside the band: a route ~3 min slower won on 1–2 fewer lights. (4) Labels compared each
  route with its closest twin, so two motorway variants differing only near the door were named by the last street,
  bare refs ("50") were shown, and a ref-less step of a numbered highway counted as a different road.
  Learned habit (up to 5 trips × 60 s) on the owner's phone may also have contributed; it is not visible off-device.
- **Discovery** (`DISCOVERY.callBudget` 8 → 10): splits and probes seed only from plausible base routes; two corridor
  probes run with the splits: *avoid* = the fastest base route again with `exclude=point(lng lat)` on its longest
  mid-route step (results that pass within 60 m of the point are dropped: an ignored exclusion), *stay* = at the first
  motorway/trunk exit with ≥ max(5 km, 15 %) of the trip left, a bearing-constrained silent via 800 m down the mainline
  (cached at the point the route really passed). Tilequery was tried and dropped: it only sees one tile.
- **Selection**: end zones (max(1 km, 10 % of length) ≤ 8 km) are ignored for a second distinctness test; routes that
  differ mid-route go first, then at most one end-only variant; the quickest route with ≥ 40 % motorway keeps a slot.
- **Ranking** (`CANDIDATES.recommend`): `expectedS` (ETA: live + control allowance × learned correction) is unchanged;
  ranking uses `costS` = expectedS + 10 s/km local street + 4 s/km collector + 5 s/left turn + 3600 s on a closed
  incident + the app's hazard cost (`routeHazardCostS`: closure 900 s, crash 120 s, works 45 s, hazard 30 s, pothole
  5 s × confidence, police/cameras 0, cap 1800 s, direction-aware). Eligible band = max(150 s, 4 %) + motorway share ×
  120 s; inside it the lowest cost + predictability penalty wins. Off-route reroutes and the in-drive re-evaluation
  use the same `recommend`, re-evaluation decides on `costS`.
- **Labels**: per-intersection road classes and a cross-candidate name → ref map; refs shown the local way (Québec
  "A-n" for 1–99 / 400+, "R-n" for 100–399, direction suffixes dropped; elsewhere as published); end-zone road weighs
  0.2; a numbered / major road carrying ≥ 15 % joins as corridor context ("A-n, A-m", "R-n, Montée …"); texts are
  unique (fallback: the route's two main corridor roads, then a letter). Tags: Fastest, Highway, Fewer turns, No tolls,
  Shortest; each card shows "+N min" vs the fastest and a colour chip.
- **Colours**: alternatives were near-black because Standard-style lighting shades custom layers at dusk / night
  (emissive strength 0 by default) and they were grey. All our route lines now set `lineEmissiveStrength: 1`; each
  candidate has its own non-traffic colour (`ui/map/routeColors.ts`), the selected one wider with a casing and traffic
  colours only on slow stretches; data-driven colours use `coalesce` so a missing property can never render black.
- **Camera fit** (`shared/cameraFit.ts`, `CAMERA_FIT`): fits show at least 300 m each way and never end past zoom
  17.5 (route preview and "show us both"); the crew-cluster tap keeps its D55 max zoom 19 by design.
- **Hazards**: a report whose known heading differs from the route direction by > 120° (other carriageway) is neither
  announced nor priced.
- **Follow-ups**: a re-evaluation offer is decided on `costS` but says / shows only expected-time savings (a closure
  ahead is never announced as "saves 60 min"); hazards Mapbox also reports are not charged (already in its durations,
  and the preview republishes the selected route's incidents, which would bias against that route); of two end-only
  twins the faster is labelled by its corridor and only the slower one by its end roads. Planned works / closures
  that have not started are already dropped by the feeds (Québec 30 min lead, Montréal future starts).

## D60 — ETA truth and Mapbox request budget (2026-11-26, in progress)
- **Evidence.** On public-landmark test trips at a weekday evening, Mapbox `congestion` was "unknown" (no live probe
  data) on 0 % of motorway length, 4 % primary, 21 % secondary, 39 % tertiary and 96 % local street length. A live
  motorway jam is priced, the same jam spilling onto a parallel shortcut is not (historical speeds only), so a
  shortcut is optimistic exactly when it is recommended. `depart_at` runs return no live data at all (predictive only).
  Not proven on the owner's own drives: the last pulled database had no route traces.
- **Ranking** (`shared/navigation/etaBias.ts`, `recommend.ts`): per road group (motorway/trunk, primary/secondary,
  tertiary, local) and period (weekday peak / other) a ridge-fitted multiplier of actual / predicted, shrunk to 1 or to
  crew multipliers; habit drives (past trips vs the router's typical time, no preview needed) and preview samples (now
  with per-group parts and origin→destination leg time from the fixes). Route correction shrinks toward the group
  factor. Peak-only ranking costs: 0.5 σ risk, 8 % of no-live-data time (fades with measured drives); leaving the
  highway at peak needs max(240 s, 8 %) lower cost. Habit bonus off once a route has ≥ 2 measured drives. ETA shown
  changes only with measured drives.
- **Requests**: `shared/apiBudget.ts` daily counters + soft/hard caps (all Mapbox calls via `getJson`); result cache
  (4 min) and discovery modes full / warm (weekly per O/D and period) / lean (`navigation/routeCache.ts`); avoid probe
  skipped when a motorway and another corridor are already found; speed-limit cell cache (`shared/speedLimits.ts`)
  before Map Matching; search answer cache; re-evaluation gated by the budget.
- **Crew**: multipliers ride in the sealed `stats-agg` payload (`eb`, only to friends who may see my stats).

## D61 — OSM fixed cameras via Overpass, no right turn on red on the island of Montréal (2026-11-27)
- **OSM cameras** (`packages/hazards/src/sources/osm.ts`, source id `osm`): nodes `highway=speed_camera` plus `device`
  members of `type=enforcement` relations (`maxspeed | traffic_signals | average_speed | mindistance |
  red_light_camera`) become `camera` hazards (subtype `speed_camera` / `red_light` / `average_speed`, heading from
  `direction` degrees or cardinal). Fills the gap outside Québec (Ontario ASE cameras, red-light cameras, abroad); in
  Québec it merges with MTMD photo radars (60 m camera radius, MTMD ranks first). Licence ODbL 1.0, credit
  "© OpenStreetMap contributors, ODbL" on the hazard sheet and in Help → licences.
- **Load on a volunteer service.** overpass-api.de policy (OSM wiki "Overpass API"): < 10 000 queries and < 1 GB a day
  summed over all users of an app, divide by 100 for regular use, identify the app (User-Agent), back off after
  429/406. We fetch 0.5° cells, each at most once a week, ≤ 4 cells per cycle, only on the chore peer (charging +
  Wi-Fi, someone driving or the map open), exponential backoff 15 min → 24 h with rotation to maps.mail.ru (VK Maps,
  documented "no request limitations, use in any project"). A crew of a few phones makes a handful of queries a week.
  Cells persist on the phone (`osmCameras` kv) and every phone reads its cache with `cached()` (no network); results
  are also shared with the circle. Endpoints are a constructor parameter, so a self-hosted Overpass or the home relay
  (D13) can replace them. private.coffee/kumi was not used (asks for notice for larger projects; its data lagged months).
- **Right turn on red** (`shared/navigation/rightOnRed.ts`): banned island-wide on Montréal (SAAQ "Turning right at a
  red light"; regulation C-24.2, r. 9.1), allowed elsewhere in Québec. Right / sharp-right turns whose maneuver
  intersection has a traffic signal and lies on the island are counted (`controls.noRedRightTurns`) and cost
  `noRedRightS` = 8 s each in ranking only (never in the ETA). The island outline is coarse (~0.5–1 km); posted
  local bans elsewhere are unknown to us.
- **Rejected.** Ontario 511 (`511on.ca/api/v2`): now requires a registered account and per-developer key; its terms
  sit behind the login, so the licence could not be checked: skipped until the owner registers and reads them.
  Environment Canada weather alerts (`api.weather.gc.ca/collections/weather-alerts`, live, en/fr): polygon alerts do
  not fit the point hazard model and need route-overlap UI; deferred. OSM maxspeed / signals via Overpass for routing:
  per-route corridor queries would be heavy Overpass load and Mapbox already returns maxspeed and signals.
  Waze Live Map / scraping: still excluded (D40).

**D62 — Waze Live Map adapter re-enabled (owner decision, supersedes D40).** The owner asked for it again, as the original
spec (F4) required. `HazardService` takes an optional `WazeLiveMapSource`; `fetchWaze` uses it first (default
`wazeEnabled: true`, owner-signed kill switch), and falls back to the paid API (still off, cap 0) only when the live
map is killed or blocked. Kept limits: ≤ 1 request / 2 min / area, only while someone drives or the map is open, bbox of
the route or view, results shared encrypted with the crew, health check (blocked / shape-changed retry ≥ 30 min), "Waze"
attribution and age. No proxies, spoofed tokens or challenge solving: if blocked, it degrades to the other sources.
The endpoint is an undocumented private API and may break or be refused at any time.

## D63 — Crew-sensor insights: road roughness, learned stop delays, leave-by (2026-11-27)
Pure logic in `packages/shared/src/insight/` (tunables in `insight/thresholds.ts`, Vitest `shared/test/insight.test.ts`);
not wired into the app yet.
- **Road roughness / potholes** (`roughness.ts`): the IMU linear-acceleration magnitude the trip pipeline already samples
  is placed on the latest good fix (accuracy 25 m or better, at least 30 km/h, fix at most 2 s old), scaled by
  sqrt(54 km/h / speed) and pooled as RMS per 50 m grid cell. Only cell values are shared, never traces. A spike of
  6 m/s² or more counts toward a pothole suggestion only when 2 or more distinct drivers hit one in the same cell, so a
  dropped phone or one kerb does not create a report. Google and Waze rely on manual reports. Ours come from the crew
  driving past, and nothing they don't already share leaves the phones.
- **Learned stop delays** (`stopDelays.ts`): 5–180 s stops inside drives, pooled per 30 m cell and 3 h band, give the
  median wait once 3 or more are seen. This is meant to replace the fixed per-signal and right-on-red seconds (D59/D61)
  with measured ones where the crew drives. The final park (over 180 s) is excluded.
- **Leave-by** (`leaveBy.ts`): the 80th-percentile duration of the crew's own past trips between two saved places, on
  the same kind of day (weekday or weekend) and within 90 min of the planned start, plus 2 min buffer. Null below 3
  trips, so the caller falls back to the router ETA. It costs no API calls.
Why: these use data only the crew's phones hold, they need no paid source, and they fit the existing pipeline (IMU,
trip traces, places). Next: aggregate the cells in `stats-agg`, feed `expectedStopS` into `roadPenaltyS`, and show a
leave-by chip on place cards.

## D64 — Free map-point feeds: official Québec fuel prices, MTMD traffic cameras, OSM fuel/chargers, optional Open Charge Map (2026-11-27)
New `packages/hazards/src/pois/` (a `Poi` model next to hazards: fuel / charging / trafficCamera; tests
`hazards/test/pois.test.ts` on recorded fixtures), app side `apps/mobile/src/core/pois.ts`, map layer
`ui/map/PoisLayer.tsx`, point sheet `app/poi/[id].tsx`, fuel search `ui/FuelResults.tsx`.
- **Fuel prices: Régie essence Québec (official, station level).** Since 2026-04-01 every Québec retailer must report
  each regular / super / diesel price change to the Régie de l'énergie (Protégez-vous, March 2026: at most 5 minutes
  after the change). The legal basis is cited by a Régie document as art. 67.1 of the Loi sur les produits pétroliers
  (amended by Bill 69, 2025); the article text itself was **not read** (LégisQuébec refuses automated fetches), so
  whether the law also obliges the Régie to publish is unconfirmed: the duty we verified is retailers → Régie, and the
  Régie does publish. The Régie's public map
  (regieessencequebec.ca) reads one file, `https://regieessencequebec.ca/stations.geojson.gz`: ~2 480 stations, name,
  brand, address, postal code, region, per-grade price string ("166.4¢") and availability, `metadata.generated_at`
  (regenerated every few minutes), `Access-Control-Allow-Origin: *`, ETag, `Cache-Control: max-age=60`. It also offers
  an xlsx download of the same data from the map. **No licence text is published** (site, footer, privacy page,
  Données Québec, and the xlsx all checked; LégisQuébec refused automated fetches). We rely on a file the Régie
  itself publishes for download and on its spokesperson's statement (Protégez-vous) that "other third-party players
  will be able to retrieve data, since we make our data available for download"; that is permission to retrieve, not
  an explicit reuse licence. Credit "Régie de l'énergie du Québec — Régie essence Québec" is shown on every station. **Owner to confirm**;
  if terms appear that forbid reuse, drop `RegieFuelSource` from `core/pois.ts`.
  Freshness: records carry **no per-station change time**, so the age shown is the feed's `generated_at` ("as of").
  Load: chore peer only, every 10 min while someone drives or has the map open, `If-None-Match` (304 when unchanged;
  ~130 kB gzipped otherwise); a phone that opens fuel search with prices > 30 min old fetches once itself. Cached in kv
  (`poi.regie`), dropped after 48 h. Prices are integers in tenths of a cent.
- **Combining sources.** Same-kind points within 60 m merge, same-brand fuel within 150 m (measured on a Montréal
  0.5° cell: 380 OSM fuel nodes vs 374 Régie stations, 334 within 60 m, 19 at 60–200 m, 27 further; merge 9 ms for
  ~1 400 points). Régie / MTMD rank first, then crew, OCM, OSM; per grade
  the newest price wins (`newerPrices`), so a future crew price report (backlog #5) newer than the Régie file wins.
- **Sharing.** New router kind `pois` (fn `chores`, durable 1 h, older builds ignore unknown kinds): compact tuples
  (`encodePois`): priced fuel first, then cameras, unpriced fuel, chargers, nearest to the chore peer's
  position first within each group, capped at 30 kB UTF-8 of JSON (sealed + base64 stays under the ~64 kB relay cap), on change or every 30 min. Received copies are
  kept newest-per-id (`SharedPois`, kv `poi.shared`). Same crew-policy gate as `hazards`.
- **Map / search.** Pins from zoom 11 (orange fuel with the chosen grade's price from zoom 12.5, blue cameras), green
  chargers only from zoom 13.5 (one Montréal cell has ~600); prices older than 24 h are greyed. Only listed for a drive-sized area (≤ 1° × 1.5°). Searching
  "gas / essence / station-service / diesel / заправка / АЗС…" shows a fuel block above the normal results: grade
  chips (regular / premium / diesel, saved as `settings.fuelGrade`), Cheapest / Nearest, 15 km radius, from the local
  cache; the Mapbox search is skipped for those generic words. A phone with no fresh (≤ 30 min) price within 15 km
  fetches the Régie file itself once. Settings switch `mapPois` hides the layer.
- **MTMD traffic cameras** (`ms:infos_cameras`, CC-BY 4.0): ~680 cameras (names stored in French), whole layer weekly (~450 kB) on the chore
  peer. The sheet opens the official Québec 511 viewer page (`URL_FLUX_DONNEE`, only `quebec511.info` links kept); we
  do not download or embed the images, which Québec 511 serves under its own terms.
- **OSM fuel + chargers** via the D61 Overpass client, now generalised as `OverpassCells` (`sources/overpass.ts`; the
  camera source uses it too, persisted snapshot shape unchanged): one combined `nwr[amenity~fuel|charging_station]`
  query per 0.5° cell (Montréal cell: 546 kB, 44 s on overpass-api.de, 1 006 points, 164 kB cached), refreshed at
  most every 30 days, `access=private/no` skipped. OSM `fuel:*` price tags are not
  used (rare, unstandardised, undated).
- **Open Charge Map**, optional: only with `OCM_API_KEY` in `.env` (→ `extra.ocmKey`), otherwise `disabled`. Terms
  (openchargemap.org/site/about/terms): user data CC BY 4.0, third-party records keep their provider's copyright, apps
  must show the data-provider attribution and licence. We ask `opendata=true`, also drop records whose
  `DataProvider.License` is not a recognised open licence, and show "provider · licence" per record. Daily per area.
  Not tested live (no key here).
- **Diagnostics.** `ApiKind` gains `overpass`, `regie`, `mtmd`, `ocm` (counted, never capped), shown in Settings → Help →
  Diagnostics; feed health (`regie`, `osm-poi`, `mtmd-cam`, `ocm`) joins the hazard health list.
- **Rejected / not done.** `ms:stations_meteoroutieres` is a frost / thaw depth network (daily `gel`/`degel` metres,
  used for spring load limits), not live road weather: no driver value. `ms:evenements_inondation` was already in
  use (D44). OSM `amenity=parking`: a 0.5° Montréal cell is thousands of features, heavy on a volunteer Overpass;
  skipped until it can be asked for a small area around a destination. Régie daily regional averages: superseded by
  station-level data. NRCan / Statistics Canada fuel prices (city or monthly averages) for outside Québec: not
  implemented; outside Québec there is no free official station-level feed, so stations show without prices.
  GasBuddy / CAA: proprietary, no scraping.

## D69 — Offline crew mesh: narrower scope, BLE convoy beacon, prototype first (2026-11-27)
Study: `docs/MESH-FEASIBILITY.md`. No full mesh. Wi-Fi Direct (seconds of setup and user prompts), Wi-Fi Aware (absent
on the OnePlus 8), Google Nearby Connections (closed SDK that needs Play services) and GATT meshes (links break while
moving) are rejected. Candidate: an Android-only, connectionless, single-hop BLE 5 extended-advertising beacon that
carries a compact (~140 B) sealed presence/emote. It reuses the circle epoch key (AEAD) and the member Ed25519 signature
and adds a rotating sender tag. It runs only during drives, inside the location FGS, as a fallback `proximity` transport
for `presence`/`emotes`. Estimated range 50–150 m (1M), 150–400 m (Coded); battery +0.3–1 %/h. iOS is out of scope
(no ext-adv / Coded control). Gate: a two-car range test on the OnePlus 8 plus a second phone. Go at ≥90 % beacon
delivery at 100 m on Coded, no-go under 50 m. Prototype 2–3 days, production ~1.5–2 weeks.
Why: convoy cars that follow each other stay within ~100 m, so tunnels and short dead zones are covered cheaply. A
separated convoy is out of range of any phone radio, and only LoRa hardware (Meshtastic) would cover that.

## D70 — Road-weather route warning + free trip feeds (2026-11-27)
- Slippery-road warning without crew sensors: ECCC weather-alert polygons (api.weather.gc.ca `weather-alerts`, ECCC
  Data Server End-use Licence, "Data Source: Environment and Climate Change Canada") and the MTMD winter road
  conditions already shared as `quebec:cond:*` hazards, intersected with the active route
  (`packages/hazards/src/roadWeather`). One warning per zone (kept across reroutes), spoken in the alert voice +
  haptic + a 10 s drive banner with the credit line; generic "Hazard ahead" is no longer spoken for condition segments.
  ECCC is fetched by the navigating phone only (route bbox, ≤ 1 req / 15 min): polygons are too heavy for P2P.
  Watches are ignored; statements only when their text mentions icy/slippery roads. Tunables: `ROAD_WEATHER`.
- CBSA border waits (open.canada.ca, OGL – Canada): fetched only when the route bbox contains a QC/ON port; spoken +
  banner once ~30 km before the port, direction-aware (`info/border.ts`, public port coordinates).
- Wikipedia nearby on the place sheet (CC BY-SA 4.0, text only, link + licence line), cached 30 days per ~100 m cell.
- All three have HealthTrackers (`eccc`, `cbsa`, `wiki`) and API-budget counters (Diagnostics).

## D67 — Where did I park (2026-11-27)
- When a drive ends (the existing trip detector: stop dwell or walk-away), the last trip point becomes the parked spot,
  oriented to the last moving heading. Passenger trips never save one; marking a trip passenger forgets its spot.
- Skipped: own saved places of type home / second home (radius + 40 m), checked first with no network call; then one
  small Overpass `around:40` query (roads, parking areas, buildings; cached per ~11 m cell for 30 days in kv):
  driveway or private service way nearer than any street, a house with no street within 14 m, a private lot by a
  house. Saved as lot (inside/at `amenity=parking`), street (≤ 14 m of a street), or unknown when offline (a spot too
  many beats a lost car). Tunables: `packages/shared/src/parking/thresholds.ts`.
- Cleared when a new drive starts within 250 m of the car, after "Forget after" (12 / 24 / 72 h / next drive, default
  24 h), or on Forget. Settings → Driving: toggle (default on) + Forget after.
- Map: the user's own vehicle baked without the rider (`parkedSheet`), 44 dp, hidden while driving; tap → `/parked`
  sheet: time, street/lot, distance + walking minutes, Walk there (Mapbox Directions `walking`, counted in
  Diagnostics; straight line when offline/no token; ends within 20 m), note (80 chars), Forget, Share with {crew}.
- Private by default: spot, note and settings live only in the phone's kv table; nothing writes them to a crew doc,
  presence or the router. The only way out is the explicit per-spot "Share with {crew}" (one crew chat message with
  street, note and an openstreetmap.org link). A global auto-share was not added (would post into chat every drive).
  Replay test `tools/replay/test/parking.test.ts` checks every router kind a crewmate receives during a drive + park +
  walk away carries no spot, note or street until Share is tapped.
- Walk-away notice: silent "Parked on {street}" notification (app in background) the first time the user is 40 m from
  the car within 30 min of parking; opens the sheet.

## D66 — Ambient safety check-in after a long remote stop (2026-11-27)
- **What.** While travelling, a stop of 5 min or more (Settings → Driving: 5 / 10 / 15 min) somewhere remote makes the
  phone ask once: "Are you OK?" with one big "I'm OK" on an alerts-channel notification and a root-mounted in-app card.
  If it is still unanswered after `graceS` (3 min), each opted-in crewmate gets a sealed `check-in` message with the
  stop position and time. A late answer, or driving off, sends "all fine" to the same people. A crash-like spike (the
  trip pipeline's `crash` event) followed by no movement asks after 45 s and alerts 2 min later, whatever the place.
  The app never calls anyone.
- **Pure logic.** `packages/shared/src/safety/` holds `CheckInMonitor`, `assessStop`, `looksLikeJam` and the
  surroundings query/parser. Tunables are in `safety/thresholds.ts`. Tests are in `shared/test/checkIn.test.ts`, with
  fixtures in `test/fixtures/check-in-stops.json` (remote roadside, rest stop, home, traffic jam; public places only),
  and in `tools/replay/test/checkIn.test.ts`, which runs through the real trip pipeline, crash included. Times come
  from the fixes, so replay works.
- **Why the monitor owns its stop.** The trip detector ends a trip after 180 s stopped (walk-away after 60 s). By the
  5 min mark the trip is over, the profile is `still` and the IMU is off. So the monitor keeps its own stop: it opens
  when the car drops below 5.4 km/h within 10 min of doing 30 km/h or more, and closes on more than 40 m of movement,
  any move of 150 m or more, or walking.
- **What makes a stop ordinary.** Each of these cancels the ask:
  - inside a saved place (mine or the crew's), its radius + 100 m
  - within 1 km of a Home
  - within 300 m of the navigation destination
  - a learned D63 stop-delay cell (built on the phone from the last 20 trips)
  - a cell where I answered OK before (250 m)
  - a jam / closure / accident hazard within 500 m
  - a crawl or stop-and-go in the 3 min before the stop (a jam)
  - a cached fuel station or charger within 150 m (D64)
  - OSM within 150 m showing buildings, residential landuse, residential streets, driveways, rest or service areas,
    parking, fuel, food, toilets, shops, tourism, signals or stop signs

  Unknown surroundings (offline, which is likely at a remote spot) still ask. Asking is harmless, and nothing is ever
  sent without asking first.
- **Overpass load.** We don't add buildings to the 0.5° D61/D64 cells: one cell near Montréal holds hundreds of
  thousands of buildings. Instead, once a stop reaches 90 s, the app makes one `around:150` query with three
  `out count` blocks, a few hundred bytes. The result is cached per 250 m cell for 90 days and counted as `overpass` in
  Diagnostics. A crew makes a handful of these a month. The parking agent's D67 `parkingQuery` returns geometry for
  roads, lots and buildings, which costs more than a yes/no needs, so it was not reused. The two could share one
  lookup later.
- **Privacy and opt-in (D56 model).** `SharingPolicy.checkIn` and `UserOverride.checkIn` are new, and absent means off,
  so no existing crew is opted in silently. The switch is in:
  - the crew screen ("What this crew sees")
  - a friend's Custom sharing
  - the onboarding crew step (one switch, preset on, for the crew created or joined there)
  - the new-crew card on the crew screen
  - a confirmation step on `/join` after a link, QR or code join

  Opting in means consenting to send the exact stop position in an alert, even to a crew that normally sees a coarser
  location. A friend hidden by their own override gets no alert unless that override turns check-in on
  (`checkInAllowed`). Receiving is symmetric: alerts are shown only from crewmates I opted in to myself (crew policy, or
  my override for them).
- **Wire.** The new kind is `check-in` (fn `arrivals`, durable 6 h, acked), sealed per recipient through
  `companionSend`. There is no protocol bump and no capability bit, because older builds ignore unknown kinds. Payload
  is `{ v: 1, s: 'alert', lat, lng, acc, since, crash, t }` or `{ v: 1, s: 'ok', t }`. A crewmate's alert opens their
  screen, which shows a danger banner with "route there".

## D65 — Convoy mode (2026-11-27)
A convoy is a group drive (D46) whose members follow one leader. Pure logic in `shared/companions/convoy.ts`
(tunables `CONVOY` in `thresholds.ts`, Vitest `shared/test/convoy.test.ts`, 3-car replay `tools/replay/test/convoy.test.ts`).
- **Wire**: same `drive-along` kind and `v: 1`. `session.convoy = { on, leader, rev }`, carried by the invite and by a
  new `convoy` op. The host turns it on or off and picks any joined member as leader. The leader may only hand the lead
  on, and an older `rev` is ignored. A leaving leader hands the lead to the host, and a leaving host-leader to
  `successor` (no message, every peer agrees). There is no capability bit: builds without convoy ignore the op and the
  field and see a plain group drive (no strip order, no follow prompt). This also avoids a protocol bump colliding with
  other work.
- **Route**: the leader always shares its route (`route-share`, thinned ≤ 300 points) while in convoy, whatever the
  "Share my route" toggle says. A follower gets a one-tap "Follow X's route" pill (`noticePolicy('groupDrive')`,
  deferred before a turn). It fetches the rest of the leader's line from where I join it, as a via-constrained
  Directions query (`currentRouteQuery`). That is one call, skipped when the API budget is off, and it starts guidance on
  that route. A later reroute after leaving it goes back to the normal fastest route.
- **Gaps along the route, not straight line**: every phone projects all members onto the reference line, which is the
  leader's own nav route on the leader's phone and the shared line elsewhere. Projection is windowed (60 m back,
  ≥ 1.5 km plus speed ahead) so a route that doubles back never jumps legs. A leader reroute (new line starting
  ≤ 500 m from the leader's place) keeps the old line up to the leader and appends the new one, so the cars behind
  keep their place and history. Any other new line resets the tracks. Order = position along the line, and
  arrived members are at the front. Time gap = when the car ahead passed my current point, from its position history
  (30 min, ≤ 600 points), else distance over my speed (≥ 8 m/s). "N lights" = signals between us on my own nav route,
  which needs both cars on it; `NavRoute.signalsAlongM` is now parsed from Mapbox intersections. It is used only for
  1–3 signals within 2 km, else minutes (≥ 1 min), else metres.
- **Callouts**: spoken only about my neighbours (the car ahead of me, the car behind me) when the label bucket changes
  and holds for 10 s, at most every 90 s per car. In convoy the old straight-gap cues (D31) are off for members, and
  "different route" stays.
- **Regroup alert**: per member, the gap to the car ahead exceeds the distance limit (1 / 2 / 5 km, default 2) or the
  time limit (2 / 3 / 5 / 10 min, default 3). It must hold for 20 s, re-arms only under 60 % of both limits, and repeats
  at most every 5 min. Every phone runs the same watches, but only the leader and the car directly ahead of the gap
  are told, never the straggler. The alert is spoken as an alert, so it is heard in "alerts only" voice mode too (gap
  callouts are guidance). A spoken line is held while a turn is < 250 m away, then
  dropped after 60 s. It also shows a non-interactive banner row in the companion strip for 8 s, hidden near a turn.
- **UI**: no new screen. The companion strip (D31 safe positions) lists members in line order with an order badge
  (leader tinted) and the signed gap. The map name chip shows "2. Sam" from a low-rate `convoyOrder` store, so the map
  tree only re-renders on an order change (D28). The drive-together screen has a Convoy toggle (default on when sending),
  plus a leader list with "Make leader", regroup limits, "Mute convoy alerts" and "Follow". The arrival summary adds
  "+N min" after the first arrival.
- **Per-crew mute**: device-local `convoyPrefs` (kv), with no change to the settings store. The crew is the session's
  crew, else the first crew (by id) that holds every joined member. Mute silences callouts and regroup alerts, not the
  strip.
- **Not done**: auto-forming a convoy for crewmates who navigate to the same place outside a group drive. Destinations
  are not on the wire, and broadcasting them would be a privacy change.

## D68 — Trip memories (2026-11-27)
- **Where**: no new tab and nothing on the map. Entry is a sparkle button in the Drives header (`/memories`), plus at
  most one dismissible recap card at the app root after a group outing (never while driving/guiding, never over the
  catch-up fanfare, shown once per memory, `mem-recap-card`).
- **Grouping** (`packages/shared/src/memories`, tunables in `config.ts`): my drives chain into one outing when the stop
  between them is ≤ 3 h. A crewmate was there when their fixes (as received on my phone, exact precision only) stay
  within 450 m of my interpolated position for ≥ 8 min or ≥ 35 % of the outing; fix gaps > 4 min add no together-time.
  Drive-along / group-drive membership counts too. A solo outing is kept only when notable (≥ 150 km, ≥ 3 h driving,
  longest in 30 days, or a stop in a new city). Outing id `o-<first trip id>`.
- **Recap**: compressed playback (moving time to ~24 s, each stop one 1.2 s beat) with every member's 3D ride on the
  map, trails, emote bubbles as the clock passes them; highlights scored and capped at 4 (distance, time out, top speed
  incl. a crewmate's when shared, farthest, stops, crew, hype champ, photos, night owl / early bird); who joined and
  when; named stops (my places, else the visit city: no geocoding calls); timeline; reactions (6 emoji, toggle).
- **Sharing** (`packages/p2p/src/memories.ts`, protocol 10, cap `memories`): kinds `memory`, `memory-photo`,
  `memory-blob`, `memory-react`, all box-sealed to each outing member (not the whole crew) and built per recipient from
  my effective policy (crew + override): the post needs trip history; my route only with exact location; top speed
  only with stats and speed; photos and reactions follow the emotes switch. Receivers match a post to their own
  memory by alias or window overlap (≥ 30 % of the shorter), else keep a remote-only memory.
- **Photos**: gallery (system picker) or camera, re-encoded on device by a new `platform.photos` service (Kotlin
  `PhotoTools`: ≤ 1600 px, ≤ 220 KB JPEG, EXIF rotation applied, metadata incl. GPS dropped), sent as hash-verified
  16 KB chunks (quips' chunker), max 6 per member per memory, own LRU store (120 MB, `memories.blobs`). Each photo
  carries an expiry: 90 days after the outing (max 365), then deleted on every phone unless that phone keeps the memory.
  The sender can withdraw a photo. Photos never leave the crew: the share card excludes them.
- **Share card**: 1080×1350 PNG drawn with react-native-svg (already a dependency, MIT) and its `toDataURL`, saved to
  Pictures/CrewMap and handed to the share sheet. It carries only my route and numbers, crewmates as initials, top
  emotes. No new libraries. A video clip was not built: it would need an encoder library.
- **Storage / retention**: `mem_tracks` and `mem_events` are raw and follow the retention purge; `memories` rows are
  self-contained. After retention an unkept memory loses its tracks and routes but keeps its digest, so the season /
  year review still counts it. "Keep" (heart) exempts it from both retention stripping and photo expiry.
- **Season review**: computed on the phone from its own memories only (outings, km, hours, photos, emotes, week streak,
  busiest month, most rides with, top places, longest), offered for the current and last season and this / last year
  when ≥ 2 outings.

## D71 — Lane guidance: every lane, approximate current lane, OSM lane dividers (2026-11-30)
- **All lanes, always** (owner): the strip shows one cell per physical lane with every movement it allows. Banner `sub`
  lanes (what Mapbox shows) set the lanes; intersection lanes only add movements / validity flags when the count
  matches, or stand in when there is no banner. This reverses the earlier bay folding and count-merging
  (`foldUnusedBays`, `mergeToCount`, removed): a short pocket mapped as a full lane now shows as its own lane. When no
  lane can be flagged for the maneuver the strip is still shown with nothing highlighted; a lone marked lane is shown.
- **Current lane** (`navigation/lanePosition.ts`, tunables `LANE_POSITION` in `lanes.ts`): the raw fix's signed
  sideways offset from the route line, smoothed (3 s), spread over the lanes as a normal distribution (GPS accuracy /
  1.51 combined with 1.5 m map-line error). Lanes sit centred on a one-way line, or right of the middle of a two-way
  line (opposite lane count from the matched OSM way; ramps / motorway / trunk count as one-way). No OSM layout on
  other roads → no estimate: a divided boulevard drawn down its own carriageway would otherwise be shifted a lane. Shown only
  within 250 m of the maneuver, accuracy ≤ 10 m, best lane ≥ 45 %. Drawn as a dashed yellow outline (never the white
  route highlight); the accessibility label says "approximate". Mapbox `entry[in]` is not used for one-way detection:
  it is false at every maneuver (U-turn onto the approach is not a valid entry).
- **Dividers from OSM `change:lanes`** (`navigation/laneMarkings.ts`, client `hazards/sources/laneWays.ts`): one
  Overpass request per ≤ 10 tiles of 0.01° around lane maneuvers only (≤ 30 tiles, ≤ 3 requests per route), ways
  with a `turn:lanes*` or `change:lanes*` key and geometry (turn:lanes, the source of Mapbox's lane data, finds the
  approach way and its one-way / per-direction lane counts almost everywhere); tiles cached on the phone 30 days (empty ones too, LRU 400), 15 s timeout,
  mirrors in turn, backoff 5 min → 6 h, never throws. The approach way is matched by geometry (route points 15–60 m
  before the maneuver, ≤ 15 m away, parallel within 25°; one-way direction must agree), `:forward` / `:backward` by
  travel direction. Dividers are used only when OSM lists exactly as many lanes as the strip; otherwise the plain
  dashed look stays. Kinds: dashed, solid, and solid+dashed double lines for one-way crossing. ODbL credit is already
  on the map. Requests count as `overpass` in the API budget.

## D72 — Rural buildings: type-based height on the existing Streets tiles (2026-12-01)
- **Before**: Standard extrudes OSM footprints with no `height` as low uniform grey slabs, so villages and farms look
  like small grey rectangles while cities (real heights) look great.
- **After**: one `FillExtrusionLayer` (`rural-buildings`, zoom >= 15, slot middle) on the already-loaded `streets`
  (Mapbox Streets v8) source, `building` source-layer. Filter: `extrude == "true"`, not `underground`, `height < 4`
  (treated as unknown). Height from a `match` on `type` (house 7 m, garage/shed 3 m, barn 8 m, church 16 m,
  commercial/industrial 9 m, apartments 12 m, else 6 m); colour grouped by type (farm, work, civic, small), day/night
  palettes following the light preset; vertical gradient, rounded edges, light ambient occlusion, faint emissive at
  night. Base = the slab's own height, so our walls sit on top of Standard's and never z-fight.
  Builder + test: `apps/mobile/src/ui/map/ruralBuildings.ts`. Streets v8 has no `building:levels`, so levels can't be used.
- **Battery / cost**: no new source or tile request (the `streets` source already exists for F10); expressions
  evaluated once per tile on the native side, zero JS per frame. Extra GPU = a few low extrusions per tile at z15+.
  Mapbox mobile billing is per MAU, unchanged.
- **Rejected**: hiding Standard buildings and drawing all ours (loses Standard's city models); new hillshade/landuse
  layers (Standard already shades terrain and greens; duplicates cost overdraw); window lights via patterns (texture
  cost). Not yet checked on device: colour match against Standard's slab and the night look.

## D73 — SOS: hold to send, sealed to each crewmate, repeats until stopped (2026-12-01)
- **What**: Crew screen "Hold for SOS" (hold `SOS.holdMs` = 2 s; releasing early cancels; no typing). Sends kind `sos`
  (protocol 11, cap `sos`) to every current crewmate, box-sealed per recipient inside the crew envelope, with the precise
  position and battery; then repeats every `repeatS` (60 s) until Stop or `maxDurationS` (15 min). Fixes during an SOS
  send the first position at once. Rate limits: `minGapS` 15 s between messages, `maxStartsPerHour` 3. Receivers get a
  high-importance notification ('alerts' channel) and a red root banner over the map (tap routes to the last position);
  it clears on Stop or `receiverGraceS` after the sender's end time. Never calls emergency services.
- **Where**: `packages/shared/src/safety/sos.ts` (SosSession, SosInbox, parseSos, tunables), `packages/p2p/src/sos.ts`
  (recipients, seal/open), `apps/mobile/src/core/sos.ts`, `ui/safety/SosButton.tsx`, `SosBanner.tsx`.
- **Why**: PRODUCT-GAPS #3 (Life360 parity). An explicit SOS ignores sharing policy and check-in opt-in, like a one-time
  share (D47): the user chose to tell everyone. Removed members are not recipients and lack the new epoch key (tested).
- **Rejected**: auto-dialling 911 (false alarms, legal risk); a confirm dialog (needs reading/tapping while driving);
  a broadcast under the crew key only (a member of another crew could not be reached once; per-recipient sealing
  matches check-in); a marker ring in the map layer (map files owned elsewhere; the root banner is the highlight).

## D74 — Police-alert fallback when the Waze adapter is down (2026-12-01)
- **Choice**: `alertCoverage(health)` (packages/hazards/src/fallback.ts) marks Waze down on kill switch, blocked, shape
  change, cap reached, or 2+ consecutive network failures. While down, `HazardService.fetchOfficial` runs the Québec feeds
  at the driving cadence (events every 5 min), and the admin screen shows a "Waze alerts down"
  status line (the driver-facing persistent icon was replaced by D76). Crew reports and Mapbox incidents need no change: they always merge. One good Waze fetch
  clears the state; no manual step.
- **Why**: Waze is the single point of failure for police alerts (PRODUCT-GAPS #5). Silent loss is worse than a visible
  gap, because the driver then trusts an empty map.
- **Rejected**: retrying Waze more often (evasion risk, D62); a full-screen banner (UI copy minimal); a separate health
  flag in the store (derived from `hazardHealth` already there).

## D76 — Waze down / back up is a brief notice, never a persistent state (2026-12-01)
- **Choice**: `wazeNoticeStep` (packages/hazards/src/wazeNotice.ts) tells the driver once at ride or navigation start if
  Waze is down, then once per change (down / back up): a self-dismissing toast under the top stack (4 s, no tap) and an
  'alert' voice line ("Waze down" / "Waze back up", en/fr/ru) through `say`, so it follows the voice mute and ducking of
  other nav prompts. At most one notice per `WAZE_NOTICE.minIntervalMs` (3 min); a flap that returns to the announced
  state says nothing; a notice waits while the next maneuver is < 200 m. The bell-off icon/row in RouteHazards is gone;
  the admin screen keeps its status line.
- **Why**: owner decision: a persistent indicator is clutter the driver can do nothing about; the change is what matters.
- **Rejected**: a sticky banner (D74's version); speaking every transition (flapping spam).

## D77 — Minimal 3 s SOS, SOS recipients, opt-in crash countdown, alarm-grade SOS notification (2026-12-01)
- **Choice**: the SOS control is a 48 dp round icon in the crew header (accessible label + hint); `SOS.holdMs` = 3000,
  the circle fills from the bottom while held. Settings → SOS chooses who gets my SOS: per-crew toggle plus per-person
  toggles (`SosRecipientPrefs`, `sosIncludes`; absent = included, so the default is every crewmate of every crew; a
  person's own choice beats the crew's). `sosRecipients` filters on it; removed members are never recipients.
  Crash crew alert is opt-in (`crashCrewAlert`, default off). Off: unchanged F1 (spike notifies only the owner).
  On: the spike opens a full-screen countdown (`CRASH_ALERT.countdownS` 30 s) with a big "I'm OK"; at zero the D73
  `startSos` path sends to the same recipient list. `CrashAlert` (packages/shared/src/safety/crashAlert.ts) never
  double-triggers (running countdown, 5 min cooldown, SOS already on; passenger flag supported). Never calls anyone.
  Receivers get a new `sosAlarm` channel: MAX importance, ALARM audio usage, long vibration, PUBLIC on lock screen,
  `bypassDnd`, sticky MAX-priority notification.
- **Native / rebuild**: `ACCESS_NOTIFICATION_POLICY` added to app.config (needs a new build). DND bypass only takes
  effect after the user grants "Do Not Disturb access"; the app opens that system screen only when the user turns the
  crash alert on. A true full-screen intent (USE_FULL_SCREEN_INTENT + a native notification builder) is not possible
  with expo-notifications and is NOT done; heads-up + alarm channel is the substitute. **Superseded by D80**: the
  full-screen alert is now native, and the DND request moved to the receiver side.
- **Why**: owner decisions: tiny footprint, longer hold, crash escalation only by consent, and SOS must wake a crewmate.
- **Rejected**: auto-calling emergency services (spec F1); default-on crash escalation (false positives page the crew).

## D80 — Full-screen crewmate SOS, per-sender SOS mute, receiver-side DND request (2026-12-01)
- **Choice**: a crewmate's SOS posts a native notification (Kotlin `SosAlert`) on the D77 `sosAlarm` channel: MAX
  priority, CATEGORY_ALARM, insistent (rings until acted on), with a full-screen intent to `SosAlertActivity`
  (showWhenLocked + turnScreenOn, own task, not in recents): sender, distance from my last fix, Route, Dismiss, and a
  small "Mute SOS from <name>". Android 14+: the full-screen intent is used only when `canUseFullScreenIntent()`;
  otherwise the same notification is a heads-up. Labels and scheme-correct deep links (`/route`, `/friend/<id>?sosMute=1`)
  are built in JS (en/fr/ru). Platform interface `SosAlertService` (contracts.ts), Android in `platform/src/sosAlert`,
  iOS contract notes Critical Alerts need Apple's entitlement (Time Sensitive until then). An older binary lacks the
  native calls: `available()` is false and the expo `notify('sos')` alarm stays.
  Per-sender mute (`packages/shared/src/safety/sosMute.ts`): 1 h / 24 h / until I turn it back on (`until: null`,
  JSON-safe), from the SOS banner, the full-screen alert and the crewmate's profile; a muted SOS still lands in the
  inbox, banner and a quiet notice (`sosDelivery` → 'silent'). `SosSpamWatch` suggests the mute once per hour when a
  sender starts ≥ 3 SOS in an hour (starts, not the 60 s repeats); the banner's mute button then shows the full label.
  DND access is asked on the receiver side: a Settings → SOS row ("Let crew SOS ring through silent mode", plus the
  Android 14 full-screen grant row) and a one-time prompt on the first received SOS, shown only when the app is in
  front (`sosDndAsked`); the crash-alert toggle no longer opens it.
- **Native / rebuild**: new Kotlin files, module functions, `USE_FULL_SCREEN_INTENT` and the activity in the platform
  manifest: needs a new dev client / release build.
- **Why**: owner decisions: an SOS must wake a crewmate like a call; one noisy crewmate must not train the crew to
  ignore SOS; the person who needs DND bypass is the receiver, not the one enabling crash escalation.
- **Rejected**: mute by dropping the message (a muted SOS that matters would be lost); a 4-button dialog (Android
  alerts take 3 buttons, so cancel is a tap outside); opening the DND screen from a background receive (background
  activity-start limits, and it would interrupt the alarm).

## D79 — Offline map regions: Mapbox tile regions, Wi-Fi + charger only, hard caps for the free tier (2026-12-01)
- **Choice**: Settings → Offline maps frames the viewport (`onMapIdle` bounds) and saves it as a region; the route
  preview has "Save map along route", which tiles a 3 km corridor into ≤ 12 boxes aligned to the z11 pack grid
  (`corridorBoxes`, packages/shared/src/offline). Each box is one `offlineManager.createPack` (rnmapbox 10.3.19 over the
  Mapbox v11 TileStore; style Standard + `mapbox://mapbox.mapbox-streets-v8` for the D72 source; zooms 6–14, z15+ overzooms;
  DEM left online-only). The list shows size, date or `%`, and has rename, "Download now" and delete. Region
  definitions live in kv; pack names are `id.gen.box`, so rename is free and a refresh writes gen+1 and drops the old
  gen when it completes (TileStore shares packs, so unchanged ones are not fetched again — unverified).
- **API facts (node_modules, not docs)**: the Android module has no `invalidatePack` and no `setMaximumAmbientCacheSize`
  although the JS calls them; `resumePackDownload` loses bounds after a restart; `networkRestriction(NONE)` is hard
  coded and `createPack` starts downloading at once; `deletePack` does not cancel a running load, so we `pause()` first,
  and `pause()` needs the native cancel handle that `getPackStatus` (`pack.status()`) silently replaces, so we never
  call `status()`; completion can fire before the JS listener attaches, so during a download a 15 s timer reads the
  native region list (`getPacks`, which keeps the handle) only after 30 s without a progress event. Hence the JS
  policy layer and the generation scheme above. `setTileCountLimit` (legacy manager) is not called.
- **Policy**: downloads and the 30-day refresh run only on Wi-Fi **and** the charger (default). "Download now" skips
  the charger rule, never the Wi-Fi rule. A running download is cancelled when the conditions drop (checked on charger
  and online changes, on app foreground, and every 20 s from progress events). No timer of its own.
- **Limits and cost**: Mapbox bills the mobile SDK by MAU only (docs.mapbox.com/android/maps/guides/pricing: "billed
  based on monthly active users"); mapbox.com/pricing, Maps SDKs for Mobile: "Up to 25,000 | Free", then $4.00 per
  1,000 MAU (read 2026-12-01). No per-pack charge is listed anywhere we read (absence, not a quote). ~20 users ≪ 25,000
  → $0; offline use adds no MAU. Hard limit: "The cumulative number of unique tile packs ... cannot be greater than 750"
  (…/offline/concepts). Our caps: ≤ 600 packs counted as unique cells × 3 tilesets, ≤ 8 regions, storage cap
  500 MB / 1 GB (default) / 2 GB on measured + estimated sizes. Offline concepts page: data "may not be preloaded, bundled or otherwise redistributed";
  we only download on the phone. The general ToS (mapbox.com/legal/tos, 2024-03-31) has no offline clause; the Product
  Terms were not read. Size estimate = pack cells × per-zoom bytes (uncalibrated guesses), then scaled by the
  median measured/estimated ratio of finished regions. Example: Montréal → Québec City corridor ≈ 39 cells, ≈ 180 MB.
- **Routing offline**: Directions has no on-device router (the Navigation SDK's offline routing is not used, D2). While
  offline, a reroute is not requested and "rerouting" is not spoken: guidance stays on the last route, the map's
  offline chip shows why, and only the short throttle (no growing backoff) applies so the reroute comes within seconds
  of the network returning. Route re-evaluation is skipped offline. A new route search offline says so.
- **Rejected**: TileStore `disk-quota` (may evict region tiles); a `packages/platform` offline interface (Mapbox is
  already used directly by app UI code and is cross-platform; no native code added); z15–16 (5× packs per area);
  the legacy offline manager. **Revisit**: measured pack sizes far off the estimate; Mapbox pricing change; > 20k MAU.
- **Rebuild**: none. `RNMBXOfflineModule` ships in the current @rnmapbox/maps native build; JS-only change.

## D81 — Crew road knowledge: decayed per-cell counters in the crew doc (2026-12-02)
`packages/shared/src/insight/roadKnowledge.ts` (tests `shared/test/roadKnowledge.test.ts`); builds on D63 cells, pure logic only, not wired yet.
- Events from crewmates' trips: hard-brake spots, long signal waits (45–180 s), slow parking (240 s or more from 300 m of the destination to the final stop). Warn during navigation within 150 m, once per trip, only when the decayed count is 2 or more (two events, or two crewmates); a brake spot under a D70 slippery-road signal reads "icy, braked hard here".
- Storage: 50 m cell, one entry per (cell, kind, driver tag) as `key -> [count x100, day]`, ~40 B each. Each driver writes only its own keys, so the Yjs map merges without conflict (newer day wins). Counts decay with a 14-day half-life, entries under 0.2 are dropped on load/write, LRU cap 2000 entries per crew = ~80 KB (budget 200 KB, tested). Pruned keys are deleted from the Y.Map; re-encode the doc occasionally (snapshot) so tombstones/history do not grow.
- Rejected: raw event lists (unbounded), per-event Yjs arrays. Wired: `CircleDoc.road` map (pruned keys deleted on write; CircleSync snapshots compact history), trip-end recording in tracking, spoken warning in the navigator (hazard alerts setting), i18n `rk.*`.

## D84 — "Let <name> know when I'm close" (2026-12-02)
- Navigation start offers (system alert, one tap) to tell a crewmate when my route ETA hits 10 and 5 min remaining, when the destination is within 300 m of their position or last known position. Tunables in `NEAR_ALERT` (`shared/companions/near.ts`).
- Time-based: `NearWatch` fires a threshold once per trip after the remaining time stayed under it 20 s; a rise of 60 s above it forgets the dip. Thresholds already passed when armed never fire; if two are crossed at once only the smaller is sent.
- Wire: the existing `eta-share` message gets an optional `near` (minutes) with its own sid. Older apps ignore the field and show one plain "shared their ETA" notice; no capability bump. Ghost mode and crew policy gate it like any ETA share (`availability`).
- **Rejected**: new message kind (needs capability + old-app handling); distance thresholds. **Rebuild**: none, JS-only.

## D82 — Learned routines and predicted destination, on-device (2026-12-02)
- `learnRoutines` clusters the last 120 own driver trips by destination (250 m), weekday/weekend and departure window (60 min); 3+ trips make a routine. `predictDestination` matches the current time and origin (400 m); `shouldLeaveNow` fires when the router ETA is 25% and 5 min above the usual drive. Tunables: `INSIGHT.routines` (`shared/insight/thresholds.ts`).
- Evaluated once per home-screen open (no background work, no timers): from the last known position, one routing ETA at most, one "leave now" notification per routine per day. Data is the trips table only; nothing is sent anywhere. Setting `routines`, default on.
- **Rejected**: background polling or a scheduled ETA job (battery; Android would need a task); sharing routines with the crew (privacy). **Rebuild**: none, JS-only.

## D87 — Explore map mode: pencil-sketch unexplored areas (2026-12-02)
- Cells: a fixed 1/728 deg grid (~153 m N-S), key `y*2^19+x`, kept as a sorted set and stored in kv as base64 delta varints (`explore.cells.v1`). Roughly 1-2 bytes per cell; 20k cells (a heavy year of driving) is under 60 KB (test caps 100 KB). Geohash-7 rejected: same size, but string keys need decoding for every row scan.
- Tracked from `onFixes` always (fixes with accuracy > 60 m ignored; gaps under 2 km and 90 s are interpolated); flushed at most once a minute. The mode toggle (`exploreMap`, Settings) only controls drawing.
- Drawing: while on and zoom >= 11, one polygon "padded viewport minus explored rectangles" (row runs merged vertically, 400 holes max, nearest the centre kept) is built after a 350 ms debounce, and only when the view leaves the built area or new cells appeared (>= 4 s apart). It is the paper-coloured fill, and the same polygon is a `within` filter on pencil-style line layers (roads, buildings, water; two offset strokes each) from the Streets v8 tiles, so no pencil shows over explored areas. No work while off.
- **Rejected**: a clip layer (not in rnmapbox 10.3); per-cell fill tiles (thousands of features). City percentage skipped (needs city polygons). **Rebuild**: none, JS-only.

## D83 — Road warnings ahead: bumps, tolls, level crossings, sharp curves, limit drops (2026-12-02)
- **Choice**: OSM nodes (`traffic_calming`, `barrier=toll_booth`, `highway=toll_gantry`, `railway=level_crossing|crossing`) come from ONE Overpass query per route (`around:20` a polyline sampled every 300 m, at most 250 points ≈ 75 km), cached per route fingerprint for 30 days (empty answers too), mirrors rotated, backoff after a failed round (`hazards/sources/roadFeatures.ts`; counted as `overpass`, uncapped). Sharp curves reuse `advisory.ts` (≥ 80° bends); "limit drops" come from the route's own Mapbox `maxspeed` annotation (a drop ≥ 10 km/h that holds ≥ 150 m), no extra request.
- Announced once per feature (voice via `hz.ahead` + a 6 s banner) when it comes within speed × lead seconds (8–15 s by kind, clamped 60–500 m); features passed or < 20 m away are never announced late; ≥ 5 s between announcements. Tunables in `ROAD_WARN` / `ROAD_FEATURES` with tests. Settings: one switch per type (default on) under Hazard sources; all follow "Hazard sources" and the voice mode.
- **Rejected**: a second `maxspeed` OSM query (the route annotation already has it); per-tile fetching (a corridor is one request and one cache entry).

## D85 — Transient alert bubble over other apps while driving (2026-12-02)
- **Choice**: a second, separate overlay window (`AlertBubble.kt`, TYPE_APPLICATION_OVERLAY, same SYSTEM_ALERT_WINDOW grant as the D25 nav overlay) for one short alert at a time: crewmate SOS, hazard ahead, approaching crewmate (the "friends near" moment when I am one of the two), messages and emotes. Opt-in (`settings.alertBubble`, default off); turning it on opens the "Display over other apps" screen, and coming back without the grant turns the switch off again.
- **When**: only with CrewMap in the background, the user driving, the screen on and unlocked (overlays never draw over the keyguard) and the permission held. Foregrounding the app, the trip ending or the setting going off clears the queue and removes the bubble. "Another app in front" is not detected (it would need Usage Access); background + screen on is the proxy, so the launcher can show it too.
- **Content**: JS decides. Callers enqueue where they already notify, after friend mutes, ride mutes, quiet modes and `hideChatPreviews` ("New message"); emotes also follow `drivingEmotePopups`. SOS is "always": no per-kind setting filters it (only the D80 muted-sender silent path), it preempts any other bubble and is never dropped from the queue; a crewmate's SOS stop withdraws it.
- **Queue** (`shared/src/alertBubble.ts`, tunables `ALERT_BUBBLE`, Vitest): priority SOS > hazard > approach > message = emote, then oldest; same key coalesces (in place on screen, in place in the queue; emotes/messages count up "×N"); at most 4 waiting, lowest priority oldest dropped first; stale items (hazard 30 s, emote/approach 60 s, message 2 min) are dropped, not shown late.
- **Event-driven**: the native side owns the auto-hide (2–15 s) and emits `onAlertBubble` {key, reason: timeout | tap | failed}; that event shows the next item. A tap clears the queue (the app is coming up). The only JS timer is a safety net (duration + 15 s, a drag pauses the native timer) in case the event never comes.
- **Placement**: pinned to the left/right edge and to the top or bottom 30 % band, at most 60 % of the width, so it never covers the screen centre; a drag moves it and release snaps back (side and height remembered). The nav overlay keeps its own window; the bubble defaults to the right edge, top band.
- **Android 12+ / limits**: opaque, content-sized, not touch-modal window, so untrusted-touch blocking never touches the app underneath; tap opens CrewMap (the alert's deep link) while the bubble is still visible, which keeps the SYSTEM_ALERT_WINDOW background-start exemption on 14/15. Permission revoked: checked on every show, add/update wrapped, failure ends the alert with `failed` and the JS queue clears. Process death takes the window with it; the module's OnDestroy removes it on a JS reload.
- **Rejected**: drawing alerts inside the D25 nav overlay card (that one is shown only after a CrewMap handoff and is user-expanded, not transient); Android Bubbles API (conversation notifications only, no free placement); a polling loop for foreground-app detection (battery, Usage Access).
- **Rebuild**: new dev client needed (Kotlin `AlertBubble.kt`, module functions `bubbleShow/bubbleHide`, event `onAlertBubble`). On an older binary `available()` is false and the Settings switch is hidden. No manifest change (`withExternalNav.js` already declares SYSTEM_ALERT_WINDOW).

## D86 — Fair meeting point: "Meet up" / "Meet halfway" (2026-12-02)
`packages/shared/src/meetup/` (pure: `fair.ts`, `session.ts`, tunables `MEETUP` in `thresholds.ts`; Vitest `shared/test/meetup.test.ts`), wire `packages/p2p/src/meetup.ts` (`p2p/test/meetup.test.ts`), app `core/meetup.ts`, `app/meetup.tsx`, `ui/drive/MeetupCards.tsx`.
- **Flow**: opt-in, never from standing presence. The organizer sends a sealed `meetup` invite to each crewmate (crew screen) or to one (friend screen). For 2 min a live list shows who joined, declined or was not reached; older builds show "needs app update". The organizer can go ahead with whoever has joined. A join carries a fresh fix (`location.current()`, falling back to the last fix when it is under 2 min old). The pick goes only to the people who joined, each with their own ETA, and they get a card with Navigate.
- **Privacy**: the join is coarsened to the joiner's effective policy toward the organizer (per-friend override included) on the same grid presence uses: exact, approx 2 km, city 20 km, marked `prec` and shown as "approximate" with "~" ETAs. **Hidden policy or ghost mode means the person cannot join**: no position is sent and the card offers Decline only. This differs on purpose from D47 one-time shares; the owner asked that sharing permissions be respected. Received positions stay in memory only and are wiped on pick, cancel or leaving the screen. Invitations, which carry no positions, are persisted so a place card survives a restart. Invites from someone whose asks I muted are dropped. Organizer side: crewmates my location is hidden from (policy or ghost) are not invited and "Meet halfway" is disabled for them, since the spot plus their own ETA would reveal roughly where I am. An invite notification opens the friend screen, which shows the same Join / Navigate card.
- **Algorithm (minimax with tolerance)**: the candidates are:
  - the smallest-enclosing-circle centre (the straight-line minimax point), the centroid and the geometric median;
  - two rings around the centre (6 and 8 points at 15 % and 35 % of the radius, clamped to 0.4–15 km);
  - named places inside the convex hull plus a buffer and the fairness lens: one Search Box `/category/food_and_drink` request (the docs show one category per request; 'parking_lot' is not a documented id) and cached fuel stations (free).

  One Matrix `driving` call (25-coordinate profile; driving-traffic allows only 10) uses `sources=people` and `destinations=candidates`, so the call bills people × candidates elements: ≤ 120 normally, ≤ 40 at the lean budget, and never past the hard cap that remains. Ranking: take the lowest slowest-ETA; within `tieTolS` = 60 s of it, the lowest total wins, and named places get a 120 s bonus. Picks must be ≥ 500 m apart. Null cells drop a candidate (water, no route). A row that is entirely null (an origin that did not snap) falls back to estimates for that person only. Candidates snapped > 400 m from a road are dropped. Geometric spots use the snapped point and the road name. Offline, out of budget or on a failed call, straight-line estimates are used (`DRIVE_EST`), flagged "Estimated times".
- **Wire**: new kind `meetup` (presence function, durable, ttl 3600 s so a joiner offline for a while still gets the pick; stale invites are dropped by the receiver; acked), a companion kind allowed in every crew. Capability bit `meetup` = 65536, protocol 12. Older builds ignore the kind. Unknown ops and versions parse to null.
- **Rejected**:
  - using existing presence without asking: stale, and it ignores the purpose;
  - the full-square Matrix call: it would bill 625 elements, more than the daily hard cap;
  - `ceil(max/60)` bucketing: discontinuous at minute edges;
  - one Search Box request per category: 3 times the search budget.
- **Rebuild**: none, JS-only.

## D94 — Tunnel / GPS-loss positioning during navigation (2026-12-02)
- **Choice**: one position source for navigation, `GpsLossEstimator` (`shared/src/navigation/gpsLoss.ts`, interface `NavPositionSource`, tunables `GPS_LOSS`). When usable fixes (≤ 50 m) stop while on the route and moving, the position is dead-reckoned ALONG the route geometry, so curves, forks and exits inside a tunnel follow the route. Speed: last GPS speed (2 s low-pass), eased toward Mapbox live speed when it shows a jam ahead, eased to ≤ limit × 1.1.
- **Sensors**: none added. The driving pipeline already samples linear-acceleration magnitude at 20 Hz while navigating; `Tracking.imuTap` forwards it. The magnitude has no sign, so it is used only as a stopped / moving detector (0.5 s bin means, 3 s quiet = stopped, 1 s loud = moving), with still / moving levels learned while GPS is good. Distance estimated after the real stop is paid back after the restart; the restart ramps to ≤ 8 m/s (stop-and-go). No gyro, magnetometer or barometer.
- **Tunnels**: `NavRoute.tunnelsAlongM` from Mapbox intersection class `tunnel` (OSM tunnel=yes) per intersection span; routes without it fall back to steps whose `structures` include `tunnel`. Within 250 m of a tunnel the estimate starts after 2 s (else 4 s) and its caps reach the far portal + 300 m (≤ 15 km).
- **Limits**: open road 120 s or 3 km, then frozen (confidence ≤ 0.15); never within 60 m of the destination. Confidence `exp(−m/2500)` × 0.6 off known tunnels. Coarse fixes are ignored while estimating; one fix ≤ 30 m or two ≤ 50 m end it.
- **Guards** (`RouteProgress`, `Fix.estimated`): estimated fixes never arrive, finish, go off-route or guess a lane; the first GPS fix after an estimate is searched around both the pre-loss anchor and the estimate, so an over- or undershoot is not read as off route; behind an overshoot the voice lines not yet really due are re-armed. Voice, hazard announcements and road warnings continue on estimates; trip log, road knowledge, the hazard "still there?" prompt and re-evaluation do not. Estimates never reach `store.fix` (presence, trips, explore stay real-only).
- **Display**: the puck follows the estimate (`ProgressState.estimate`), fades with confidence (`self-estimated`), and the first GPS fix glides in over 1.2 s whatever the distance (`MotionSmoother.push(…, recoverMs)`).
- **Supersedes** D91's own 60 s dead reckoning: `OfflineNav` takes a `NavPositionSource` (one estimator kept across reroutes via `setRoute`). Navigator tick 2 s → 1 s, only after 1.5 s without a fix.
- **Rejected**: Android fused location's own dead reckoning (not exposed, phone-dependent); free-space inertial dead reckoning (drifts in seconds with phone IMUs, needs mount calibration); keeping the gyro/compass on for heading (route geometry is the heading); a separate Overpass query for tunnels (network, battery, fails offline).
- **Rebuild**: none, JS-only.

## D91 — Offline-safe turn-by-turn from the stored route (2026-12-02)
- The full `NavRoute` (geometry, maneuvers, voice, banners, lanes) is serialized at route start (`serializeStoredRoute`, versioned, 12 h max age) and navigation runs from it: progress, voice and off-route detection need no network; only a reroute does.
- Offline and off route: `shouldReroute` is suppressed and `notice: 'offRouteStored'` fires once per episode; online again, the normal reroute runs.
- GPS lost for more than 4 s: dead-reckoned along the route from the last speed, capped at 60 s, then `quality: 'lost'` (frozen, silent). The controller only consumes a `Fix` source, so tunnel positioning plugs in by supplying fixes.
- Rejected: a native offline router (PRODUCT-GAPS #30, separate, L); dead reckoning in free space (needs sensor fusion, owned by the tunnel work).
- **Rebuild**: none, JS-only.

## D89 — Shared editable places and place lists (2026-12-02)
`packages/shared/src/places/collab.ts` (pure, Vitest `shared/test/places-collab.test.ts`), stored in `CircleDoc.collab`.
- **Storage**: one flat key per field (`p/<id>/<field>`) holding `{v, by, at}`, so concurrent edits of different fields both survive and the same field is last-writer (Yjs map). "Last edited by" is the newest stamp. Lists are sets of `l/<listId>/<placeId>` keys: adds and removes never conflict.
- **Permissions**: owner and audience members edit name, pin, radius, notes, icon; only the owner changes the audience, unshares (removes the place and its list entries) or deletes. Audience `members: null` = whole crew, else a device-id list. Individual shares ride the crew doc filtered by audience; a per-pair doc was rejected as a second sync path (the doc is already E2E to crew members; the filter is client-side).
- **Alerts**: sharing never subscribes anyone; arrival/leave go only to members with their own `ArrivalSubscription`.
- **App wiring**: `CircleDoc.sharedPlaces(me)` overlays visible collab records on the old read-only `places` map (migration: the old map stays for peers on older versions and the owner mirrors edits into both); the owner device pulls others' edits into its local place (`pullCollabEdits`); `Place.notes` added. UI: owner Share chips in the place editor, `places/shared-edit`, `places/lists`, last editor on the place sheet.
- **Limit**: the audience list is readable by crew members' devices (client-side filter, same trust as the crew doc).

## D90 — Regroup gate (2026-12-02)
- **Choice**: any crewmate starts "Regroup here" at a spot (current position or a picked place); a sealed `regroup` message (companion kind, presence function, durable, ack, ttl 2 h) goes to each crewmate whose presence advertises the new `regroup` capability (bit 131072). Members answer `here` / `onway` (optional ETA) / starter `close` to everyone, so each phone shows live who is here, on the way (ETA if shared, hidden after 10 min) and silent.
- **Logic** (`shared/src/regroup/`, tunables `REGROUP`, Vitest `shared/test/regroup.test.ts`, `p2p/test/regroup.test.ts`): starter counts as here; "here" is final; ends when all are here, the starter closes, or after 2 h (ended cards forgotten after 10 min). Auto-here within 75 m with accuracy <= 50 m. Stale (>= 2 h) and future-dated starts are dropped. Only the starter can close.
- **Privacy**: the start carries only the spot the starter chose, never a live position; answers carry no coordinates.
- **Backward compatible**: unknown kind is ignored by older builds, which are simply not targeted. Protocol version not bumped (cap bit only).
- **App** (`core/regroup.ts`, `ui/drive/RegroupCards.tsx`): home card (testIDs regroup-card/-here/-onway/-navigate/-close), crew screen row `crew-regroup` (spot = my position), convoy screen button `cv-regroup` (spot = destination). Auto-here is a store subscription on existing fixes (no new location requests or wake-ups). Notifications on a received start and on all-here. en/fr/ru `rg.*`.

## D88 — Ride summary card in chat, per crew and per crewmate (2026-12-02)
- After a saved drive of at least 2 km (not a passenger ride) a card (km, minutes, avg and max speed, score, hard brakes, route thumbnail) is posted to chat. Off by default: `SharingPolicy.rideCard` per crew, `UserOverride.rideCard` per friend (D56 pattern, `true` also works when the crew is off, `false` never).
- Privacy: each field passes the D56 stats gate (`rideCardVis`: distance, topSpeed, score, events; route needs the Trips switch and exact location). The route is trimmed 300 m at both ends and thinned to 36 points, so start and end are never shown; the thumbnail is drawn client-side (SVG polyline), nothing is uploaded.
- Routing (`planRideCards`): when every other crew member qualifies, one crew-thread card with the intersection of their field visibility; otherwise a 1:1 card per qualifying member with their own fields.
- Wire: no new kind. The card is a normal chat text with the prefix `crewmap-ride:` + JSON (about 250 chars, under the 1000 cap). Older builds show the raw text; notices and speech show "Ride summary" instead of the JSON. Rejected: a new chat attachment type (another agent owns that code), image upload (cost, privacy).

## D93 — Route and location chat cards, follow a drive (2026-12-02)
- **Chat cards**: optional `att` on `ChatMessage` (`{k:'route', dest, lat, lng, poly, eta, sid?}` or `{k:'loc', name, lat, lng}`), wire `v` stays 1. `text` always holds a readable fallback ("My route to X, ETA 14:32"): older builds rebuild the message field by field, drop `att` and show the text. New capability bit `routeCards` (262144); protocol version not bumped.
- **Encoding** (`shared/navigation/followDrive.ts`, tunables `FOLLOW`): line thinned to 120 points, polyline precision 5, hard cap 2400 chars (halves the point count until it fits).
- **Follow**: no new kind and no new wake-ups. Sending a route card (chat button, friend screen "Send my route") also starts the existing live ETA share (D31 `eta-share`) with each allowed recipient. Each `eta-share` update carries `rr` (route revision); the encoded line `poly` rides along only on the first update and after a reroute (route id change), which also forces that tick. Followers draw the line, see the sender's normal marker (their presence policy), progress = 1 - remainingM / line length (works on coarse presence), ETA, and a status: arrived / ended > stopped N min (speed < 1.5 m/s for 2 min, fresh position) > rerouted (90 s) > off route (> 150 m) > on route.
- **Permissions**: 1:1 uses `companionAllowed('eta-share')` + ghost; crew cards are refused when the crew hides location (crew chat is readable by the whole crew); live ETA starts only for members whose availability is ok.
- Rejected: a new 'follow' stream kind (extra sends and wake-ups); progress by projecting the position (fails on coarse presence).
- **Rebuild**: none, JS-only (SQLite migration adds `chat.att`).
- **Follow-up (2026-12-02)**: a crew card goes to the crew thread only when every member may see my location (per-friend overrides included, `planCardTargets`); otherwise it is sealed 1:1 to each allowed member and hidden members get nothing. A route id change pushes the new line to followers at once (one eta-share each), debounced to one push per 10 s (`REROUTE_PUSH_MS`).

## D92 — Crew music queue (2026-12-02)
`packages/shared/src/music/` (pure: `queue.ts` fair order, `session.ts` host/guest, `ops.ts` wire validation, `links.ts` share-link parsing, `detect.ts` track-end detection, tunables `MUSIC` in `thresholds.ts`; Vitest `shared/test/music.test.ts`), wire `packages/p2p/src/music.ts` (`p2p/test/music.test.ts`), platform `MediaService.playSearch` + `NowPlaying.durationMs` (Kotlin `MediaBridge.playSearch`), app `core/musicQueue.ts`, `app/music.tsx`, crew screen row.
- **Roles**: one phone (the car's) hosts a queue for one crew and plays it through its own music app; any crewmate with CrewMap joins and queues songs. Guests never need the player's music app: a song is free text (title + artist) or a pasted share link.
- **Fair order**: round-robin across people. Each person has a FIFO; people sit in a stable rotation (first-queued order); a round ends when everyone with a song waiting has had one. A latecomer is appended and plays in the current round (no "catch-up" burst); someone already served this round who empties and re-queues waits for the next round (remove + re-add cannot jump the line). A host skip counts as that person's turn. The host is a participant. `upcoming()` (what guests see) is by construction the sequence of `next()` calls.
- **Rejected order rules**: fewest-plays-overall (a latecomer gets a burst of songs in a row); pure FIFO (one person with many songs starves the rest).
- **Wire**: new companion kind `music`, box-sealed per recipient (presence function, durable, ttl 3600 s, acked). Host → crewmate `open` (no songs or names; only to crewmates whose presence does not rule out `musicQueue`); `state` snapshots (fair order, `seq`; stale ones dropped) only to joined guests, coalesced 700 ms, heartbeat every 10 min; `end`. Guest → host `join` / `leave` / `add` / `remove`. The host checks the envelope sender, never a payload field: only invited crewmates join, only joined guests add, a guest removes only their own (host removes any), caps 10 pending per person, 60 total, 6 adds/min, 12 guests, 100-char text. Capability bit `musicQueue` = 524288, protocol 13. Older builds ignore the kind.
- **Links (offline only)**: Spotify, YouTube Music and Deezer track links carry only an id, so the title comes from the share text around the link ("Title by Artist", "Artist - Title", quoted titles, en/fr lead-ins); Apple Music `/song/<slug>/` and SoundCloud `<artist>/<track>` slugs are readable. When nothing gives a title the form asks for it and keeps the link (shown, never searched). Rejected: online oEmbed / iTunes lookups (a network call per paste for little gain; can be added later).
- **Playing**: `platform.media.playSearch` uses the running session's `transportControls.playFromSearch` when it advertises `ACTION_PLAY_FROM_SEARCH` (no activity start, so it works with CrewMap in the background), else `MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH` with `EXTRA_MEDIA_FOCUS` audio + `EXTRA_MEDIA_TITLE` / `EXTRA_MEDIA_ARTIST` to the preferred player (MusicDrawer pick) or any app that answers it (`<queries>` entry added). No account, no paid API. Expected to work (unverified): apps that implement play-from-search for Android Auto / Assistant: Spotify, YouTube Music, Deezer, Apple Music, Amazon Music, Tidal; local-file players vary.
- **Track end**: read from the music app's media session through the existing Notification Access grant (same listener as D25 nav status; the screen explains it in one sentence and links to the system screen). After firing, the first new playing track (1.5 s grace; the same track is accepted after 8 s for a repeat request) is "ours", whatever the app matched; the end is a change to another track, or playback stopping within 2.5 s of the duration. Pause/resume and late metadata updates are not ends. Without access, or when nothing is identified in 30 s, the host taps Next. The music app's own now-playing info never leaves the host phone (privacy rule); only the queued text is shared.
- **State**: in memory on the host (no persistence; an app restart ends the queue). Guests keep the last snapshot; a silent host expires after 45 min (an unjoined `open` after 3 h).
- **iOS**: guest only; `playSearch` → 'none' (media/ios/CONTRACT.md).
- **Rebuild**: needs a new dev client (Kotlin `mediaPlaySearch`, session duration, `<queries>` for MEDIA_PLAY_FROM_SEARCH). On an older client the queue falls back to the existing plain-query `mediaPlayItem(search)` path (no title/artist extras, no duration).

## D97 — ETA-slip note to the crewmate armed for "close" (2026-12-02)
- Builds on D84: when "Let <name> know" is armed, a sealed note "<name> is running ~12 min late, now arriving 18:42" goes out when my route ETA is at least 10 min later than the ETA they were last told, held 60 s (jitter), told ETA rebased after each note (one note per 10-min step), at most 3 per trip (`ETA_SLIP`, `SlipWatch`).
- Reuses the `eta-share` message with an optional `late` field (minutes; `eta` = new ETA). Older builds ignore it and read a plain ETA message.
- The popup is a system Alert, which has no checkbox: three buttons, "Let them know (and if late)" (default, slip on), "Only when close", "Not now".

## D96 — Convoy fall-behind alert (2026-12-02)
- `FallBehindWatch` (shared/companions/convoy.ts, tunables `CONVOY.fall*`): lagging = time gap to the car ahead over 90 s and growing (+5 s over 20 s), OR off the convoy route 45 s, OR stopped 60 s while another member moves. One alert per member per 5 min, one "caught up" once back under 60 % of the limit.
- Same ~2 s convoy update as before (no new wake-ups). Leader and the car ahead get the banner + voice "<name> fell behind (2 min)"; the laggard hears "Convoy is 2 min ahead". Distance-based regroup alert (D65) is suppressed for 5 min after a fall-behind alert on the same member. Muted per crew like other convoy alerts.

## D95 — Weather along the route (Open-Meteo) (2026-12-02)
- D70 road weather is ECCC + MTMD (alerts, no forecast), so this is a new free source: Open-Meteo `v1/forecast`, no key, ONE batched request with up to 10 comma-separated lat/lon points (every ~30 km from the driver to the destination, ends included), hourly `weather_code` + `temperature_2m`, unix times in GMT; the hour nearest each point's ETA (proportional to distance along the route duration) is used.
- Refreshed at most every 30 min per route while navigating and online (counted as `weather` in the API budget, never capped; cache hits counted as saved). Navigating phone only; nothing is fetched otherwise. Setting "Weather on route" (`weatherRoute`, default on) gates fetch, widget and voice.
- Corner card top-right under the nav banner (`weather-corner`): weather here + worst condition ahead ("Snow in 42 km"), tap for a compact strip of the sampled points. One voice line per kind and trip for severe conditions (heavy snow, freezing rain, storm). WMO codes mapped in `shared/weather/routeWeather.ts`.

## D98 — Ride card route at the recipient's location precision (2026-12-02)
- Replaces D88's fixed 300 m start/end trim. The route follows the recipient's effective location level (crew policy ?? per-friend override): exact = the full route; approx / city = every point snapped to the same 2 km / 20 km grid as live presence (`coarsen`), repeated cells collapsed, so endpoints and detail are no finer than that friend's live dot (`routeAtPrecision`, `RideCardVis.cellM`); hidden = no card at all; ghost mode = no cards.
- One crew-thread card only when every other member qualifies at the same location level; otherwise a 1:1 card sealed to each member at their own precision. `minVis` takes the coarsest grid as a floor.
- Trip-only sharing (D99) does not suppress the card: the card is about the finished trip.

## D99 — Location only during a trip or convoy (2026-12-02)
- `tripOnly` on `SharingPolicy` (crew) and `UserOverride` (per friend), a switch in the same Location section as exact / approx / city / hidden (testID `share-tripOnly`, `share-user-tripOnly`). The level is kept: during a trip the friend sees that precision; turning it on from hidden sets exact.
- Off a trip (`useApp.driving` false and no drive-along session with convoy on, `core/tripGate.ts`) `applyTripOnly` makes the location hidden before planning presence (`planPresence(..., onTrip)`), so nothing is sealed. A trip or convoy starting or ending publishes at once.
- The hidden marker is the existing ghost presence plus `off: 'trip'`: friends show "Not on a trip" and drop the last position; older builds show "Paused" and drop it too. The reason is only sent when nobody is hidden for another reason (`PresencePlan.offTrip`), so a friend hidden by policy cannot learn when I start driving.
- Not gated: a meetup join (an explicit action) and drive-along (only while driving anyway).

## D102 — Bridge and tunnel crossing briefing (2026-12-02)
- A static table `QC_CROSSINGS` (Champlain, Victoria, Jacques-Cartier, La Fontaine tunnel, Honoré-Mercier, Pie-IX, Papineau-Leblanc, Pierre-Laporte, Québec bridge; span bbox, 3.5-6 km approach radius, aliases) in `packages/shared/src/navigation/crossings.ts`.
- `crossingBriefing(alongM, route, events, announced)` speaks once per trip per crossing, within 4 km of the approach, only when the Québec feed (MTMD/511, already fetched) has incidents on the span; names the nearest clear parallel crossing. Zero new requests, no backend, transient voice only (no banner, no setting; follows the hazard-alerts toggle).
- Spans are rough boxes of public landmarks, not surveyed; a miss costs one missing or one extra spoken line.
## D104 — Best same-side stop along the route (2026-12-02)
- `pickBestRouteStop` (`packages/shared/src/navigation/sameSide.ts`): projects cached D64 fuel / EV points onto the next 15 km of the route, signed right-hand offset by cross product; kept within 300 m either side. Fuel is ranked by the chosen grade's price, chargers by power then nearness; a left-hand stop (cross-traffic) adds a +1000 penalty, so a right-hand stop wins unless the left one is far cheaper.
- Zero network: only the Régie / OSM / OCM caches via `Pois.near`. App: `BestStopButton` (testID `best-stop-btn`, shown only while navigating) speaks "Shell 1.49, 1.2 km ahead on your right"; long press asks for a charger. The card's Go button (`best-stop-go`) hands the stop to Google Maps or Waze. Adding a via to the live route is not done: the navigator has no via-reroute.
## D100 — Convoy spot hazard relay (2026-12-02)
- One tap in a convoy warns the other joined members: `convoy-spot` op (`v:1, kind: brake|pothole|merge, lat, lng, t`) on the existing sealed `drive-along` kind, so it uses the D65 convoy gate and per-recipient encryption; builds without it parse it as an unknown op and ignore it. No new capability, no new kind.
- Receivers keep the spot in memory only (no store, no map marker): spoken once when within 150 m and inside a 75 degree forward cone (cone skipped with no heading), dropped after 3 min. The banner reuses the transient convoy alert; voice goes through the maneuver-quiet rule except `brake`.
- Sending is capped at one per 8 s. HUD button `convoy-spot-btn` (64 dp) sits in the report column only while a convoy is active: tap = brake, long press opens pothole / merge. No timers.
- Not chosen: a persistent hazard on the shared map (the D65 convoy is short-lived and the existing friend reports already cover persistent hazards).
## D103 — Time windows for school zones and conditional limits (2026-12-02)
- `shared/src/navigation/timeWindow.ts`: `isConditionalActive(cond, nowMs, tzOffsetMin)` for an opening_hours subset (weekday ranges, hour ranges, month ranges that wrap, `off`, `@ (...)`); `SCHOOL_ZONE_DEFAULT` = `Sep-Jun Mo-Fr 07:00-17:00` when a school zone has no tagged window.
- Unparseable or missing text is active: a spurious school-zone warning costs a glance, a missed one costs more.
- The D83 corridor query gains `maxspeed:conditional` and `hazard=school_zone` selectors (same request; `out tags` already returns every tag). Features keep `opening_hours` and the conditional clauses; the announcer checks them with the phone's clock and zone at announce time, and speaks the conditional limit when its window holds. Outside the window the warning is silent (nothing is marked said, so it can still fire later in the same drive).
## D101 — Montréal parking-sign guard when the car is parked (2026-12-02)
- Builds on D67: right after a spot is saved in Montréal (bbox gate, zero calls elsewhere) ONE lookup reads the keyless Ville de Montréal "Signalisation (stationnement sur rue)" CKAN datastore (`datastore_search`, `q={"Latitude":"45.5083:*"}` prefix bands, three parallel requests, 8 s timeout), keeps signs within 25 m and evaluates "\P" schedules (hours, weekdays, date ranges) against the clock. Status restricted (active now) or scheduled (starts within 12 h) gives one quiet circle-channel notification plus a transient toast (`park.signWarn`); the summary is stored on `ParkedSpot.guard` (optional, old saves read fine).
- Planif-Neige needs a registered token, so no snow status: the "snow" notice kind (`park.snowWarn`, statuses clearing/towing) is reserved for a keyless source and never produced today. Datastore `datastore_search_sql` drops `sql` on GET and forbids CAST, so only the `q` prefix works.
- Cached per ~80 m cell for 30 min in kv, counted as API budget kind `civic` (never capped). No polling.
## D105 — Battery-saver ghost heartbeat (2026-12-02)
- `HeartbeatPlan` (`packages/shared/src/location/heartbeat.ts`) decides normal / minimal: minimal when the setting is on (`settings.batteryHeartbeat`, default on) and battery <= 18 % or OS power-save; back to normal above 25 % (hysteresis), when charging, or when power-save ends. Minimal stops the continuous location request (`stopBackground`) and sends one coarse presence: every 12 min (single Balanced fix, 15 s timeout), or at once on a still/moving flip, or on a local Wi-Fi place match (no GPS at all). Triggers closer than 60 s to the last ping are absorbed.
- Wire unchanged: the existing Presence with prec 'a' (approx grid via `coarsenForPolicy`), or the place's own position when the Wi-Fi name matched, plus the usual bat/chg. Receivers show "Moving (low battery)" for a moving friend at <= 18 % not charging; "At <place>" already comes from the shared places.
- Wi-Fi matching: libsodium keyed BLAKE2b (`crypto_generichash`) of the SSID with a random per-device salt, kept in local kv (`placeWifi.v1`); learned while at a place in normal mode; the raw name never leaves the device or is stored. The SSID source is an optional `platform.wifi` (native helper comes later); without it the Wi-Fi path is skipped. SHA-256 is not in our libsodium subset, so keyed BLAKE2b is the salted hash (CLAUDE.md: only libsodium primitives).
- Not chosen: keeping the foreground service at low priority (still a continuous GNSS request).
## D107 — Same-car co-pilot and GPS piggyback (2026-12-02)
- Detection is pure (`shared/companions/copilot.ts`, tunables `COPILOT` in `companions/thresholds.ts`): a crewmate's precise, fresh presence (or drive-along live fix) compared with my own fix nearest its timestamp; both ≥ 20 km/h, ≤ 20 m apart, headings within 20°, speeds within 8 km/h, every sample matching for 60 s (any failing, stale or coarse sample resets it). Never while stopped or while I navigate, and only toward peers advertising capability `copilot` (1048576; no protocol bump).
- Prompt "Riding with <name>?" (`copilot-prompt`, transient, deferred before a turn). Dismiss mutes that crewmate until my trip ends. Accept = I am the passenger: `copilot-on` to the driver. Both accepting: the smaller device id stays driver (no message). A passenger is never anyone's driver.
- Wire: new ops on the existing sealed `drive-along` kind (`copilot-on`, `copilot-off`, `copilot-sync`, `copilot-flag`, `copilot-stop`), so the exact-location policy, ghost block and per-recipient sealing apply; older builds' `parseOp` drops unknown ops. Sync = lat, lng, bearing, speed, route id, next maneuver (distance + text), every 1.5 s on the driver's fixes plus a 5 s heartbeat while paired.
- Passenger: tracking drops to the `walking` profile (Balanced, 30 s); the map fix and my presence to the crew use the driver's position (`estimated`, `piggyback`); `budgetLevel` reports `off` for billable kinds (only explicit requests run) and the Waze / official hazard fetches are skipped (the driver broadcasts them); every automatic voice line is muted (one voice per car). The phone-handling touch signal is skipped (a passenger tapping the bar is not distracted driving).
- CopilotBar (passenger, one row): flag a spot hazard (D100 `convoy-spot` when in a convoy, else `copilot-flag` spoken by the driver), queue a song (D92 screen), suggest a stop (best D104 stop on a straight line ahead of the driver, sent as a coordinate; the driver gets a card whose Go hands it to Google Maps / Waze, like D104), leave.
- Unpair: Leave, the driver's trip end (`copilot-off`), no sync for 30 s, or divergence (> 150 m apart or speeds > 25 km/h apart) held 30 s, judged only on my fixes within 75 m accuracy (Balanced fixes can be Wi-Fi / cell). Own GPS resumes at once (`setNavigating`); Leave also mutes the offer for that crewmate until the trip ends. Late syncs older than the last one are dropped. Syncs ride the durable, acked drive-along kind (relay-stored when not direct): accepted for now, a non-durable kind would need a router change.
- Not chosen: a new router kind for the session ops (the drive-along kind already carries the right policy); switching GPS fully off (divergence needs my own fixes).
- Revised (review): `copilot-sync` at 1.5 s on the durable, acked drive-along kind meant an ack, retries, a stored relay copy and (with D106) outbox rows per sync. Sync and the new passenger `copilot-ping` (every 5 s heartbeat) now go on the ephemeral kind `copilot-sync` via `Router.sendLive` (gated by the drive-along policy in `Crews.liveSend`): direct link when open, else at most one non-stored relay event per 10 s, the rest dropped; never acked or outboxed. The driver stops streaming and unpairs after 60 s without a passenger op (`COPILOT.peerSilenceMs`). A build from before this change sees no syncs and unpairs after 30 s.
## D106 — Dead-zone 1-bar opportunistic outbox (2026-12-02)
- Single-device resilience first. The router reports every acked unicast send and retry (`Router.onOutgoing`, `reached` = a direct link or at least one relay took it). An SOS, check-in or beacon envelope that reached nobody goes to SQLite `delay_outbox(id, target, kind, bytes, created_at, attempts, next_at)` as the already-sealed crew envelope: it is never re-sealed, so receivers dedupe it by envelope id and older builds get the normal message unchanged. A row leaves when anything takes it. Rows older than 48 h are dropped (on load and on every flush).
- Flush (`core/outbox.ts`): on the offline → online edge (`platform.power.onNetwork`, expo-network listener) every row goes at once (no 30 s timers); `Router.resend` sends it on the direct link if open and races the relays (`raceRelays`: `Promise.any`, 3.5 s per socket, sockets it opened that never answered are closed; sockets already up stay for the live subscription). A failed row backs off 5 s, 15 s, 30 s, 1 min, 2 min, then 5 min. One timer, armed only while rows exist or an SMS fallback is pending.
- Micro-beacon: 40 fixed bytes (version, kind sos/checkin/loc, msgCode, battery %, t ms, latE5, lngE5, 20-byte SOS id) box-sealed to one crewmate via `crypto/envelope.sealTo` (88 B; cap 180 B is on this sealed payload, the crew envelope and Nostr event around it are larger). New kind `beacon`, capability `beacon` (protocol 15). Sent only when the full message reached nobody AND the peer advertises the capability (`peerSupports === true`; unknown or older peers get only the normal message, retried). Receivers decode it into the existing `SosMsg` (same session id, so the full SOS later is a duplicate or an update) or check-in value (`since` exact, so the full alert later updates silently). `loc` is in the codec but no sender produces it yet; receivers drop it.
- SMS fallback (opt-in, Settings → SOS: switch `set-sms-fallback` + number `set-sms-phone`, stored only in local settings): armed when an SOS starts or a check-in alert goes out; if nothing of it leaves the phone within 90 s, `sms:<num>?body=<text + coords + map link>` opens via `Linking.openURL` (no SEND_SMS permission, the user taps send). From the background a notification asks for the tap (Android blocks starting an activity there). Once per SOS / alert; SOS stop or "I'm OK" disarms it. The screen says in one line that SMS is plaintext to the carrier.
- Not done: store-and-forward through other crewmates (multi-device mesh), BLE.
## D108 — Native linear acceleration, Wi-Fi name hash and connectivity callback (2026-12-02)
- Three optional native capabilities in the existing Expo module (`CrewmapPlatformModule.kt` + `ImuStream.kt`, `WifiName.kt`, `NetWatch.kt`). Each JS adapter checks for its functions (`nativeCaps` in `packages/platform/src/nativeCaps.ts`) and falls back, so a JS bundle on a dev client built before D108 keeps working unchanged. iOS: contract no-op (expo-sensors, expo-network, no Wi-Fi match).
- IMU: `TYPE_LINEAR_ACCELERATION` (fused, gravity removed), else `TYPE_ACCELEROMETER` minus a low-pass gravity estimate (alpha 0.9). Registered on a private HandlerThread at the requested rate (20 Hz) with `maxReportLatency` 200 ms; samples cross the bridge as one `onImu` batch (parallel `t[]`/`m[]` arrays) about every 250 ms instead of 20 JS events per second. Sensor timestamps (elapsed-realtime ns) are converted to epoch ms. Same `MotionService.startImu` contract and the same lifecycle: tracking starts it only in the driving / navigating profile (D17 phone handling, hard braking, D94 GPS-loss stop), so no new always-on sensor. The 250 ms batch keeps hard-brake / crash latency well under a second.
- Wi-Fi name (D105): `WifiName.read` returns the connected SSID on demand. Android 12+: a one-shot `NetworkCallback(FLAG_INCLUDE_LOCATION_INFO)` on a Wi-Fi request (the plain active-network `WifiInfo` is redacted), unregistered after the first capabilities or 1.5 s; older: `WifiManager.connectionInfo`. It needs `ACCESS_FINE_LOCATION`, which the app already holds, and returns null without it (never prompts). NEARBY_WIFI_DEVICES is not requested: it gates scans and peer-to-peer, not the connected network's info. The raw name goes to JS in-process only: `platform.wifi.currentSsidHash(salt)` hashes it at once with `ssidHash` (`p2p/crypto/wifi.ts`, keyed BLAKE2b-128 hex, same output as D105's store) and drops it; the name is never stored, logged or sent.
- Connectivity (D106): `NetWatch` is a `registerDefaultNetworkCallback` without the location flag, registered only while an `onNetwork` subscriber exists (ref-counted in `power/android.ts`). Events carry kind (available / lost / caps), internet, validated, transport and signal strength (API 29+). Online = INTERNET and VALIDATED: `onAvailable` fires before validation, so a 1-bar link flushes the outbox the moment the OS validates it, not before. When the native callback exists it replaces the expo-network listener for `onNetwork` (both would flap the online edge); `network()` stays on expo-network.
- Diagnostics (Settings → Help → Diagnostics) lists the three capabilities as native or fallback, so a tester sees whether the installed binary has them.
- Not chosen: a second always-registered location-flagged callback for the SSID (location-attributed access all day); hashing in Kotlin (crypto stays in libsodium via p2p).

## D109 — Silent SOS (2026-12-02)
- **Choice:** Add a discreet 32 dp hold-to-send `SilentSosIcon` (`testID="silent-sos-hold"`) on the main Home screen and a `silentSos` setting in `app/settings/sos.tsx`. Holding for `SOS.holdMs` (3 s) triggers `startSos({ silent: true })` over the existing SOS recipient-filtered send path (`settings.sosRecipients`) with zero sender-side sound, haptics, or red screen banner (`sosSenderEffects(true)`). Holding again for 3 s quietly cancels. Receivers still get the full urgent SOS alert.
- **Why:** When being seen or heard is the danger (PRODUCT-GAPS #19), a red banner or chime puts the sender at risk; reusing the single SOS send path keeps recipient permissions and rate limits identical.

## D111 — Ghost rider, personal best on a repeated route (2026-12-03)
- **Choice:** `packages/shared/src/navigation/ghost.ts` matches a navigation start and destination (each within 250 m, past drive with at least 10 points) against a local index of at most 50 route signatures (LRU), picks the fastest clean drive (else the only one) as the personal-best `GhostRun`, and `computeGhostState` returns the ghost position at the elapsed time plus the ahead/behind seconds. `core/ghost.ts` builds the index lazily from the existing trips store into the kv store (8 new trips parsed per start, no new table), arms the ghost after a one-tap `ghost-enable-pill` (opt-in remembered per route key, auto-armed next time) and updates from the existing 1 Hz navigation tick (no new timer). UI: translucent `GhostCar` marker (opacity 0.45, theme accent tint) and `ghost-delta-pill` beside the ETA. Setting `ghostRider` (default on, `setting-ghost-rider`).
- **Why:** repeat commutes are the most common drives; a replay of your own best is a free, local, battery-neutral motivator that needs no network and sends nothing.
- **Not chosen:** a new trips table column or index table (the kv cache of signatures is enough); a separate ghost timer (the nav tick already runs at 1 Hz); showing the ghost to the crew (local-only data).

## D112 — 3D postcard trip replay (2026-12-03)
- **Choice:** `packages/shared/src/trips/postcard.ts` turns a finished drive into a deterministic 10 s `PostcardScene`: my route Douglas-Peucker'd to ≤ 120 points (times kept), each participant's samples `[tNorm, lat, lng, bearing]` on one shared clock, bounds, title, stats (distance, duration, top queued song). Crewmates come only from the fixes this phone already recorded for memories (`mem_tracks`: exact precision, not paused, D68), used as received (no snapping), and only when ≥ 3 of them sit within 500 m of me at the same moment; ≤ 60 points each, ≤ 8 cars, me first then by id. `samplePostcardAt` gives each car's pose (hidden before its first sample, parked at its last) and a camera bearing that orbits 90° from the drive's overall direction. Top song = the most-queued D92 song text inside the drive (ties: earliest), from a bounded kv log (`postcard.songs`, 200 entries / 3 days) of the queue's own text only, never the music app's now-playing info.
- **App:** `/postcard` from a "3D Postcard" button (`trip-postcard-btn`) on the trip summary card and on the group-drive end banner (session start kept as `summaryFrom`). Frameless rounded card (`radius.xl`, `elevation.high`) with a pitched (58°) Mapbox map, glowing route, per-car trail, finish pin and each person's baked ride sprite (`MapSprite`, not GLB model layers: one marker per car is far cheaper). Bottom glass pill: title, km/min, song chip, play/pause, share. The clock ticks via `useActiveInterval` only while the screen is focused and the app is foreground; plays once (10 s) then stops; the camera is re-aimed every 500 ms with a linear animation.
- **Share:** `MapView.takeSnap(true)` (PNG) + `platform.photos.share`, temp file deleted. No new dependency, no native rebuild. The snapshot holds the GL map (route, trails, pin) but not the RN sprite markers.
- **Not chosen:** Mapbox `ModelLayer` with cars.glb per participant (heavier, no per-car avatar); react-native-view-shot (not installed; would need a rebuild); looping the animation (battery).
## D110 — Convoy vehicle topology and walkie-horn (2026-12-03)
- Topology is pure (`shared/src/convoy/topology.ts`): `ConvoyTopology` maps a driver id to `{ driverId, passengerIds, updatedAt }`. `attachPassenger` moves a passenger out of any prior car (never driver = passenger, a driver is never someone's passenger), `detachPassenger`, `resolveDriverFor`, and `audioTargetsForWalkie` (play: each other car's driver and every solo member; visual only: passengers of a car that has a driver; the sender's own car is skipped).
- Wire: the D107 driver sends `copilot-join` / `copilot-leave` (`{ v:1, sid: drive-along session sid, t, driver, passenger }`) on the sealed, acked `drive-along` kind to every joined convoy member when a pairing settles or ends, and again to members who join later. Receivers accept a delta only from the driver or passenger it names, from a joined member of the same session, and not older than the last delta for that passenger. Older builds drop the unknown ops (`parseOp` / `parseCopilotOp` return null). Topology resets on convoy end and trip end. Keeps one leaf store (`core/convoyTopo.ts`) so copilot.ts and companions.ts do not import each other more.
- Routing by car: co-pilot flag / suggest-stop go to `resolveDriverFor(me)` (falling back to the paired peer); convoy spot hazards carry optional `sourceCarDriverId`, which `parseOp` keeps; passengers of that car skip the alert (they saw it), its driver still announces it (D107). The music screen lists my car driver's queue first, so a passenger's add targets their own car; there is no guest skip op in D92 and none was added.
- Walkie-horn: new ephemeral kind `walkie` (`durable:false, ack:false, ttlS:0`) behind capability `walkie` (4194304), sent through `Crews.liveSend` gated by the drive-along policy, only to peers with `peerSupports(...,'walkie') === true`: direct link when open, else at most one non-stored relay event per 3 s per peer, never acked, stored or outboxed. Payload `{ v:1, op:'walkie', id, from, carDriverId, kind:'voice'|'emote', emoteId?, audioB64?, t }`; voice ≤ 4 s and ≤ 24 KB, recorded with the existing expo-audio `LOW_QUALITY` recorder (mono; the same path as custom emote clips); a larger clip is dropped with a toast. Audio goes only to play targets; visual-only targets get the op without audio.
- Receiver: `from` must equal the envelope sender; dropped when older than 20 s; 1 clip per 3 s per sender; play queue of 2 (extra clips dropped). Play targets with `walkieAutoPlay` hear it through `platform.audio.playClip` (ducked under the nav voice); visual-only gets a toast "{name}: 🔊". Settings `walkieEnabled` and `walkieAutoPlay`, both default on.
- UI: hold-to-talk pill `walkie-hold` on the drive HUD report column and in the CopilotBar (one at a time); a quick tap sends the `honkHonk` emote. Shown when a convoy is active or a crewmate's last known position is within 500 m (existing positions, no polling). The microphone permission is asked on the first hold only.
- Not chosen: walkie on the durable `drive-along` kind (relays would keep 24 KB per recipient for 15 min); reusing the `copilot-sync` kind (it shares the per-peer relay throttle with the co-pilot stream).

## D113 — Crew pulse home-screen widget (2026-12-03)
- **Choice:** Optional Android home/lock-screen widget `CrewPulseWidget` (`AppWidgetProvider` + `RemoteViews`, `widget_crew_pulse.xml` grid of up to 4 cells: status icon, name, status word; resizable 4x1 (first row) / 4x2; light/dark from `values`/`values-night` colours copied from the theme tokens; tap opens CrewMap; `updatePeriodMillis=0`). Setting `crewPulseWidget`, default **off** (`setting-crew-pulse`). Pure `packages/shared/src/crew/pulseWidget.ts`: `buildPulseSnapshot(friends, musicHosts, copilot, now, maxRows=4)` gives rows `{ id, name, icon: car|home|music|walk|pin, subtitle, fresh }`; ghost, paused and trip-only friends are omitted; approximate / city precision shows a status word only (no minutes, no home match); home = a shared `home`-type place of that friend, shown as "chilling", never the place name. `pulseChanged` ignores ETA changes under a minute and movement under 200 m.
- **Trigger:** only an existing presence arrival (the `Network` friend-change callback in `core/crews.ts`) with the setting on calls `syncPulseWidget()`; it writes when `pulseChanged` against the last written snapshot and ≥ 60 s since the last write, else drops it (the next presence update catches up). No timer, no AlarmManager, no extra GPS or network. Native writes < 1 KB JSON (names + words, no coordinates) to SharedPreferences and calls `AppWidgetManager.updateAppWidget` only for placed widgets. Turning the setting off clears the data: the widget shows a neutral "Open CrewMap".
- **Why:** an at-a-glance crew pulse without opening the app, at zero extra battery (it rides on updates the app already receives). Lock-screen visible, so names and status words only.
- **Not chosen:** periodic `updatePeriodMillis` / WorkManager refresh (battery; data only changes when presence arrives); a `ListView` widget (needs a `RemoteViewsService`); showing distances for approximate sharers; iOS WidgetKit (contract only, `pulseWidget/ios/CONTRACT.md`).

## D115 — Arrive together: per-phone leave times for a meet-up (2026-12-05)
- **Choice:** A D86 pick now carries an arrival time `at` (organizer default: pick time + slowest ETA + 2 min parking + 10 min, rounded up to 5 min; the organizer can move it −5 / +5 / +15, never earlier than the slowest drive allows from now, never more than 12 h ahead). Every phone, organizer included, computes its **own** leave time = `at − driveS − park` from its own fix: navigation's live remaining time when navigating there (free), else a lean Directions `driving-traffic` call (`overview=false`, no steps) with `depart_at` when leaving is > 30 min away (historic + live traffic), on a cadence by time-to-leave (15 / 5 / 2 / 1 min), budget-gated (D60); straight-line estimate flagged "~" until then. Phases: later → soon (≤ 5 min) → now (within 2 min grace) → late (minutes) → enroute (driving, navigating there, or moved ≥ 300 m toward the spot; lateness kept) → arrived (≤ 150 m). Never a leave time in the past.
- **Wire (sealed `meetup` kind):** `place.at` (optional; older builds drop it), `time` (organizer moves it), `status` (member → organizer: phase, leave time, lateness — no position), `roster` (organizer → members: everyone's phase + lateness, leave times stripped). Newest op time wins on every receiver, and `time`/`roster` are kept while still "joined", so a member catching up out of order never rolls back to an older time. The organizer gets one silent notice per member ≥ 5 min late (re-armed when the time moves). `cancel` after the pick closes the card; dismissing a placed card tells the organizer (`decline`).
- **Reminders:** local scheduled notifications "Leave in 5 min for X" and "Time to leave for X" with stable ids, rescheduled only when the leave time moves ≥ 2 min, cancelled when moving, arrived, dismissed or ended. Android may deliver them late without exact alarms; the 5 min heads-up absorbs it.
- **Privacy:** after the pick no position goes on the wire (D86 holds); members never learn another member's leave time (it would reveal distance); the organizer sees leave times, as D86 already shows them everyone's ETA. Tests assert both.
- **Why:** "meet halfway" picks a fair spot but people still arrive 20 min apart; each phone knowing its own traffic-aware departure makes everyone arrive together without sharing where they are.
- **Not chosen:** keeping positions on the organizer and recomputing centrally (breaks D86's wipe); Matrix `depart_at` (needs a Mapbox sign-up); exact-alarm permission (Play policy; the heads-up covers drift); relaying leave times to members.
- **Side fix:** `matrixFrom` chunks destinations by 9: the Matrix `driving-traffic` profile allows 10 coordinates, so friend ETAs failed for crews larger than 9.

## D117 — Fill up now or later: local Régie price history (2026-12-05)
- **Choice:** Whenever the Régie file is re-downloaded with new prices (no extra request), the phone records the median price per grade of the ≥ 4 stations within 15 km of me, one entry per local day per ~20 km area cell (≤ 4 cells, ≤ 120 days, kv `fuel.history`). Fuel search shows one line only when the data backs it: "Usually ~X ¢/L cheaper on {day}" when one of the next 3 weekdays averages ≥ 1.5 ¢/L below today's weekday (each day measured against its own ±3-day average so a trend is not mistaken for a pattern, ≥ 3 samples per weekday); else "Good price for this area today" (lowest quarter of 8 weeks) or "Above the usual price here" (highest quarter). Nothing before 21 days of data.
- **Why:** the Régie publishes every price change but no history; weekly price cycles are common in Québec, and a local history costs nothing.
- **Not chosen:** per-station history (size, sparse data); "cheapest on your route tomorrow" (no forecast basis); a server-side archive (no backend).

## D119 — Trip fuel cost and split (2026-12-05)
- **Choice:** Setting "Fuel use (L/100 km)" with presets Off / 6 / 8 / 10 / 12 / 15 (default Off: no cost anywhere). The trip screen adds a "Fuel ~$X" tile = distance × consumption × the area median Régie price for my grade around the trip start (D117 medians, ≥ 4 stations within 15 km), and a Split chooser 1–5 showing "~$Y each" (rounded up to the cent). Shown only when both the consumption and a price are known; never stored or sent.
- **Why:** cost-sharing after a drive with friends is a frequent ask; a one-tap estimate avoids the mental math without pretending to be exact.
- **Not chosen:** free-text consumption (typos, units); deriving riders from the D107/D110 convoy topology (not stored on the trip; a manual count is honest); a per-trip fill-up log.

## D120 — Wildlife crossing warnings (2026-12-05)
- **Choice:** A sixth road-warning kind `wildlife` in the D83 corridor query: OSM nodes `hazard=animal_crossing` (+ `deer_/moose_/wildlife_crossing`) or any `hazard:animal`. Announced like the others (15 s lead, banner glyph, voice), toggle "Wildlife crossings" in Settings → road warnings (on by default). The corridor query now lists the route points once as a named set and filters per tag, so adding kinds no longer multiplies its size; cached corridors carry a schema number (2) and older answers are refetched once.
- **Why:** moose and deer collisions are a real rural Québec risk; the signs are mapped in OSM (~23 000 `hazard=animal_crossing` worldwide; Québec density unverified) and the query already runs per route.
- **Not chosen:** MTMD collision statistics (no open point feed found); dusk/dawn-only warnings (signs apply all day; the toggle covers preference).

## D121 — Traffic lights in power outages (Hydro-Québec Info-pannes) (2026-12-05)
- **Choice:** The D83 corridor query also returns `highway=traffic_signals` nodes (cached, never announced by themselves; cache schema 3). While navigating, with the warning on, the phone polls Hydro-Québec's open Info-pannes feed at most every 5 min: `bisversion.json`, then `bismarkers{version}.json` only when the version changed (~3 KB; counted as `hydro`). Each outage is a point with a customer count; its reach is estimated as 100 m + 15 m·√customers, clamped to 200 m–2.5 km; outages of 1 customer are ignored, and one restored more than 30 min past its estimate is dropped. A signal on the route inside an outage becomes a "Power outage, lights may be out" warning (15 s lead, banner glyph, voice; close signals merge). Setting toggle "Traffic lights in power outages", on by default.
- **Why:** dark signals during storms are a real crash risk in Québec, and the Code de la sécurité routière makes them an all-way stop; the feed is open, light and keyless.
- **Not chosen:** outage polygons (not found in the public v3 feed); polling outside navigation (battery, no use); warning every signal in a region (noise).

## D122 — Lock-screen arrival chip (2026-12-05)
- **Choice:** While friends share a live ETA with me (D81 `EtaShare`, already received over P2P), one ongoing silent notification on a new LOW-importance `arrivals` channel with PUBLIC lock-screen visibility: "Alex · 18:42 · 12 min", or "N friends on the way" with up to 3 rows soonest first. Shares that ended, went stale (> 10 min without update) or are > 5 min past their ETA drop out. Re-posted in place (same id) only when the text changes and at most every 30 s (a change inside the window posts when it ends); a 30 s countdown tick runs only while someone is on the way; removed when nobody is. Setting "Arrivals on lock screen", default on. No request, no GPS.
- **Why:** "where are they" is the most common reason to unlock the phone when waiting for friends; the data already arrives.
- **Not chosen:** Android 16 Live Updates (`setRequestPromotedOngoing`, progress-style): needs a native module and a rebuild, and the owner's phone runs Android 13; the plain ongoing notification works on every version and can be promoted later behind the same `postOngoing`. iOS Live Activities: contract only, later.

## D123 — No iOS nav overlay (Android-only by design)
iOS cannot draw over other apps, and a lock-screen notification stand-in was tried and removed (owner, 2026-12-08). The floating overlay after a handoff to Waze / Google Maps, its "Always off" prompt and the `navOverlay` setting exist on Android only; `impl.ios.ts` keeps the inert `unsupportedOverlay`. This is intentional feature non-parity: do not spend time on an iOS overlay, Live Activity or notification substitute unless the owner asks.

## D124 — Presence cadence v2 (battery lines, stationary hold, free wake fixes, iOS resume)
Decided after a five-way debate (battery minimalist, freshness advocate, iOS, Android, protocol designer; 2026-12-08).
- **Battery** publishes on its own only on a charger flip or a fall through 20 / 10 / 5 % (was every 2 % step, ~50 extra
  broadcasts per discharge and on every climb while charging). Those events open the radio briefly even when still in
  the background; ordinary drain rides the normal presence (`batteryChanged`, packages/p2p/src/presence.ts).
- **Stopped while driving** (< 1 m/s, within 15 m of the last publish): at most every 30 s instead of 5 / 15 s; moving
  resumes the normal cadence at once (`stationaryHold`). Driving p95 staleness stays far below the 60 s rule.
- **Still-phone wakes** publish the newer of the stored fix and the OS's free last-known fix (≤ 15 min); only when both
  are over an hour old does a wake pay for one coarse fix (`pickWakeFix`). The minimal heartbeat ping does the same.
  Rejected: a `seen` field + protocol bump (2 votes) — it would only reach upgraded friends and break the "both live
  versions interoperate" rule for a display gain; an active fix on every wake (1 vote) — a scan per 15 min while still.
- **iOS pause**: keep `pausesUpdatesAutomatically` (lets iOS suspend a still app), and re-apply the request (`resume`)
  on the "here" fence exit, on a background fix 150 m+ from where we stopped, and on a wake whose fix is 30 min+ old
  (≤ 1 per 10 min). Rejected: pausing off everywhere (1 vote) — keeps the app running while still.
- **Offline**: trail points 30 s / 50 m apart (cap 60, all sent), and a publish on offline→online.
- Not changed: Android still request (dropping the FGS needs headless restarts; unverified on OEMs).

## D126 — Tracking parity: alert burst, friend motion over real cadence, "since" for idle friends (2026-12-08)
- **Why.** Owner asked whether CrewMap beats Life360 on tracking, sharing and battery. Not claimable: no side-by-side
  measurement exists, and a sideloaded iPhone has no APNs push, so nobody can wake an idle iPhone on demand the way a
  server-backed app can (its wakes are the 150 m fence exit, significant change and opportunistic BGAppRefresh).
- **Alert burst** (`alertBurstMs`, `presenceEveryMs` in packages/shared/src/location/presenceCadence.ts): a crash
  spike publishes at once (directly: driving keeps the radio open), then any movement (≥ 5 m) within 4 s for 3 min
  with the stationary hold off and the driving request kept though the trip ends after 180 s stopped; a car at rest
  repeats nothing. A hard brake or harsh cornering (how leaving the road usually starts) does the same for 30 s while
  a friend is watching. Before, a crash only notified the phone's owner; friends heard nothing until the D66 check-in (45 s
  ask + 2 min). Those timings are unchanged (false-positive trade-off). Rare events: negligible battery.
- **Friend motion** (`FRIEND_MOTION`, packages/shared/src/motion.ts): turn rate and acceleration were only estimated
  from fixes ≤ 3 s apart, and friends report every 4-5 s, so friends were always dead-reckoned in straight lines; the
  6 s horizon also ran out before the next update (each arrives ~3-5 s old), freezing the car. Now a 12 s window and
  horizon, with turn rate and acceleration fading (τ = 2 s). Test drive (5 s cadence, 3 s delivery): mean error
  15.0 → 10.1 m, frozen frames 160 → 0 of 400. Receiver-only: no sender battery, no protocol change.
- **Idle friends**: the receiver keeps `stayFrom` + an anchor (never sent) per friend, measured from the anchor (so a
  drive with speed hidden cannot chain a stay) and keeping the more precise of the approximate / precise copies; the card reads "At Home since 14:02" with the
  age, instead of "Last at Home", while the last update is under 12 h old.
- **Rejected**: sender-side off-road detection (needs a road network on the phone or paid map matching; the brake /
  cornering burst covers the actionable case); tighter still cadence (where the battery win lives); Life360 install
  on the owner's phone for a side-by-side battery-window (outward-facing; offered instead).

## D128 — Road departure from GPS; idle check-ins by battery and place; crewmates carry check-ins (2026-12-08)
- **Road departure** (`RoadDepartureDetector`, packages/shared/src/driving/roadDeparture.ts; tests
  tools/replay/test/roadDeparture.test.ts). No road network on the phone, so the signature is the car's own motion:
  a straight cruise ≥ 50 km/h (3-10 s before, ±10°), a ≥ 20° swerve while still ≥ 35 km/h, then a stop (≤ 5 km/h)
  within 6 s and 80 m with an abrupt deceleration (≥ 6 m/s² between two good fixes; firm braking for a light is
  ≤ 4). Only fixes ≤ 20 m with a reported speed count (urban-canyon jumps). It fires at the stop, with no hold timer
  (JS timers are paused in the background); whether the car stays is the check-in's job. Every replay drive, an exit
  ramp, parking-lot turn-ins, an avoid-and-continue swerve and firm braking after a bend at 1 s and 2 s fix spacing
  stay silent. On a fire: an immediate publish with a 30 s burst, and a check-in with a 90 s wait
  (`CHECK_IN.departure`) whose surroundings lookup starts at once, so every ordinary-stop exclusion applies; plain
  check-in wording: friends hear only if the driver doesn't answer, never "crash". Driver's phone only.
  Not used: IMU roughness (would need calibration on real drives).
- **Idle check-ins** (`IDLE_CADENCE`, `idleEveryMs`): direction chosen: on a charger every 5 min anywhere; at my own or
  a crewmate's home (home / home2 place) every 30 min, the exit fence vouching for the position; elsewhere 10 / 20 /
  30 min by battery (≥ 50 / ≥ 25 / below); with a crewmate beside me whose phone has more battery or a charger, 60 min.
  The D105 low-battery heartbeat is unchanged.
- **How phones wake for them**: JS timers are paused in the background (React Native JavaTimerManager pauses on
  onHostPause without a headless task), and expo-location refuses any location-request change while backgrounded
  (`ForegroundServiceStartNotAllowedException` when `!isForegrounded`), so neither a timer nor a faster still request
  can drive them. Android: the 15-min periodic sync applies the policy at each wake (≤ 15 min → every wake, 20-30 →
  every other, 60 → every fourth). iOS: the exit fence, significant change and background refresh. In the foreground
  and while watched the policy applies directly. A vague network fix near the last precise one is republished
  motionless and never stamps `seen` when wider than the exit fence.
- **`seen`** (optional Presence field, reverses D124's rejection): a still, vouched-for phone (request running, location
  services on, iOS exit fence registered, not the minimal heartbeat) stamps "still here as of"; receivers show freshness from max(t, seen), clamped to
  the receive time. Older builds ignore it.
- **Together**: no new wire field (a `with` would ride into approximate tiers and expose the carrier). Each phone elects
  the carrier from presences it already receives (`carriedBy`: charger first, then battery, then device id, all
  within 50 m, still, precise); receivers show a still friend fresh as of a still crewmate beside them
  (`togetherFreshAt`, only while the friend's own check-in is under 75 min old). A disagreement fails safe (both check in). Passenger in a car: D107 piggyback already does it.

## D129 — Background profile switches (expo-location patch), iOS app refresh, glitch-proof road departure (2026-12-09)
- **Problem**: expo-location (Android) throws `ForegroundServiceStartNotAllowedException` for any `startLocationUpdatesAsync`
  with a foreground service while the app is backgrounded, even when the task and its service already run. A drive
  that started with the screen off stayed on the still request (network, 5 min) until the user opened the app.
- **Chosen**: a pnpm patch. A registered task changes its FLP request in place (no new service start is needed);
  an unregistered one, or a dead service, is tried only with background location (Android 14 crashes a
  location-type service started without it) and a refusal is caught. JS learns the outcome from
  `foregroundServiceStateAsync`, which waits natively. expo ships a prebuilt AAR, so `buildFromSource` is required.
- **Killed process**: an activity transition with no JS listening starts the headless task, which runs the engine;
  Android 12+ exempts service starts on activity-transition broadcasts and for battery-optimization-exempt apps.
- **iOS**: no patch needed for request changes (expo has no foreground check; Always permission). Added a
  `BGAppRefreshTaskRequest` beside the `BGProcessingTaskRequest`: processing runs mostly overnight on a charger.
  iOS wakes therefore: exit fence and significant change (both relaunch a killed app), refresh, processing. A
  sideloaded app gets no APNs, so a friend asking cannot wake a suspended iPhone; Life360 can, rate-limited.
- **Road departure**: each braking step must agree with the positions (upper and lower bound), the swerve-to-stop
  stretch must be braking-short (≤ 0.8 × swerve speed × time), and 1 Hz fixes need a slowing fix in between: no single
  bad fix can fire it at any speed. Cost: an impact stopping the car dead > ~1.5 s after the swerve is not a GPS
  departure (the IMU crash detector covers impacts). Rejected: waiting for a second stopped fix (a car at rest sends
  none on a 5 m distance filter).
- **Not chosen**: our own location foreground service in `packages/platform` (larger, duplicates expo's task plumbing).
- **Life360**: no public engineering detail found; nothing here claims to copy their internals.

## D131 — Background hardening for OEM phones: Mapbox follow request off when hidden, pending-start retry, background health row (2026-12-09)
- **Problem 1 (battery)**: the map's follow camera runs Mapbox's own `@1s HIGH_ACCURACY` FLP request. JS already
  turned follow off on `AppState` background, but Fabric applies prop changes on the next frame, and a hidden
  activity draws none: the request stayed on for as long as the app sat in the background (emulator dumpsys:
  still there after 2.5 min; it went away as soon as the map was panned in the foreground).
- **Chosen**: a pnpm patch to `@rnmapbox/maps` (Android): `LocationComponentManager` observes its Activity's
  lifecycle, turns location off natively on stop (keeps the state JS asked for) and re-applies it on start; a map
  created while hidden starts off. Stop, not pause: a paused Activity can still be visible (dialogs, multi-window).
  Rejected: unmounting the map in the background (slow resume, style reload); a patch in `LocationManager.pause()`
  (the request is owned by the map's location component, so that patch did not remove it).
  A ReactContext lifecycle listener was tried first: the map is created with the Activity, so it never registered.
  iOS: Mapbox's Apple location provider leaves `allowsBackgroundLocationUpdates` off, so iOS suspends it when hidden.
- **Problem 2 (reliability)**: a refused background start (a cold JS start that outlived an activity-transition
  window) waited for the next foreground. Now a fix or transition delivery retries only the location request
  (`LocationRequestGate.retryDue`: pending, none in flight, a gap of 20 s doubling per refusal up to 10 min, reset on success; never after stop()); timers, activity
  recognition and geofences are not re-registered.
- **Problem 3 (OEM killers)**: onboarding asks for "Allow all the time" and the battery-optimization exemption once;
  a user who declined had no way back. Settings → Sharing shows "Background sharing limited" with a one-tap fix only
  while one of them is missing (the exemption also exempts service starts from Android 12+ background limits).


## D132 — Remembered ETA recipients per destination, one-tap offer on a trip start (2026-12-11)
- **Problem**: sharing a live ETA needs several taps every drive, so people skip it on the trips (home, work) where it matters most.
- **Chosen**: when I start or stop a live ETA share while navigating, the recipient is remembered per destination (~110 m cell, 20 places, least recently used drops, kv `eta.targets`, on this phone only). The routine suggestion shown at trip start adds "Go and share ETA with <names>" for the remembered people still allowed (not muted, not ghost, policy ok). It opens the route preview with `share=1`; Go then starts navigation and the existing share (`shareEta`), so no new message type. Stopping a share to one person forgets them for that place; arrival or cancel-all does not.
- **Rejected**: auto-starting the share without a tap (a location share must be a deliberate act); a new per-place "always share" setting (more UI, same result).
- Logic: `packages/shared/src/insight/etaTargets.ts` (tested); wiring: `companions.rememberedEtaTargets` / `shareToRemembered`, `app/index.tsx`, `app/route.tsx`.

## D133 — Pickup "I'm outside" approach banner and one-shot sealed note (2026-12-12)
- **Problem**: picking up a crewmate forces the driver to pick up the phone and text "here" while pulling up to the curb.
- **Chosen**: `PickupWatcher` (`packages/shared/src/companions/pickup.ts`) evaluates on existing fix/friend/driving/nav state changes (zero new timers or polls) for any crewmate who sent a `needRide` emote (45 min TTL) or is standing within 180 m of the active navigation destination. Within 600 m, the map shows a calm dismissible approach pill (`testID="pickup-approach-banner"`). Once within 150 m (with own accuracy ≤ 80 m, friend presence ≤ 15 min old, and not a copilot passenger), the app auto-sends one E2E-sealed `imHere` emote through the existing emote channel (no new wire message type), re-arming only after leaving > 400 m and a 20 min cooldown.
- **Rejected**: a new wire message kind (breaks older builds; `imHere` already has `PRESET_FALLBACK` and `p2` wire compat) or a background polling timer (battery drain).
- Logic: `packages/shared/src/companions/pickup.ts` (`packages/shared/test/pickup.test.ts` + `fast-check` property); wiring: `apps/mobile/src/core/companions.ts`, `emotes.ts`, `engine.ts`, `apps/mobile/src/app/index.tsx`, `packages/shared/src/i18n/{en,fr,ru}.ts`.

## D134 — Low-battery (< 5%) last-known precise broadcast & iOS/Android parity polish (2026-12-13)
- **Problem**: a dying phone (< 5% unplugged) enters low-battery minimal mode (coarse/deferred updates), so crewmates lose the friend's last accurate location right before shutdown.
- **Chosen**: `LowBatLastKnownLatch` (`packages/p2p/src/presence.ts`) fires once per unplugged drop below 5% (re-arming on charging or ≥ 10%), sending one final E2E-sealed precise fix with `lowBatLastKnown: true` (bounded by an 8 s `timeoutMs` on high-accuracy `platform.location.current` on both iOS and Android, reusing a fresh ≤ 30 s / ≤ 50 m fix for zero GNSS cost, flushing on reconnect if offline, and pairing with `sosFix` if SOS is active). `stripPresence` and `coarsenForPolicy` strip `lowBatLastKnown` when battery or precise location is hidden; `mergePresence` clears it automatically once charging or ≥ 5%. Receivers alert once via `BatteryWatch.updateAlert` (`fa.batteryCritical` / `fa.batteryLastKnown`) and show `friend-lowbat-lastknown` in `FriendInfo.tsx`.
- **Rejected**: polling battery or keeping continuous high-accuracy GNSS alive below 5% (would drain the last 4% immediately).
- Logic: `packages/p2p/src/presence.ts`, `packages/p2p/src/sharing.ts`, `packages/shared/src/companions/alerts.ts`, `packages/platform/src/location/{android,ios}.ts`; wiring: `apps/mobile/src/core/tracking.ts`, `companions.ts`, `FriendInfo.tsx`, `packages/shared/src/i18n/{en,fr,ru}.ts`.

## D135 — Home Wi-Fi boost and group relay hub (2026-12-19)
- **Problem**: several crewmates in one car or one place each hold three relay sockets and download every update, including each other's, from every relay (the same fix five ways). At home on Wi-Fi a little battery could buy instant delivery, and backlog could be pulled while data is free.
- **Home Wi-Fi (part 1)**: `linkPlan` (`packages/shared/src/location/linkBoost.ts`) is the only decision point. At one of my own places flagged home (`home`/`home2`, radius + 100 m) AND on Wi-Fi: housemates (fresh fix at that home) get warm direct links (`Router.setWarmPeers`: dialled with the live-traffic back-off, kept through sentinel, every other link still closes), and once per 6 h a bulk catch-up runs (24 h replay, Yjs state-vector exchange, dead-zone outbox flush). Anywhere else the plan has no warm links and no bulk sync: a property test proves it, and a router trace test proves the pool and direct calls are identical to a router without the feature.
- **Group hub (part 2)**: capability `groupHub` (protocol 17); unknown or absent = never in a group, keeps its own relays (mixed crews work, old builds unaffected). Crewmates beside me (fresh precise fixes ≤ 80 m, `setNearPeers`, only with the setting on) are dialled; linked capable peers exchange small beat frames. `electHub` scores Wi-Fi (+200), then charger (+100), then battery %; below 25 % off the charger a phone never hubs. Deterministic and order-independent, ties to the lower device id; the sitting hub stays unless a challenger leads by > 15 (hysteresis). A member follows only a phone that claims, and closes its own relay subscription only once the hub's beat lists it (the hub's 60 s join replay then carries its inbox).
- **Authenticity**: the hub never signs anything. Uplink = the member's sealed envelope + its own Nostr signature + created_at/kind/expiration; the hub rebuilds the byte-identical event (content = base64 of the envelope, the member's derived author key, same topic), verifies the member's signature, checks the envelope opens as that member, then publishes. Downlink = the original envelope unchanged; the member's `open()` verifies the original sender (modified, re-sealed or foreign envelopes are rejected; replays dedupe). Frames are raw bytes (`0xC7`) on the data channel, whose DTLS identity is bound to the member by the signed signalling; beats carry only claims.
- **Fallback**: link dropped → members fall back at the next local tick (3 s; sim 0.3 s); frozen hub (link looks up) → 25 s silence timeout (sim 26 s). Fallback replays the member's own relays from the hub's last good moment − 30 s, so durable messages are not lost; acked retries (attempt 2+) skip the hub. No group in sentinel. Every peer map is bounded (beats 2 × 8, warm 6, near 8) and the tick timer runs only while a capable peer is linked (L10).
- **Data (MODELLED, `pnpm sim`, 4 together + 2 outside, 60 min)**: car (all cellular, 5 s fixes): mobile data per phone mean 5729 → 3788 KB/h (−34 %), relay sockets 3 → 0.75; the hub phone itself carries more (9054 KB/h worst): a car group spreads data unevenly in exchange for fewer sockets and keep-alives. Host on Wi-Fi + cellular guests (5 min fixes): guests 146 → 141 KB/h mean, sockets 3 → 0.93. All on home Wi-Fi: mobile 0 either way, sockets 3 → 0.93. Direct-link bytes count as mobile data on cellular.
- **Rejected**: the hub re-signing members' events with their derivable author keys (smaller uplink, but "re-signing"); all-to-all beats (twice the bytes; members beat only their hub once one stands); hub in sentinel (needs the full radio); deferring bulk work on cellular (would change cellular behaviour).
- Logic: `packages/p2p/src/hub.ts`, `router.ts`, `transport/nostr.ts`, `protocol.ts`, `packages/shared/src/location/linkBoost.ts`; wiring: `apps/mobile/src/core/linkBoost.ts`, `network.ts`, `crews.ts`, `engine.ts`, `outbox.ts`, `store.ts`, `app/settings/index.tsx`, i18n `set.homeWifi` / `set.groupHub`; sim `tools/replay/src/sim/group.ts`.

## D136 — Simulator ratchet ("worse in none") and per-relay replay cursors (2026-12-19)
- **Problem**: the owner asked for the app to get better in signalling, battery and mobile data and worse in none, but nothing checked "worse in none": each change was judged on the numbers its author looked at. Re-subscribes also replayed every relay from the caller's window (last online − 10 min, or 1 h), re-downloading what was already held.
- **Ratchet**: `pnpm sim:ratchet` (`tools/replay/src/cli/ratchet.ts`, in `pnpm verify` via `tools/sim-ratchet.sh`) runs 18 rows (drive/idle × p2p/relay/closed/sentinel, a relay outage, a mixed crew with old builds, the D135 group rows) × 3 seeds and compares ~20 metrics per row with `tools/replay/baseline.json`. Rates are pooled over seeds and judged against one sample + 2.8 σ binomial noise; byte metrics ±2 %; `--update` writes only when nothing is worse and moves only metrics better beyond their noise (no slow slide). Sim fidelity for it: per-frame network draws keyed by phone/relay/frame/time (dropping some frames no longer re-draws every later frame's luck), per-relay outage streams, a radio-tail wake-up meter (10 s RRC tail), keep-alive pings per held socket.
- **Replay cursors (chosen)**: per relay, the moment up to which the main subscription is known complete (a live event, created after the subscription began and ≥ 10 s in, arrived on it, or a copy of one held). A re-subscribe asks that relay from cursor − margin; margin = 60 s + the worst learned sender clock lag (min of receive − sent per member, re-learned hourly), capped at the old 10 min. No narrowing (the caller's window, as before) while any member has not been heard live or runs > 10 min behind; topics new since the cursor and relays without one keep the caller's window. Kept per crew across router restarts (`ReplayCursors` in `apps/mobile/src/core/network.ts`), in memory only. No protocol change: old builds see ordinary REQs.
- **Data (MODELLED, 8 phones, 3 seeds pooled, per phone)**: drive p2p 1823 → 1730 KB/h (−5 %), relay outage 1702 → 1628, mixed crew 4075 → 2826 (−31 %), PC relay 724 → 692, sentinel 1115 → 1070, idle sentinel 173 → 163; every other metric equal within noise.
- **Rejected — one rotating presence copy while streaming fast**: each fix to one relay of the two in turn (two copies for slow fixes) saved more (drive 1823 → 1543 KB/h, drive sentinel 1115 → 784, car 4 together 5733 → 3378) but added ~1 radio wake-up per hour per drive row (6.5 → 7.4): with a single copy, one lost frame leaves a 10 s gap in a 5 s stream, which outlasts the radio tail. Ungated (every fix) it also cost app-open freshness: idle p2p app-open misses (> 10 s) 3.5 → 10.3 per run, mean of 6 seeds. Withheld under "worse in none". What would reopen it: a phone measurement showing per-frame loss on relay WebSockets is far below the sim's 1 % (TCP does not drop single frames; relays may), or a receiver-side gap filler.
- **Rejected — subscribe to one primary relay**: a dead socket is noticed only after a 2 min ping + 20 s, and unacked durable broadcasts would lose their redundancy. **Rejected — skip keep-alives while traffic flows**: dead-socket detection gets slower (worse in signalling). **Rejected — loosening a ratchet tolerance or the sim's loss / radio tail to let a change through.**
- **Floors (not reducible without losing something)**: ~350–450 B of Nostr event overhead per event (id, pubkey, sig, tags, frame); keep-alives (2 min per socket, 4.5 min on the sentinel; nostr-tools pings); the 5 s fix cadence while driving with viewers (each fix is a new event); inbox kinds on every relay (SOS reachability); presence on the circle topic on every relay while a member's caps are unknown or old (mixed crews, sentinel receivers); the second presence-topic copy (above).
- Logic: `packages/p2p/src/transport/nostr.ts` (`ReplayCursors`, `REPLAY_CURSOR`), `router.ts` (lag learning); tests `packages/p2p/test/replayCursors.test.ts`, `dataSaving.test.ts` (fast-check: half-open sockets, outages, re-subscribes, a skewed sender clock); ratchet `tools/replay/src/cli/ratchet.ts`, `tools/replay/test/ratchet.test.ts`; wiring `apps/mobile/src/core/network.ts`.
- **Follow-up (2026-12-20): flaky skew property was the test, not the cursors.** The D136 property failed about 1 run in 3 (seed 1412234012, shrunk to: sender 61 s behind, one emote, no resubscribe). No cursor was involved: the receiver's first subscription used the test helper's 60 s window, and relays apply `since` to live events too, so the emote's `created_at` (start − 61 s, depending on the sub-second part of the clock) fell under the floor. The app never starts that tight (lastOnline − 600 s at least; catch-up 3600 s). The property now starts the receiver with the same 1 h window as its resubscribes (skew range unchanged, up to 15 min); `regression (seed 1412234012)` pins the case. 1500-run unpinned sweeps found no cursor counterexample. Known pre-D136 limit, unchanged: a sender more than 10 min behind can lose live events in the first minutes after a start with the 10 min window.

## D138 — Crew row presence cue replaces the dead "—" (2026-12-19)
- **Problem**: each crew member row read "<activity> · Seen X ago"; with an unknown activity the activity was a bare "—", a dead separator.
- **Chosen**: a pure `seenCue()` (`packages/shared/src/crew/seenCue.ts`, thresholds `SEEN_CUE`: live < 2 min, recent < 15 min, stale after) drives `apps/mobile/src/ui/crew/SeenCue.tsx`: a dot whose shape also encodes the level (filled / half / hollow ring, so not colour alone), plus an activity glyph (car, walk, bike) only while moving and not stale, then the age. Paused or ghost shows the ghost glyph and the paused label, never the age. Screen readers hear "name, state, age" (`crew.cueA11y`, en/fr/ru).
- **Refresh**: the crew screen's existing `useNow(30 s)` (built on `useActiveInterval`); the cue is `memo`, no per-row timer, no 1 Hz list re-render.
- **Rejected**: keeping the activity word in text (the glyph carries it; no extra copy); a per-row interval (N timers for one clock).
## D137 — Crew-level invites, invite permission, truthful join progress (2026-12-19)
- **Problem (owner report)**: an iPhone reinstalled through SideStore could not join an Android-created crew by code or QR: endless "Joining…". Only the device that created an invite could answer it, and the creator had to have the app open.
- **Root cause (proven in tests, not yet on a phone)**: the issuer's `handleJoin` swallowed every `acceptJoinRequest` error. Two of those errors fit a reinstall. (1) iOS keeps Keychain items after the app is deleted, so the reinstall came back with its old device id. With the old entry still in the log, the request threw "already a member". With the old entry removed ("we removed his old version"), it threw "removed device cannot be re-added", and every build enforces that in replay. Either way no reply was ever sent, and the joiner waited 10 minutes. (2) Contributing: invite listeners run only while the issuer's app is open (`crews.stop()` on a closed radio). The join handshake wire (`inviteChannel`, kind 1420, `t` topic) is byte-identical since 2026-11-24. D135/D136 changed only the circle transport, so they are not the cause.
- **Fixes**: every authentic request now gets an answer. A device that is already a member gets the current log re-sent (idempotent; covers retries, a second inviter, a reinstall that kept its id). A removed device, an expired invite or a spent invite gets a sealed refusal (`{refused, c}`; older joiners fail to parse it and time out as before). A Keychain identity is kept only when app storage has the `identityBound` marker or a profile or crews, so a reinstall starts as a new device (`apps/mobile/src/core/identityBinding.ts`). The join is truthful: sending, "sent to N of M relays" (8 s per-relay OK timeout; an AUTH-only or silent relay counts as not accepted), "waiting for an inviter to open CrewMap", answer received, refused with its reason, timeout. Each phase goes to the Diagnostics log. The wait also ends when the device mailbox adopts the crew.
- **Reinstall approval**: no automatic replacement. A name is not proof of identity, and re-adding a removed id is impossible on every build. Edit crew flags the older of two same-name members as "Old device?", and the owner removes it with one confirmed tap.
- **Permission model (chosen: reuse the wire role 'admin', plus an additive `scope: 'invite'` on the `role` op)**: every build since 2026-11-24 validates admin-signed adds. A new role value would make every older build's `replay` throw on the first add an inviter signs, wedging its whole log: the bug this task is about. New builds show such a member as "Inviter", and `CircleManager.isAdmin` hides remove and rename from them. **Limitation, stated**: the scope is a UI and client rule, not a replay rule. Replay must accept exactly what older builds accept, or logs fork by build, so a modified client could still use full admin rights. The owner alone promotes and demotes (owner-only `role` op, unchanged).
- **Crew-level invites**: the link's `b` is now a per-invite box key, not the issuer's device key. Old joiners only ever "seal to `b`", so the token shape and `v` are unchanged. The invite (secret plus box key pair) is signed by the creating inviter and sealed per recipient to every other owner/admin through the device mailbox (`invite-share`). It is checked on receipt: sender is a current owner/admin, signature, expiry, key pair, and the receiver is an inviter. A share also carries an empty one-part log chunk, because older mailboxes read any unknown message as a log chunk, so to them it is a no-op. Any online inviter answers. The first admit wins; two simultaneous admits fork the log and `mergeLogs` picks the same branch on every build, and both branches contain the joiner. A plain member never receives a secret, and its add op fails replay on every build. A removed or demoted inviter's adds fail replay too. Short codes resolve to the same link, whoever issued it. Rejected: a key derived from the secret alone, because every link holder could then read other joiners' requests.
- **Accepted**: two inviters who have not synced yet may each admit a different joiner with the same shared invite (both are trusted inviters; the log merges). Invite listeners close at expiry + 1 min.
- **Also fixed**: a leaving admin's remove op used to be followed by a rotation op signed by a device that was no longer a member, which replay rejects, so leaving silently never propagated. It now sends only the remove (`leaveAsAdmin`).
- Logic: `packages/p2p/src/crypto/invite.ts` (`acceptJoinRequest` answers, `signInviteShare`/`openInviteShare`), `crypto/circle.ts` (`scope`), `joinFlow.ts` (`runJoin`, `publishSealedCounted`), `mailbox.ts` (`shareInvite`). App: `apps/mobile/src/core/circle.ts`, `crews.ts`, `joinProgress.ts`, `crewRoles.ts`, `identityBinding.ts`, `app/join.tsx`, `app/onboarding.tsx`, `app/crew-edit/[id].tsx`, `ui/InviterBadge.tsx`. Tests: `packages/p2p/test/joinFlow.test.ts`, `crossVersion.test.ts` (frozen 2026-12-13 and 2026-11-24 era code plus wire fixtures), `apps/mobile/src/core/crewRoles.test.ts`. Matrix: `docs/P2P-COMPAT.md`.

## D139 — Ping crew alerts like Ring; an emote in chat is one bubble plus one effect; chat fluidity (2026-12-19)
- **Problem**: "Ping crew doesn't ping": the button only refreshed data (viewer-demand wake, membership resync, relay catch-up), so no crewmate was ever alerted, and the button gave no feedback. "Ring a crewmate" did work: a sealed, acked `where-ask` op sent with `sendTo` (urgent early wake for a peer that looks asleep, wake again on retry, the sentinel widens its radio on acked kinds). Emotes sent from the chat went out as two unrelated messages (a chat line and an emote packet with a random key): if only the chat copy arrived the receiver got a silent bubble and no effect; if only the emote arrived, no bubble. The chat showed a message only after the network send returned and jumped to the bottom on every new message, even while reading history.
- **Chosen — crew ping**: a new `where-ask` op `ping` (`packages/shared/src/companions/crewPing.ts`), sealed to each crewmate through the selected crew (`router.sendTo(..., via=[crewId])`), so it rides the same acked, wake-worthy path as Ring. Capability `crewPing` (cap bit 2^27): peers known not to have it get the data refresh only and are listed as "needs update"; the data refresh still runs for everyone. Receiver: drop when older than 10 min (relay catch-up), from the same sender within 30 s, muted (friend, ask or ride mute) or with "Allow crew pings" off (new setting, default on); otherwise one notification per sender on the HIGH `alerts` channel (short vibration, system sound; no DND bypass; iOS interruption level `active`, never time-sensitive), plus a haptic in the foreground. Driving follows the emote rules (`notifyMode('emote')`: silent while driving, never the 20 s ring). Actions "On my way" / "I'm here" send that emote back in one tap. Sender feedback (`CrewPingTracker`, `packages/p2p/src/crewPing.ts`): sent / delivered (acked) / waiting (relay holds it) / needs update / unreachable (no key, no crew can carry it, or retries exhausted), shown under the button and updated live as acks arrive. Sender gap: 30 s per crew for the alert (the data refresh runs on every tap). A crewmate whose build is unknown (hides location, so no presence) is still pinged; if it is an older build its ack counts as delivered although nothing was shown (accepted: the ack is real, and the build cannot be known).
- **Chosen — emote in chat**: one id for both copies (`packages/p2p/src/emoteChat.ts`). The chat message carries `em: 1`; the emote packet's key `k` is the chat message id and carries `th` (the crew thread, else 1:1). Receiver, whichever copy arrives first: the bubble goes in the chat store (dedup by id) and the effect goes through the emote pipeline (dedup by `sender:k`), so one bubble and one effect/notification per recipient, in either order or when only one arrives. Older senders (no `em`, random `k`) keep the old behaviour (silent bubble + the emote's own effect); older receivers ignore the new fields and get the same.
- **Chosen — chat fluidity**: local echo before the network (status `pending`, then sent / failed, delivered never downgraded; a pending row older than 45 s shows as failed with one-tap retry), auto-scroll only when within 120 px of the bottom, otherwise a "new messages" pill; memoised rows; haptic on send.
- **Rejected**: a new router kind (router.ts belongs to the transport work and `where-ask` already has the right ack/TTL/wake class); reusing the 20 s ring for pings (too loud for "where is everyone"); `sosAlarm`/time-sensitive delivery (would bypass Do Not Disturb); counting "handed to a router" as reached (a relay may never deliver it).
- Logic: `packages/shared/src/companions/crewPing.ts`, `packages/p2p/src/crewPing.ts`, `packages/p2p/src/emoteChat.ts`, `packages/p2p/src/chat.ts`, `packages/p2p/src/protocol.ts`; wiring: `apps/mobile/src/core/crewPing.ts`, `chat.ts`, `emotes.ts`, `engine.ts`, `notify.ts`, `notifRoutes.ts`, `store.ts`, `app/crew.tsx`, `app/chat/[id].tsx`, `app/settings/audio.tsx`, `app/_layout.tsx`, i18n `ping.*`, `chat.newMsgs`, `set.allowCrewPing`.
## D140 — Live crewmate destination: the route follows a friend who moves (2026-12-19)
- **Problem**: navigating to a crewmate routed to where they were when I tapped "Directions". If they left home for the store while I drove, I arrived at an empty house.
- **Chosen**: a crewmate destination (friend sheet, locate pill, search hit: `/route?friend=<id>`) shows a **Live** chip on the route preview, on by default; fixed places never show it. During guidance the ETA row carries a chip with the friend's name and the age of their position; tapping it turns Live on or off. One pure controller, `LiveDestination` (`packages/shared/src/navigation/liveDest.ts`, tunables `LIVE_DEST`), decides; `Navigator` (`apps/mobile/src/core/nav.ts`) only does the Directions call and the swap.
- **When a move re-routes**: displacement is measured from the anchor (the position the current route ends at), never from the previous sample, so jitter cannot accumulate. Threshold = max(precision floor, min(2 km, max(0.1 × remaining distance, 2 × their accuracy))); floors 150 m precise, 1.5 km approximate, 15 km city. Hysteresis: a move must be confirmed by 2 distinct presence updates or persist 30 s, and is forgotten when they come back within 0.6 × the threshold. No re-route when the new position is within the arrival radius of me, or within the threshold of the route end.
- **Directions budget (Mapbox free tier, D60)**: at most one live request per max(60 s, remaining m / 100 s) capped at 5 min (≤ 6 km: once a minute; 30 km: every 5 min), × 2 when the daily budget is lean, none when it is off; at most 20 live requests per navigation; a failed request waits the interval × 2^failures. Off-route reroutes count as a call for the interval. A chase of a friend driving away for 30 min costs ≤ 30 calls (≈ 1 % of a phone's daily soft cap of 150); a typical "they went to the store" costs 1.
- **Swap**: the old route keeps guiding until the new one is ready; the swap (route + destination) is one store update. No request and no swap while the next maneuver is within 200 m; a route held across a maneuver is dropped unless my current fix is still within 30 m of it (or older than 90 s), and asked again within the budget. One cue: "Destination moved: <name>. N min later/sooner" (spoken as guidance, muted with the voice settings) and a short pill, not shown near a maneuver.
- **Stale and privacy**: only what their presence gives me (lat, lng, precision, accuracy, fix/seen time); no extrapolation from speed or heading. Approximate or city presence routes to an area and says so ("Approximate area"); no friend-based arrival for areas. Paused, ghost, gone or older than 5 min: keep guiding to the last known position, the chip shows the age in the warning colour and never "live".
- **Arrival**: with a fresh precise position, arrived when within 50 m + min(their accuracy, 50 m) of their CURRENT position below 15 km/h, which also covers them driving to me (mutual approach). Arriving at the old route end while their fresh position is beyond the move threshold does not end navigation; the next live request routes on.
- **Rejected**: re-routing on every presence update (route flapping, ~1 call per 5 s); routing to a speed/heading-extrapolated point (infers more than they share); a new Directions call per presence for ETA only (budget); building it into `RouteProgress` (fixed-route class, used by replay and offline nav).
- Logic: `packages/shared/src/navigation/liveDest.ts`, test `packages/shared/test/liveDest.test.ts`, replay `tools/replay/test/liveDest.test.ts`; wiring `apps/mobile/src/core/nav.ts`, `core/store.ts` (`NavSession.live`), `app/route.tsx`, `app/friend/[id].tsx`, `app/search.tsx`, `ui/home/LocatePill.tsx`, `ui/nav/LiveDest.tsx`, `app/index.tsx`; i18n `nav.live*`.

## D141 — Crew music: player app + pinned playlist, keyless song search for guests (2026-12-19)
- **Player app**: the player picks Spotify, Apple Music, YouTube Music, Deezer, Amazon Music, TIDAL, SoundCloud or Pandora (or Automatic) on the music screen; the choice and the pinned playlist ride in the sealed `state` snapshot (optional `app`, `pl`), so the crew sees which app and playlist are active. Older builds ignore the extra fields.
- **Playlists**: Android lists the chosen app's playlists from its MediaBrowserService (`platform.media.browse`, root + one folder level, filterable), pins one, and starts it with `playItem`. Any app on both platforms: paste a playlist share link; Spotify titles/art come from the keyless, documented oEmbed endpoint (https://developer.spotify.com/documentation/embeds/reference/oembed), Apple Music and SoundCloud titles from the link slug, others ask nothing more (title "Playlist"). One tap opens the link in the app. Pin is stored locally (`kv music.pin`), never a token.
- **Guest search**: guests search the iTunes Search API (keyless, ~20 calls/min per client, https://performance-partners.apple.com/search-api), debounced 600 ms, no app or subscription needed. A hit carries a provider-neutral `TrackRef` (album, length, https art, `ids.am` Apple catalog id) in the existing sealed `add` op, optional and validated (`parseTrackRef`); older hosts keep title/artist. The player's phone resolves at play time (`resolvePlay`): Apple Music opens the exact song link; every other app plays by title + artist search (Android `MEDIA_PLAY_FROM_SEARCH`/session, iOS URL schemes; apps without a documented search URL open and the player picks). No match = the existing "no player" line; the host can skip.
- **Robustness**: duplicate songs (normalized title + artist, pending or playing) are refused (`dup`, "Already queued"); round-robin and per-person limits unchanged; foreground resync (guests re-join, host re-sends after 60 s) for peers suspended while locked; protocol stays `v: 1` (additive fields), so Android/iOS mixes interoperate.
- **Limits (not built, cheapest fix)**:
  - Spotify Web API (playlists/search for the player): new apps are on the Personal tier, the app owner needs Spotify Premium and at most 5 other users added by hand in the dashboard's User Management (https://developer.spotify.com/documentation/web-api/concepts/access-tiers). Fine for a small crew but needs the owner to register an app (free) and allow-list each player; PKCE needs no secret. Not built: owner action first.
  - Deezer public API: its official page could not confirm keyless use, limits or artwork terms (https://developers.deezer.com/api), so it is not used.
  - iOS: no API lists other apps' playlists; Apple Music library playlists need a native `MPMediaLibrary` module and Apple Music auto-next needs `systemMusicPlayer` notifications (IOS-PARITY §2): both need a Swift module (no cost, a Mac build). Until then iOS players pin by link and tap Next.
  - YouTube Music, Amazon Music, TIDAL, Pandora have no public playlist API usable without a partner agreement: link pinning only.
  - ISRC matching: iTunes Search does not return ISRC; MusicBrainz could, but adds a second rate-limited service (1 call/s) for little gain over title+artist search. Rejected for now.
  - Nothing here costs money.
- Code: `packages/shared/src/music/catalog.ts`, `ops.ts`, `queue.ts`, `session.ts`; app `apps/mobile/src/core/musicQueue.ts`, `apps/mobile/src/app/music.tsx`; iOS `packages/platform/src/media/ios.ts` + `LSApplicationQueriesSchemes`.

## D147 — iOS Info.plist: local network and Apple Music purpose strings (2026-12-19)
- `app.config.ts` `ios.infoPlist` gains `NSLocalNetworkUsageDescription` (D135 LAN warm links) and `NSAppleMusicUsageDescription` (crew queue playback). Without them iOS may block LAN candidates or refuse the music permission.
- Plain English only, like the other plist strings (the config has no InfoPlist.strings localisation; adding fr/ru needs a config plugin, deferred).
- `NSBonjourServices` not added: the p2p transport uses WebRTC ICE (mDNS candidates are handled by the OS), no Bonjour browsing of our own.
- Code: `apps/mobile/app.config.ts`. Kind: config-only (no shared logic, no app wiring): `tools/done-check.mjs` passes a decision with this word in its entry only when every file it changed is a config file (`app.config.ts`, plugins, workflows).
## D143 — Map chip says when most relays are down; Diagnostics shows relay health in every build (2026-12-19)
- **Problem**: the map chip only appeared when every relay socket was down, so with most relays down delivery was slower and less reliable while the map looked healthy. Relay health on Diagnostics existed only in dev builds.
- **Chosen**: a `degraded` chip state ("Some relays down") when at least two relays are known, at least one is up, fewer than half are up, and that has held for 30 s (`DEGRADED_AFTER_MS`), so a reconnect blip never shows it. Precedence: offline, reconnecting (none up), queued (a count the user can act on), degraded. The grace clock is `trackDegraded` (shared, pure); the chip polls every 3 s and re-renders each poll only while the relays are thin. Diagnostics (release too) lists up/total, queued count and each relay up or down, polled every 3 s while focused; the error-log Share stays. Relay URLs are public relay addresses, not personal data.
- **Rejected**: a threshold on any single relay down (one flaky relay of five is normal); an alert or notification (the chip is the calm signal).
- Code: `packages/shared/src/shell/index.ts`, `apps/mobile/src/ui/shell/SyncChip.tsx`, `apps/mobile/src/app/settings/diagnostics.tsx`, `core/network.ts`, `core/crews.ts`; i18n `sync.degraded`, `diag.relays`, `diag.queued`.
## D145 — Trip score explained, passenger trips labelled (2026-12-19)
- Tapping the trip score opens a sheet: starts at 100, each event adds penalty points (per type, from `scoreRules()`), past `exposureKm` each event counts for less, then this trip's events with their points. The numbers come from `DRIVING_THRESHOLDS.score` through `scoreRules`/`eventPenalty`, the same config `tripScore` uses, so the copy cannot drift from the maths. Kinds worth 0 (late night, crash) are not listed.
- Event rows show their points (`−n pts`).
- Passenger trips show "Passenger" in place of the empty ring; the passenger switch shows a 2.5 s toast saying whether the trip is now scored.
- Stats: the clean-trip streak is always a tile in the grid (was beside the score ring when a score existed, a tile otherwise).
- Code: `packages/shared/src/driving/score.ts`, `apps/mobile/src/app/trips/[id].tsx`, `apps/mobile/src/app/stats/index.tsx`.

## D144 — Retention keeps lifetime totals and earned badges (2026-12-19)
- **Problem**: the retention purge (`purgeOlderThan`, default 30 days) deletes trips, walks, visits and history, and every stat is recomputed from the rows still stored, so a short retention silently shrank the "All" totals, the badges and the score average. The privacy screen did not say what the purge deletes, and Restore stayed disabled with no hint below 40 key characters.
- **Chosen**: one `lifetime` row (new migration, own table, JSON) holding counters only: drives, km, drive time, scored km and score × km, top speed, longest drive, event counts, walks, walked km and time, the two badge counters that need history (drives ≥ 95, late-night drives), earned badge ids with the date first seen, and `before`, the purge cutoff it covers. No coordinates, no ids, no route data, no place names.
- **Fold**: inside the purge transaction, only when the purge removes trips, walks or visits: badges earned so far (computed with the lifetime) are recorded first, then the trips and walks about to be deleted are added to the counters, then the rows are deleted, then the row is written. One transaction, so a crash leaves either both or neither. Raw rows are still deleted exactly as before.
- **Read**: `computeStats(…, 'all')` and `aggregateFor(…, 'all')` add the lifetime to the live rows. The two sets are disjoint (a row is folded only in the transaction that deletes it), so nothing is counted twice. Week and month never use it (retention is ≥ 7 days and those periods are within the live rows, except month with 7-day retention, which stays as stored). Badges in "All" = computed ∪ recorded.
- **Backup**: the encrypted backup carries the lifetime row. Restore keeps whichever lifetime has the later `before` (badges merged, earliest date kept) and skips backup trips and walks that ended before it, since they are already counted.
- **Account deletion** wipes the table with the rest.
- **Privacy screen**: one caption under the retention choice says what goes and what stays; choosing a shorter period than the current one asks first. Restore with a short key shows one line saying the key is incomplete.
- **Not kept**: distinct places and cities (would need place keys or names); the streaks (by definition recent); the score trend (weekly, recent).
- Code: `packages/shared/src/stats/lifetime.ts`, `core.ts`, `aggregate.ts`; `apps/mobile/src/core/db.ts`, `core/engine.ts`, `ui/screens-common/useStatsData.ts`, `app/settings/privacy.tsx`; test `packages/shared/test/lifetime.test.ts`; i18n `set.retention*`, `set.restoreShort`.

## D142 — Friend alerts survive a drive, collapse per place, open the place; quiet hours (2026-12-19)
- **Held, not dropped**: while I drive with CrewMap in the background (no nav, Free-Drive or Co-Pilot), non-safety notifications (`notify`, `notifyAt`, and ones the system hands to the handler) go into a bounded queue (24 items, 3 h expiry, de-duplicated by identifier, else title+body) instead of being discarded. When the drive ends or the app comes to the foreground, one item is re-posted as it was (same identifier and tap target); several become one summary ("While you drove", first titles listed). A held `notifyAt` whose time is still ahead is rescheduled. SOS, crash and check-in stay immediate. Queue is in memory: a process kill mid-drive loses it (tracking keeps the process alive while driving).
- **Collapse**: arrival and leave alerts use one identifier per friend + place (`arr:<friend>:<place>`), so jitter or a leave replaces the earlier banner instead of stacking; "driving home" uses `drivehome:<friend>`.
- **Tap target**: arrival and departure open the place sheet (falls back to the friend when the place is not in my list); departure gets the arrival action category (Navigate).
- **Quiet hours** (off by default, 24 h start/end in 30 min steps, a window may wrap midnight, start = end means off): friend alerts (arrival, departure, moments, emotes, friend alerts, drive-along, music) are posted silent (tray only). Never SOS, ring, check-in, crash, chat or crew pings.
- **Silent is one rule**: `silent` maps to the quiet channel for every Android channel except SOS (channel sound wins over `sound:false` on Android 8+), and to `passive` + no sound on iOS; SOS ignores `silent` on both.
- Code: `packages/shared/src/notifQueue.ts`; app `apps/mobile/src/core/notify.ts`, `notifRoutes.ts`, `emotes.ts`, `arrivalChip.ts`, `app/_layout.tsx`, `app/settings/audio.tsx`.
## D146 — Friend markers: stale dim, low-battery glyph, ETA chip, last-known pin (2026-12-19)
- **Stale**: one constant `PRESENCE_STALE_MS` (5 min, shared with the friend sheet) on `presenceFreshAt` (fix time or a later still check-in). A friend in a stay (`staySince`, ≥ 10 min at one spot, last update < 12 h) is not dimmed: idle phones check in every 30–60 min by design (`IDLE_CADENCE`), so dimming them would grey the whole crew at night. Stale and not in a stay: the marker fades to 45 % and its chip shows "since HH:MM" (24 h) instead of the ETA; a stay shows "since HH:MM" of the stay start. Older than 12 h: the age ("2 d ago"). Never colour alone: fade plus text.
- **Battery**: a small battery glyph plus "N%" in the chip below 20 % (`MARKER_LOW_BAT_PCT`), not while charging.
- **Label**: name (with convoy place) truncates first; ETA / one-time countdown / since sit in their own fixed chip. The accessibility label reads name, ETA, battery and "last update HH:MM".
- **Last-known pin and privacy**: a quiet (stale) friend keeps a faded pin at the last position I received, at the precision I received, with no dead reckoning (speed/heading dropped while stale). Paused friends get NO pin: "paused" is the ghost marker, which is sent for ghost mode, a per-friend hidden override and trip-only sharing off a trip, and the presence book deletes the position on it (`PresenceBook.latest.delete`). Showing a cached pin there would undo the sender's choice, so the `!f.paused` filter stays.
- **Perf**: one 60 s tick in `FriendMarkers` (`useNow`, `useActiveInterval`); markers get primitive `stale`/`since` props so memoised bodies re-render only when they flip.
- Code: `packages/shared/src/location/presenceCadence.ts` (`markerState`), test `packages/shared/test/presenceCadence.test.ts`; app `apps/mobile/src/ui/map/CrewMapView.tsx`, `apps/mobile/src/ui/friend/FriendInfo.tsx`; i18n `map.since`, `map.markerA11y*`.

## D148 — Crew music v2: any guest queues from any catalog onto any player phone; Spotify PKCE for the player only (2026-12-20)
- **Goal**: every crewmate, with no Spotify or Apple Music app, account or subscription and in any number, queues songs onto the player's phone, whatever app and OS the player uses. Nothing needs the owner's developer setup except the optional Spotify tier (b) below.
- **Guests (keyless)**: search the iTunes Search catalog (D141) with the device storefront, "More" pages by raising `limit` (documented range 1-200; `offset` is not documented), an HTTP 403/429 backs off for 60 s with a "busy" line, offline shows its own line. Or paste a song link from Spotify, Apple Music, YouTube / YouTube Music, Deezer, SoundCloud, TIDAL or Amazon Music: the link gives the provider id offline (`parseSongLink`), and title/art come from documented keyless endpoints only: iTunes lookup by id (Apple), Spotify oEmbed (title + art, no artist field: https://developer.spotify.com/documentation/embeds/reference/oembed), YouTube oEmbed and SoundCloud oEmbed (title + author). The resolved title is then searched on iTunes so the guest taps the right artist; the queued song carries every id known (`ids.am/sp/yt/dz/sc/td/az`), additive inside the sealed `add`/`state` ops (`v: 1`, older builds drop unknown ids).
- **Player resolves at play time, best tier first; the tier shows as a small glyph on the row (accessibility label says it)**:
  1. `id`: exact id for the player's app (Apple Music store id checked against the player's own storefront with an iTunes lookup; Spotify `spotify:track:<id>` from a pasted link).
  2. `api`: Spotify Web API, only if the player is allow-listed in the owner's Spotify app and logged in with PKCE (no secret): search title + artist (limit 10, the Feb 2026 cap), pick with the matcher, start on the active device.
  3. `session`: Android media session `playFromUri` / `playFromSearch` via Notification Access (no login).
  4. `native`: iOS Apple Music via `MPMusicPlayerController.systemMusicPlayer` store-id queue (Swift module `CrewmapMusic`, Unverified: no Mac here).
  5. `open`: search deep link in the player's app plus a one-tap "Open" prompt.
  Matching (`matchScore`): titles normalised (remaster, feat., live, edit, version decorations dropped), artist containment either way, length within 7 s (tunables in `thresholds.ts`). Below the confidence bar the player sees up to 3 candidates and picks; a song is never played on a low score, and an Android session track that does not match the queued song marks the row "Different song?" with Retry / Skip (never auto-skipped). Resolutions are cached per player in memory for the session; iTunes-only resolutions (Apple ids) are kept in kv for 30 days; Spotify-derived ids are never persisted (Developer Terms IV.3.2, temporary caching only).
- **Playlists**: Spotify (tier b): `GET /me/playlists` (art, name, count), play by `context_uri`; playlist contents are never read (`/playlists/{id}/items` returns items only for the user's own playlists since Feb 2026 and dev-mode apps got 403 on the old path). Apple Music: link pin with the title from the link slug (no documented keyless endpoint gives Apple playlist art or counts: iTunes lookup covers catalog songs, not `pl.` playlists), library playlists with art and count from the Swift module when present. Art the crew sees: Spotify pins only (public oEmbed); library and Android media-browser art is a local file and stays on the player's phone. Any other app: share-link pin, Android media-browser list (D141). **Interleave**: crew songs first, then the playlist. Spotify API: a crew song starts with `POST /me/player/queue` + next while a playlist context plays (else `PUT /me/player/play`), and the following crew song is pushed into Spotify's queue when the current one has 25 s left (polled every 15 s, only while a Web API song plays), so Spotify chains them and resumes the playlist itself ("resumes"); a pushed song is shown locked (the API cannot remove queue items). iOS Apple Music native: `prepend` the store id (Unverified) so the playlist continues ("resumes"). Android media session and link players: the app's context is replaced, so when the crew queue drains the pinned playlist is started again from its start ("restarts"), and the UI says which.
- **Robustness**: the player's session (queue, rotation, guests) is saved in kv with the 3 h open TTL and restored on launch with a fresh snapshot (the app may be killed; text only, same data guests already hold). Provider app missing: the row offers the installed music apps. Duplicate, fair rotation and resync rules from D141 unchanged. The wire `up` list drops `url`, album and ids (guests show title, artist, art), `cur` keeps them for convoy matching: a 60-song snapshot stays under the 72 kB hub envelope.
- **Spotify terms found (fetched 2026-12-19/20)**:
  - Developer Terms (https://developer.spotify.com/terms, updated 2026-12-08): Annex II.3 "You must not embed client secrets in code distributed to end user devices or publish them in public repositories"; VI.1.3 credentials may not be disclosed; IV.2.1.3 no "making the Spotify Platform available to any person, except as expressly provided"; IV.3.2 no local caching beyond what performance strictly needs. So: no secret in the app, no shared proxy holding the secret (it would serve unauthenticated friends with the owner's credential), tokens only per user via PKCE.
  - Developer Policy (https://developer.spotify.com/policy, effective 2027-01-07): III.5 no product "integrated with streams or any other content from another service"; III.9 no transfer of data to another service; III.11 no replicating a core Spotify experience; IV.1 streaming only for subscribers. Mitigation: Web API results stay on the player's phone (never in the snapshot); guests see only iTunes/oEmbed data; tier (b) is optional. Residual risk: a crew queue resembles Spotify Jam (III.11); a takedown of the owner's dev app only removes tier (b).
  - Access tiers (https://developer.spotify.com/documentation/web-api/concepts/access-tiers): Personal = owner + up to 5 users added by hand, owner needs Premium; Business needs a registered, verified business. So tier (b) can never serve "any number of users"; tiers (a), (c), (d), (e) carry that goal.
  - Feb 2026 changelog (https://developer.spotify.com/documentation/web-api/references/changes/february-2026): `/playlists/{id}/tracks` removed, search `limit` max 10, player endpoints kept, `user.product` removed (Premium cannot be checked; a 403 `PREMIUM_REQUIRED` on play is shown as such).
  - Redirect URIs (https://developer.spotify.com/documentation/web-api/concepts/redirect_uri): custom schemes allowed for mobile apps; "don't reuse one your app handles for other purposes" is advice: we use the variant scheme with a dedicated path (`crewmap://spotify-auth`, dev `crewmapdev://spotify-auth`) so dev and preview never collide (L16).
- **PKCE**: verifier from `randombytes_buf` (libsodium); the S256 challenge needs SHA-256, which the libsodium JS bindings lack, so the platform layer adds an optional `sha256` (Android `MessageDigest`, iOS CryptoKit; system primitives, nothing hand-rolled). Without it the Spotify login row is hidden. Verifier + `state` sit in secure key storage while the browser is open; `state` is checked on return; refresh is single-flight; a 403 on the first call (not allow-listed) drops the tokens. Scopes: `user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative`. Client id from `.env` `SPOTIFY_CLIENT_ID` via `app.config` `extra` (public; no secret anywhere).
- **What leaves the phone**: song searches go to Apple (`itunes.apple.com` search/lookup); pasted links go to Spotify / YouTube / SoundCloud oEmbed; a logged-in Spotify player sends searches and playback commands to `api.spotify.com`. Nothing goes to a server of ours. Queue contents travel sealed between crewmates only.
- **Known limits (device checks)**: Apple Music `prepend` of a store id may load after an immediate skip (could skip to the old next song); an Android app may accept `playFromUri` and ignore it (no search fallback then: the "Different song?" / tap-Next path covers it); Spotify queue + next plays the user's own manually queued tracks first; a Spotify-derived match needs the artist (no artist = the leader picks).
- **Costs**: none. Spotify Personal tier is free but the owner needs Premium (already has it for the dev app); iTunes Search and oEmbed are free and keyless.
- **Drive drawer** (the in-app mini player): "Queue for crew" reads pasted links the same way and adds catalog ids only on a sure match; when the player must act (pick, open, different song) the drawer shows one button, so the queue never stalls unseen. CI builds read `SPOTIFY_CLIENT_ID` from a repo variable (L12).
- Code: `packages/shared/src/music/{catalog,links,match,resolve,spotify,thresholds}.ts`; `packages/platform/src/media/*`, `packages/platform/ios/CrewmapMusicModule.swift`, Android `MediaBridge.kt`; app `apps/mobile/src/core/musicQueue.ts`, `apps/mobile/src/core/spotify.ts`, `apps/mobile/src/app/music.tsx`, `apps/mobile/src/app/spotify-auth.tsx`.

## D149 — Crew music needs no API, account or key; Spotify login removed (2026-12-20)
- **Owner request**: "no api bs needed". No developer account, client id, login or key may be needed for any music feature, for any number of users. The D148 Spotify PKCE tier (`api`) is **removed on the owner's request**: `apps/mobile/src/core/spotify.ts`, `app/spotify-auth.tsx`, `packages/shared/src/music/spotify.ts`, the platform `sha256B64Url` (Android `MessageDigest`, iOS CryptoKit), the `spotifyClientId` config extra, `.env.example` and the CI `SPOTIFY_CLIENT_ID` variable are gone, with their tests. Nothing prompts for a login. D148's Spotify-terms notes stay as history only.
- **Player (leader)**: picks the music app (Spotify, Apple Music, YouTube Music, Deezer, Amazon Music, TIDAL, SoundCloud, Pandora or Automatic) and opens it from the music screen with "Open in {app}" (Android: plain app launch, never the nav overlay; iOS: the app's URL scheme). Playlists: Android media browser of that app, iOS Apple Music library (Swift module), or any app by pasted share link (Spotify title/art from keyless oEmbed).
- **Guests**: paste a song link from any service or search the keyless iTunes catalog (both on the add card, unchanged from D148).
- **Play on the leader's phone** (`planPlay`, best first): Apple Music system player by store id (iOS) → exact link/URI for the leader's app (`spotify:track:` from a pasted Spotify link, Apple song link, Deezer track, ...) → Android media session / `MEDIA_PLAY_FROM_SEARCH` by title + artist → the app's search page with a one-tap "Open in {app}". A song known only by title (link gave no artist) is first matched in the iTunes catalog; a sure match fills title, artist and Apple id, an unsure one shows the leader up to 3 candidates (the D148 picker, now fed by iTunes, no Spotify). Push-ahead remains for Apple Music `prepend` only.
- **Lost vs D148**: Spotify account playlists list (use a pasted Spotify playlist link, or Android's media browser of the Spotify app), Spotify-queue push-ahead and end detection through the Web API (Android media session covers end detection; iOS Spotify needs Next).
- Code: `packages/shared/src/music/resolve.ts`, `apps/mobile/src/core/musicQueue.ts` (`openPlayer`, `catalogResolve`), `apps/mobile/src/app/music.tsx`, `packages/platform/src/media/ios.ts` (`openSplit`).
### D136 follow-up — live circle events from a sender with a slow clock (2026-12-20)
- Bug: relays apply `since` to live events by the sender's `created_at`; the app starts with `lastOnline - 600`, so a sender >10 min behind lost live events until a resubscribe.
- Fix: `NostrCarrier.subscribe` adds, next to each main (cursor or plain) REQ, a second one: `limit: 0` (no stored events) with `since = now - LIVE_SKEW_S` (6 h), `until` = that REQ's `since` - 1. It is disjoint from the main REQ, so no duplicate download, and it never replays history. It is sent only on the crew's first subscribe (member clocks not yet measured) or when a measured member lag (`ReplayCursors.worstLagS`) exceeds the window: an unconditional one cost 3-15 ratchet rows mobile data. Skew beyond 6 h, and events a skewed sender stored before we started, are still missed. Test: `packages/p2p/test/nostrSkew.test.ts`.

## D156 — Slim ONNX Runtime and taught street names for the Supertonic voice (2026-12-21)
- **Owner request**: shrink the engine that serves only the optional voice pack; let the GPU's big model teach the small one to say street names in English, French and Russian; quantise with careful rounding.
- **Engine (Android)**: ONNX Runtime 1.32.0 built by us with only the operators the packs use: **36.3 MB → 9.85 MB** in the APK (stored uncompressed, so the release APK goes from 134.5 to about 108 MB). `tools/voice/ort/required_ops.py` lists the operators from the models, before and after every graph optimisation level; `build-android.sh` builds; `pack-aar.py` refuses an engine built from another list; `test-engine.sh` runs real packs through the same object files on emulated ARM CPUs.
  - Not a minimal (`.ort` only) build, which would be a few MB smaller: packs already on phones are `.onnx` and must keep working. Exceptions stay, so a broken pack is a JS error, not a crash.
  - No XNNPACK, NNAPI or WebGPU. ORT itself warns that XNNPACK's thread pool fights its own at more than one thread, and XNNPACK refuses this voice's convolutions (unknown length). Speed on a phone is **not measured** yet.
  - No KleidiAI: with it, the INT8 text encoder and duration predictor answered 40-48 % off on an emulated CPU with SME (correct on cortex-a53/a76 and neoverse-n2, and everywhere without KleidiAI). Fault of qemu or of KleidiAI: unknown. The official engine shipped until now takes that path on the newest phones.
  - **Telemetry**: `onnxruntime-react-native` asks for `onnxruntime-android:latest.integration`, a floating version. It had moved to 1.32.0, which has Microsoft telemetry compiled in and on by default (their `docs/Privacy.md`). Its Java uploader is not in our APK, so we have no sign that anything was sent. Ours is compiled without it; emulator ABIs use a pinned 1.24.3.
- **Teacher**: Qwen3-TTS-12Hz-1.7B-Base (Apache-2.0). On 48 unseen names per language its phoneme error was 2.7 / 4.7 / 4.7 % (en/fr/ru) against 4.7 / 10.1 / 5.7 % for the full-precision student. VoxCPM2 (Apache-2.0) was several times slower on this GPU and was not scored. The prompt voice is a stock Supertonic voice: no person's recording is used.
- **Judges**: wav2vec2-lv-60-espeak-cv-ft (Apache-2.0) reads phonemes for teaching; whisper-large-v3 (Apache-2.0) is the test judge only; ECAPA (Apache-2.0) measures the speaker; espeak-ng (GPL-3.0) spells phonemes offline. None of them ships.
- **Names**: OpenStreetMap (ODbL, © OpenStreetMap contributors), 19 cities, street names only. Test and dev names are split off by the core of the name, so "Boulevard X" cannot teach "Rue X".
- **How the student learns**: the published ONNX graphs run in PyTorch node by node (max difference 3e-5) and trained weights go back into the same graph. The unchanged voice says each line several ways and the teacher's phonemes pick the best take; the student (text encoder and duration predictor only) learns to reach that take from the text as displayed. For French names in English lines, the takes use the French text embeddings for the name's letters only. The speaker stays the same because every target is the voice itself.
  - Rejected on evidence: `<fr>` tags inside an `<en>` line (whole line garbled); back-propagating a phoneme score through all five flow steps (gradient ill-conditioned, loss rose; in bf16 it pointed the wrong way, cosine -0.2).
- **Result (2026-12-22): no new pack is released yet.** The taught voice reads unseen street names clearly better, but no candidate proved that ordinary guidance stays as good, so `voicePackList.ts` still lists only the published pack and the app behaves as before.
  - Names (whisper-large-v3, phoneme error, 300-450 lines per language), today -> 79 MB pack: English voice 11.0 -> 6.1 %, French 12.8 -> 8.3 %, Russian 13.5 -> 11.6 % (Russian names themselves 5.5 -> 5.8 %: no gain; the gain is in French and English names).
  - Using the taught encoder for every line (70 and 100 MB packs) harms ordinary guidance: word errors English 2.4 -> 4.3 %, Russian 9.5 -> 14.8 % (70 MB, 185 lines each, Parakeet). Cause: it was taught only on lines with names. The first gate missed it: 25 lines and a rule that looked for proof of harm. The gate now wants proof of no harm from two judges.
  - Two-encoder packs (79 MB, 109 MB: `nameEncoder`, taught encoder only for lines with a street name) leave a small, uncertain rest: English 1.7 -> 2.2 / 2.0 %, French 4.9 -> 5.5 / 5.6 %, Russian 17.8 -> 19.1 / 18.9 % (453 lines each, Parakeet; every 95 % interval includes zero). It is the same at 4 and 8 bits, so the bits are not the cause; the cause is not known.
  - Speaker: 0.80-0.86 against the same voice in the same language, unchanged except English lines with French names (0.815 -> 0.78; another voice scores 0.14-0.26). The earlier English-only reference mostly measured the language.
  - Next: teach again with ordinary guidance in the mix (about 1-2 h of GPU), then one encoder may be enough.
- **Licence**: Supertonic-3 weights are OpenRAIL-M, not MIT as noted before. The trained pack is a derivative: it must carry the licence and its use restrictions.

## D150 — 3D kit remake (characters and rides), new kit runtime, sharp map sprites (2026-12-22)
- **Owner request**: remake every body part and ride at the quality of a finished product (Bitmoji as the bar, own designs), no pixelly sprites on the map, and "just make sure it would run super smooth on a OnePlus 8" (this replaces the earlier size and triangle limits). Look approved on a slice in two rounds.
- **Modelling**: `tools/blender/kit2/` sculpts with signed-distance fields in headless Blender (numpy + the bundled OpenVDB), reduces to a triangle budget and takes shading normals from the field. Occlusion, iris, lips, denim wash and tartan are vertex colours; no textures, no third-party assets, no AI mesh generator. All 151 parts keep their ids and colour slots. `detail.json` is the one switch for triangle counts.
- **Files**: one small file per part, cut and body (329 files, 32 MB, about 23 MB compressed in the APK) instead of two GLBs. A character reads only the 7-11 files it wears. `partFile.ts` maps typed arrays onto the bytes; no glTF loader, no per-vertex JavaScript.
- **Drawing**: one shader (`shader.ts`) holds rig, bends, colours, light and finishes. A part is one draw call: 7-11 per character, two or three more for a ride (was 23-46). Recolouring only changes uniforms. Skirts turn with the mean of both legs. Hands and feet reach controls by two-bone reach at build time.
- **Baking**: one GL context for all friends (closed after 15 s idle; the last model is freed only after the next is drawn, so shaders are not recompiled per bake), cells drawn in 4 ms slices, the first sprite is a 16-cell idle sheet, walk and pose sheets only when needed. Cells follow the screen density (`cellFor`: 192 / 272 px at the phone's 2.55), ride sheets are 4x4, edges use 2.25x2.25 samples with an overlapping filter.
- **Envelope, OnePlus 8 (Snapdragon 865, 90 Hz, 2.55x), measured with the approved slice** (`crewmapdev://dev/bench`, production JS): idle sheet 230-310 ms (692 the first time), ride 290-380, walk 590-625 (old kit 1,865); UI thread worst gap 11.2 ms, 0 late frames; GPU 3-16 ms per sheet for 290k-2.3M triangles; PNG encoding 120-300 ms is the largest cost. Texture memory: 2.3 MB idle, 4.5 ride, 6.8 walk, so 20 friends hold 45-90 MB.
- **Budgets from that** (tests in `avatar-assets.test.ts`): per part up to 24k triangles, 40k per ride; the heaviest file of every slot together at most 2 MB, a ride 0.7 MB. The full set is 1.5-2.5x the slice's triangles per character: estimated unchanged frame rate, a few ms more reading and upload per bake (not measured yet).
- **No look-alike marks** (checked by eye on close-ups of all 15 rides, tops, bottoms, shoes and hats, 2026-12-22; not a legal opinion): changed the van (was a round badge on a V front with a split screen; now one panoramic screen, tall lamps, timber grille, paint that dives to the rear, no badge), the hatchback lamps, the SUV grille and lamps, the high-tops (star patch and rubber toe removed, ankle strap instead), the clogs (round holes to three slots) and the sneakers (two side stripes to one saddle band). Nothing carries a logo, badge or lettering except the plain star on the tee and the 10 on the jersey. New parts get the same check.
- **Hats and big hair in closed vehicles**: roofs are open over the driver, drivers sit nearer the middle, and the asset build measures the free room round the skull (`room` in the manifest). `kit.ts` squeezes only what reaches past the bare head to that room; the face never moves. Party hats sit on the measured height of each hair style; tops are drawn in under overalls.
- **Make-up** (blush, freckles, scar, face paint) is a fine sheet over the skin with per-vertex opacity (4th position component), so edges are soft at any size.
- **Old tooling removed**: `build_assets.py`, `optimize.mjs`, the Blender previews and `icon.py` (the app icon stays as rendered). `tools/blender/webpreview` renders the app's own kit and baker code in headless Chrome and replaces them.
## D151 — Invariant audit: ghost, sharing layers, document parts, membership forks (2026-12-21)
- **Why**: the owner asked for every implicit invariant to be proven or broken, looking first at the lightly reviewed commits 35ca416..a99145f. Results and counterexamples: `docs/INVARIANTS.md` (second pass); bugs: `docs/BUG-PROPERTIES.md`.
- **Presence**: one publish hands over everything before it waits for any relay, so nothing planned under old settings follows a ghost switch. "Paused" counts as told only if a relay or direct link took it (`Router.broadcastReach` / `sendToReach`). Friends order pause and position by fix time and send time together. The offline trail is no longer sent.
- **Sharing**: the crew's trips-only survives a narrower All Friends plus a narrower friend setting; a drive-along "yes" does not survive a narrower location set above it. Both only narrow what is sent.
- **Document sync**: differences and local edits are split into Yjs updates of at most 34 KB (`splitUpdate`); older builds apply them. Rejected: a new "part" message (older builds could not read it).
- **Backlog order**: the stored part of a relay's answer is held until its end (at most 400 ms) and handled oldest first. Live messages are not delayed.
- **Membership**: after losing a fork, an admin's phone signs its own lost removal, admission, role or rename again (`reissueLost`); the wire format and `replay` are unchanged. The owner's phone changes the key as soon as it sees that an admin left. A crew this phone left is not adopted again from mailed logs, only by a new join. Rejected: changing `replay` or the fork rule (ML1, ML4): older builds would keep a different crew; left to the owner.

## D153 — A fast presence stream is heard on one relay, the others stand by (2026-12-21)
- **Why**: after D136 the largest waste was the second copy of every live fix (MODELLED: 2,176 of 5,733 KB/h with four people in a car). D136 rejected sending one copy because one lost frame then left a gap longer than the radio stays awake; it named a receiver-side gap filler as what would reopen it.
- **Chosen**: senders still write each fix to two relays. The receiver starts on every relay as before. Once a friend's fixes come at most 7 s apart, and a minute later (a 45 s wake window never pays for it), it listens for that friend on the first relay only. No fix for 7.5 s, or a sharing tier missing for 2 s, and it asks the second relay from the last fix held, then the rest; those keep serving the friend until the stream runs again. Friends with slow presence keep every relay: nobody would notice a lost fix there. `packages/p2p/src/transport/presenceLive.ts`, tunables `PRESENCE_LIVE`, tests `packages/p2p/test/presenceLive.test.ts`.
- **Safeguards from three reviews**: only the sealed sender and time count (a relay can put anything on the outside); nothing moves while a relay that was up is down (the pool never repeats a subscription opened on a dead relay); new subscriptions reach back by the measured clock lag and overlap the old one by 5 s; a stream that breaks early must run longer before it is trusted again.
- **Data (MODELLED, 3 seeds, per phone)**: drive p2p 1,730 → 1,570 KB/h (−9 %), sentinel drive 1,070 → 872 (−18 %), car of four without a hub 5,733 → 4,199 (−27 %); no ratchet metric worse, staleness and radio wake-ups equal.
- **Left**: the other duplicates are inbox messages on every relay (kept: SOS reachability) and replays while a crew's builds are unknown.

## D155 — Sealed relay events are checked by hash; friends' relay keys are remembered; smaller bundle (2026-12-21)
- **Why**: nostr-tools checks a Schnorr signature in plain JavaScript for every event that arrives, and opening the presence stream worked out several secp256k1 keys per friend each time. Both run on the phone's JS thread, which has no JIT.
- **Chosen**: for our own kinds (1420, 21420) only the id is checked against the content's hash (`acceptEvent`). Their payload is a sealed envelope or box whose sender libsodium proves, so the outer signature adds nothing; the hash still stops a relay from hiding a real event behind a fake with its id. All other kinds keep the full check. Relays still require and check our signatures, so sending is unchanged. Friends' author keys are kept in memory and in kv `authorKeys.v1` (`AuthorKeys`; the phone holds the epoch keys they derive from).
- **Measured on the PC (Node, with JIT)**: 2.1 → 0.01 ms per received event; reopening the presence stream for 7 friends 48 → 0.5 ms. Not measured on a phone.
- **Bundle**: Metro leaves out the CSS parser that the QR component's logo support pulls in and zod's message languages: 10,086,076 → 9,437,128 B of Hermes bytecode (−6.4 %, measured with `expo export --platform android --source-maps`).
## D152 — Calmer UI: menu, map layers, invite and settings regrouped (2026-12-21)
- **Owner request**: "review the UI, settings and everything else and clean it all up to feel less cluttered without losing any features."
- **Proof that nothing was lost**: `docs/UI-INVENTORY.md` lists every feature and setting with its place before and after. `tools/ui-inventory.mjs` fails when a listed control is not in the file named there (runs in `pnpm test:tools`).
- **Map**: the five unlabelled side buttons and the gear became two buttons and an avatar. The avatar opens `/menu` (look, stats, drives, places, memories, ghost mode, drive together, settings). The layers button opens `/layers`: explore, stations and cameras, rain, map look. Crew stays one tap because SOS is held there. Silent SOS stays on the map.
- **Settings**: one topic per page. Sharing (ghost mode, every crew's level, low-battery pings) stays on the first page. Language, voice and map look are no longer in two places. Home Wi-Fi, shared connection, instant wake, map key and diagnostics sit under Advanced. No default or stored key changed.
- **Crew**: four tiles, members, what the crew sees. `/invite` holds links, QR, codes and joining; `/crew?add=1` redirects there. Renaming, removing and leaving are in Edit crew, which every member can now open.
- **Friend**: four main actions in one colour, the rest in one list. Arrival alerts fold behind a row that shows how many are on. Someone hidden offers "Ask location" where "Locate" would be.
- **Kit rule**: `Group` with `ListRow`, `SwitchRow`, `ChoiceRow`, `Block` and `Fold` is the only list style; `ActionTiles` holds at most four main actions; colour means "needs attention" or "destructive"; shadows are for things that float on the map.
- **Driving**: unchanged apart from a one-line free-drive offer and no music button beside an open music card.
- **Bugs fixed on the way**: disabled buttons looked enabled everywhere (the press animation overwrote their opacity); the friend sheet could crash when that friend disappeared (hook after an early return); "Delete all saved maps" did not save the emptied list; the map-key banner ran under the side buttons; the weather chip covered the Mapbox wordmark; "Ping crew" read "Refresh" in French and Russian.
- **Review**: "Add friend" never made a separate group: it joins people to the crew named Friends, else to the first crew you can invite to. `/invite` therefore lists crews only, with that one chosen, so it is visible who will see the new person and their live codes are listed. "Friends" is created only when there is no such crew.
- Code: `apps/mobile/src/app/{menu,layers,invite,crew}.tsx`, `apps/mobile/src/app/settings/`, `apps/mobile/src/ui/kit.tsx`, `apps/mobile/src/ui/screens-common/Layout.tsx`; test `tools/test/ui-inventory.test.mjs`. Before and after: `docs/previews/d152/`.

## D158 — Snow-removal lots, air quality and BIXI from free open data (2026-12-24)
- **Why**: owner request: add the free sources that are missing and useful. Checked first: border waits, roadworks, closures, floods, winter road state, parking signs, outages, fuel, cameras, fires and weather were already in the app.
- **Snow-removal parking** (Ville de Montréal, "Stationnements gratuits et payants (déneigement)", CC BY 4.0, no key, no published rate limit). Two requests a week, only when the list is opened: `package_show` finds the newest winter, `datastore_search` returns its rows. The GeoJSON of 2025-2026 has no geometry and broken accents, so the rows' NAD83 / MTM zone 8 coordinates are converted on the phone (checked against positions the city published in 2018 and 2022).
- The newest list is for winter 2025-2026; the 2026-2027 one was not out on 2026-12-24. The list is shown with its winter and, once that winter is over, a red line to check the signs. Hours and limits are the city's own text, never cut off, and the app never says "open now". Free or paid comes from `TYPE_PAY` (0 free, 1 paid, per the data dictionary).
- **Air quality** (Environment and Climate Change Canada, MSC GeoMet `aqhi-forecasts-realtime`, Data Servers End-use Licence, no key; the usage policy asks to be contacted from 86,400 requests a day). At most one request an hour, only while navigating with route weather on. Forecasts, not observations: none are published for Québec. Shown in the opened weather card; on the closed card only from 7 (high risk). Nothing is shown more than 40 km from a city with an index (Montréal, Québec, Gatineau, Ottawa, Cornwall).
- **BIXI** (GBFS 2.2 feed linked from bixi.com/en/open-data, no key, `ttl` 10 s, no other limit published). Only while the list is open: station names once a day, counts about once a minute, hidden when BIXI's own time stamp is over 5 minutes old. The feed's `license_url` is empty. The basis is article 4 of the BIXI website terms: non-commercial use, unmodified, BIXI named as the source, no logo. If CrewMap ever becomes commercial, ask BIXI first.
- **Place**: Search. Two shortcuts while the field is empty (snow parking from November to April), or the words bixi, bike, vélo, snow removal, déneigement and the Russian ones. Only around Montréal; elsewhere those words stay an ordinary search. Air quality is in the navigation weather card.
- **What a request reveals**: the phone's IP address and that someone uses the feature. The two lists only open near Montréal, so those requests imply the phone is in the area; the air request is made on any navigation and implies nothing. Every phone sends the same URLs; no position, name or account is in them. The nearest entries are picked on the phone. Nothing is shared with the crew.
- **Failure**: 5 min (lots), 10 min (air) and 30 s (BIXI) pause after an error. An old list of lots stays usable; without live counts the BIXI list says it is not available.
- **Rejected**: STM metro and bus status (CC BY, but needs a developer account and key: the owner could register). Ontario 511 (now answers "Invalid Key" without one). Planif-Neige street status (key by email, see PRODUCT-GAPS). Paid parking spaces (Agence de mobilité durable: over 3 MB in several tables, no live occupancy). City notices (mostly pools, works and services; closures are already covered). MTMD weather stations (frost depth, not road temperature).
- Code: `packages/hazards/src/info/{cachedFeed,nearby,snowLots,aqhi,bixi}.ts`, `apps/mobile/src/core/openData.ts`, `apps/mobile/src/ui/NearbyData.tsx`, `apps/mobile/src/ui/drive/AirLine.tsx`; test `packages/hazards/test/openData.test.ts` on recorded answers.
## D157 — Eye colours on the D150 kit, lively eyes, four weak parts, no cropped hats (2026-12-24)
- **Owner request**: "make sure there's an eye colour option and it has all the fun colours so someone could get some rgb or something going on in their eye". Only the newest D150 models are the base; the old ones inspire charm, not shapes.
- **Stored look**: optional `eyes` (`EyeColors` in `packages/shared/src/avatarStyle.ts`): a colour, an optional effect id, and `other` for a different second eye. The kit's brown is never stored, so existing looks keep their key. An effect always travels with a plain colour: a build that lacks a later effect paints that colour, a build before D157 draws brown. The shared document keeps what was written; only reading narrows it. Rejected: a new palette slot (older builds would reset the whole avatar's check).
- **Drawing**: each iris has its own material (`iris`, `iris_2`) in the same draw call. Effects (rainbow, RGB, galaxy, fire, ocean, amber ring, neon) are worked out per vertex in `shader.ts`: no texture, no extra program, no fragment cost, and they work beside a hair finish on the same face part. Only the live editor advances the clock; sprites and the postcard show a still frame.
- **Closed eyes**: grin and calm have no visible iris and wink shows one; they were not opened.
- **Liveliness**: larger catchlights, a brighter lower iris, slightly rosier blush as colour. The bulge beside the mouth of grin and wink is gone (owner: no cheek protrusions). Eye, head and body proportions are unchanged.
- **Weak parts of D150**: the overalls' bib runs into the trousers without a ledge; the mohawk has a version with room for the party hat (`hair_mohawk.party`, one more file); the jacket collar lies on the jacket instead of inside it; the shag has a feathered fringe.
- **Cropped hats**: ride sprites were fine; standing, walking and pose sprites cut off tall hats, sombrero, halo and antennae at 38 of 162 sheets checked. The cell now looks a little higher (`AVATAR_VIEW`, `POSE_VIEW`), and a look still too tall (party hat on hair) is baked up to 7 % smaller (`fitTop`). Check: `edges` in `tools/blender/webpreview`.
## D160 — Storage and battery housekeeping: temp files, stale kit copies, database size (2026-12-24)
- **Cache sweep is an allowlist** (`apps/mobile/src/core/tempCache.ts`): our own temp names plus the one-shot folders of the picker, camera, recorder, GL snapshots and photo compressor, after a day. Never a blanket delete: Mapbox and expo-image keep live caches in the same directory.
- **3D part copies are judged by hash, not age**: expo-asset names its copy after the file's hash, so anything not in this build is stale. An age rule would delete parts in daily use, whose file time is that of the first copy.
- **Route caches**: `routeVias` has no time of its own; it is written only within a week of a `routeFull` of the same trip, so it expires with the last of them. No format change.
- **Leaving a crew** also removes its members' last positions, the sync stamp and invites. `friendEvents` and `emoteLog` stay: they are the user's own history and the friend may share another crew. It deletes that crew's keys by id; the general orphan sweep runs only inside the purge transaction, because a crew saving its log looks gone for a moment (found in review).
- **VACUUM only when it pays** (4 MB and a quarter of the file free), not while driving or navigating. Freed pages are reused otherwise.
- **Trip points are rounded, not re-encoded** (6 decimals, cm/s, 0.1°): plain JSON, so old rows, backups and older builds keep working.
- **Friend views keep their object when nothing changed** (`apps/mobile/src/core/friendViews.ts`), so memoised markers work as intended.
- **Battery audit, no change made** (code read, nothing measured): intervals run only while their items exist, replays are cursor-bound (D136), the periodic sync is capped at 20 s and doubles as the repair path for a dead socket, IMU runs only while driving.

## D159 — Every tap answers: confirmations, failures and gone states (2026-12-24)
- **Why**: the owner asked for every UI problem and abandoned feature to be fixed. An audit of all screens found taps that failed without a word, screens that went blank when their item was gone, and deletes with no way back.
- **Chosen**: one helper, `useNotice` (`apps/mobile/src/ui/useNotice.tsx`, rule in `succeeded.ts`): a throw, a rejection or `false` shows one short message, also read out by a screen reader. Generic wording unless the cause is known (no location yet, not sent, microphone, wrong backup key). Settings and onboarding no longer show raw error text for a failed restore, map key or crew creation.
- **Confirm first**: deleting a quip, the voice pack, a memory photo, a place list, and forgetting the parked car. Deleting a drive keeps its undo instead.
- **Gone**: place, shared place, memory, drive, crew and a friend's stats say so instead of a blank screen (a friend's stats used to fall back to mine).
- **Place lists** (abandoned after D89: they could be made but never renamed or removed): `renameList`, `deleteList`, `canManageList` in `packages/shared/src/places/collab.ts`. The maker manages a list; once they have left the crew, anyone in it may. Deleting never touches the places, and a marker keeps a deleted list gone when another phone renames it at the same time. Rejected: everyone may delete (one tap would remove the whole crew's list).
- **Large text**: the route sheet scrolls and Go stays pinned; place and hazard sheets scroll and can be pulled up; segmented labels take two lines.
- **Left alone**: dashcam pothole detection (T4). It has no caller, no camera frame source and no loader, and the best model scores AP50 0.40 against the 0.45 gate. Its settings stay hidden until a model is ready.

## D161 — Interop with the preview friends run, iOS modal order, and files that are really written (2026-12-24)
- **Why**: the owner asked that Android, iOS and the traffic between them work before a preview goes to friends on older builds. The base is a99145f, the preview they run.
- **Interop**: the real a99145f code is frozen in `packages/p2p/test/eras/e1220` and `packages/shared/test/eras/e1220`; presence, viewer demand, crew document, large updates, membership, lists, avatars and drive points run old to new and new to old. No protocol change was needed. Rejected: comparing payload snapshots only (it misses ordering and state).
- **File writes are awaited**: `write`, `copy` and `move` of expo-file-system are async since SDK 58. Ten calls did not wait, so a backup, memory photo, quip, walkie clip or map sprite could be used before it existed and a full disk went unnoticed. A source scan (`apps/mobile/src/core/fileWrites.test.ts`) keeps it that way.
- **Backup**: React Native's `Share` sends no file on Android, so the backup never left the phone's cache. Android now writes it into a folder the person picks; iOS keeps the share sheet. The recovery key is shown only once a copy exists.
- **iOS shows one modal at a time**: a confirm sheet closes first and its action runs after (`apps/mobile/src/ui/afterModal.ts`). Every `Modal` allows all orientations; React Native's default is portrait only.
- **Playlists**: a failed load is an error, not an empty list. One folder that fails does not hide the others.
- **VACUUM limit**: skipped above 48 MB of live data, because the copy is built in memory on both systems. Old file picks are swept only at launch: iOS keeps the date of the original on its copy.

## D162 — Membership: admin sanctions outrank forks; re-adds, late creates and unasked crews are refused (2026-12-25)
- **Owner request**: "admin should not be able to take the owner's role away and a removed admin should not be able to undo their removal. Fix those and anything else obvious". Supersedes D151's rejection of changing `replay` and the fork rule.
- **Re-add**: an `add` of someone already in the crew changes nothing (kept in the chain, not refused, so the log stays readable by older builds). Add roles are checked.
- **Fork rule**: the branch with more owner-signed admin removals and demotions wins; equal counts fall back to the lower hash. With a sanction in one branch only, phones agree in any arrival order. A phone whose log wins on the count sends it back to the sender (owner and admins only). Rejected: "the branch that removes the other's signer wins" (three branches can cycle; a fork from before another admin's change escapes it).
- **Also**: `create` only at position 0; a log with another first op is ignored; a wrongly sealed epoch key no longer rejects the log (placeholder key, the owner rotates); a mailed crew is adopted only within 35 days of this phone asking to join it.
- **From the adversarial review**: on a tie a branch that changes a crewmate's box key is refused, and a phone refuses a log with a foreign key for itself; a removal or demotion voids every pending invite and code on each inviter phone (shares are capped at 8 days); invites carry the crew's first-op hash (`g`), checked on join and on mailed adoption; a phone dropped by a fork it lost can still be re-admitted by mail; removal sends the whole log; joining a crew you are in merges instead of overwriting.
- **From the second review**: state is set before any await in `commit` (two quick admin actions corrupted the log); box keys are pinned per crew and a received log that changes one is refused unless it carries a new owner sanction; an admission lost to a sanction is not signed again.
- **Left open**: two branches that differ in a crewmate's box key each keep their holders' copy until the owner sanctions someone; an owner phone that took the forged one first can spread it. Shares from older builds are refused in a crew where an admin was ever removed or demoted. A second identity an admin added before being removed stays until removed. An admin still in the crew can seal the owner a different valid epoch key, so others cannot read the owner until the weekly rotation or the admin's removal. A fix (rotate after every admin change) adds forks, so it was not taken. A forked phone heals from a full log, not from tails.
- **Older builds**: they keep the holes until they update. After an owner removes or demotes an admin in a race with another change, an older phone can stay on the other branch until it updates.
