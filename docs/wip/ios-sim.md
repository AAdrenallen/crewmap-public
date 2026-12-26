# iOS simulator run and the Android <-> iPhone test

## Done
- `.github/workflows/ios-simulator.yml` (manual): builds the preview app for the arm64 simulator, runs it, uploads
  screenshots, crash reports, the app's error log and the system log, also after a failure.
- Smoke flows `apps/mobile/.maestro/ios/`: onboarding, cold restart and main screens, avatar editor with the D157 eye
  colours, search with the D158 lists and a route, settings and Diagnostics.
- Interop `tools/device/interop/`: the iPhone joins a throwaway Android crew by code, one chat message each way, each
  side reads the other's distance.
- Checked here: YAML and shell syntax, every flow id against the app source, matching names, texts and distance on both
  sides (`tools/test/ios-sim.test.mjs`). Both runs have passed on the simulator (2026-12-25, `docs/PROGRESS.md`).

## Next (lead)
Expect the first runs to need selector fixes. Those do not rebuild the app: the build is cached by its sources.
1. Land this branch, then `bash tools/publish-public.sh` (a manual workflow must be on the public default branch).
2. Smoke run. It also fills the build cache, so do it before the interop run (about 25 min to build):
   ```
   gh workflow run ios-simulator.yml -R AAdrenallen/crewmap-public
   R=$(gh run list -R AAdrenallen/crewmap-public -w ios-simulator.yml -L 1 --json databaseId -q '.[0].databaseId')
   gh run watch -R AAdrenallen/crewmap-public $R --exit-status
   gh run download -R AAdrenallen/crewmap-public $R -D .cache/ios-sim
   ```
3. Interop. Start the emulator with a dev or preview build that includes x86_64. `create --wipe` erases the app on it:
   ```
   bash tools/device/interop/run.sh create --wipe
   gh workflow run ios-simulator.yml -R AAdrenallen/crewmap-public -f invite=<code it printed>
   bash tools/device/interop/run.sh exchange
   ```
   Start `exchange` right after the dispatch: the app must stay open, because it is what admits the iPhone.
   With a preview build, put `APP_ID=app.crewmap.preview` before both `run.sh` commands.
   Passed = the workflow is green and `exchange` prints `interop: Android side ok`. A new try needs a new code.

## How it works
- **Variant**: preview, Release, embedded JS. The dev links are off there (`__DEV__` is false), so the flows use the UI.
- **ONNX Runtime**: the slim build is device-only. The official one has a simulator slice and is used here, so this run
  does not test the slim engine.
- **Signing**: ad hoc. Unsigned, the simulator's Keychain is expected to refuse the app, and the identity is stored there.
- **Red screen**: a Release build has none. The run fails on a crash report, an app that is no longer running, or a
  `render`, `js` or `fatal` entry in the app's error log. Rejected promises and Mapbox lines are listed only.
- **Joining**: the 6-character code unlocks a one-time invite over the public relays; an inviter's running app admits the
  phone without asking. The code is valid 24 h. It is public in the workflow inputs, so whoever uses it first gets into
  the throwaway crew: use it at once and never for a real crew.
- **Position proof**: iPhone at the Olympic Stadium, Android at Notre-Dame Basilica, 5.9 km apart. Each side must read
  5.8 to 6.0 km, which needs the other's real coordinates.

- **Artifacts are public**: map tokens and IP addresses are redacted, and the interop run keeps no system log. As with any
  crewmate, the two phones may connect directly, so the runner itself sees the home network's address.
- **Build flags** live in `tools/ci/build-ios-sim.sh`, which is part of the cache key.

## Not covered
Background location, motion, push wake-ups, Bluetooth, audio routes, 3D frame rate and the SideStore install need a real
iPhone. The search flow depends on live BIXI, city and Mapbox answers; `near-down` in its screenshot means the feed did not answer.
