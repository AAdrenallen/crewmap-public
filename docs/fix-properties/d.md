# Fix properties: chunk d

| fix commit | bug | test file > name |
|---|---|---|

None. No commit in this chunk has a pure-logic bug with an input that fails before the fix.

Skipped (13):
- 0266aab Montreal parking-sign guard (D101): a feature, not a fix. `hazards/test/parkGuard.test.ts` covers it.
- 8703d4e useActiveInterval, narrow nav selectors: perf only, same output.
- 8be4d02 native linear acceleration, Wi-Fi hash, connectivity callback (D108): a feature, plus native Kotlin.
- 190d169 network callback emits on state change, IMU buffer lock: native Kotlin only.
- a17aa7c 3D postcard replay (D112): a feature. f1e1ce8 already covers its bounds fix.
- 5a44c40 crew pulse widget (D113): a feature, native widget.
- fe92f2f kv column names in `purgeOlderThan` (SQLite), engine timers, react-native-webrtc map bounds, Kotlin: native modules and DB only.
- 70f70a0 adversarial gate and setState hygiene check: tooling.
- ffc6d8c battery-window.sh measurements: device tooling.
- d68997b nested setState in DriveHud/PlaybackMap: UI only.
- c48bdd2 WorkManager sync cap, battery-window pid check: native platform and tooling.
- 25b3f11 headlessSync radio window bounds in engine.ts: tunables in the native-bound engine.
- f0ae515 diagnostics health card dev-only: UI only.
