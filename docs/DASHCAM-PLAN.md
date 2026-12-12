# Plan: bring the Colab work into the app (dashcam pothole detector + leftovers)

For a Claude terminal session on the owner's PC, which can read Google Drive (Drive for desktop) and has the
private repo, the USB phone, Maestro and the local toolchain. Work in the **private repo** (`crewmap`); the public
repo is a snapshot made by `bash tools/publish-public.sh`.

## Where things stand (checked 2026-12-12)

| item | where | state |
|---|---|---|
| T1 native build check, T2 avatar kit, T3 rides | `crewmap-public` branch `claude/youthful-davinci-91dyd9` (contains `colab-a100-upgrade`) | done, plus the avatar quality passes after it |
| T4 training script | this branch, `tools/dashcam/train_colab.py` (identical to the one run on the L4) | done |
| T4 model | Drive only: `MyDrive/crewmap-t4/run3/` (`pothole.onnx`, `metrics.json`, `golden/`, `mvp/`, `run3.log`) | trained, **not verified against the ship gate**, not in git |
| T5 app feature, T6 icon atlas, T7 licences | nowhere | not started |
| Voice outputs | Drive only: `MyDrive/crewmap-voice` | never goes to GitHub (owner rule) |

Known risk: at 60 min the run's pothole AP50 was 0.33; the original ship gate wants mAP50 ≥ 0.45. Phase 1
decides with real numbers before any app code is written.

## Model contract (from the `train_colab.py` docstring; the app must match it exactly)

- Input `images`: float32 NCHW `[1, 3, 416, 416]`, **BGR**, values 0–255, no mean/std; letterbox **top-left**,
  scale `r = min(416/h, 416/w)`, pad value 114.
- Output `output`: `[1, N, 7]` = `cx, cy, w, h` (input pixels, already decoded: **no grid/stride decode in the app**),
  objectness, `p(pothole)`, `p(rough)` (all already sigmoided). Score = objectness × class prob.
- Classes: `pothole` (RDD2022 D40) is reported; `rough` (D20) is ignored in this pass.
- Thresholds: per class in `metrics.json` (`thresholds.pothole`, chosen on validation for precision ≥ target).
- `golden/golden.json`: `{conf: 0.25, nms_iou: 0.45, cases: [{file, scale, detections_input_px: [[x1,y1,x2,y2,score,cls]...]}]}`
  from the Python ONNX run on the saved JPEGs (7 positives, 3 negatives). This is the parity oracle.

## Phase 0. Sync and fetch (no code)

1. `git pull` in the private repo, then bring in the public branch's work. The histories are unrelated, so apply
   it as patches: `git fetch https://github.com/AAdrenallen/crewmap-public claude/youthful-davinci-91dyd9`, then
   `git cherry-pick` the commits after the last snapshot, one by one; if one does not apply, stop and ask.
   Run `pnpm verify` before and after: both must be green.
2. Copy from Drive to the git-ignored `tools/dashcam/out/run3/` (add `tools/dashcam/out/` to `.gitignore`):
   `pothole.onnx`, `metrics.json`, `golden/`, `run3.log`. Print `sha256sum` and sizes in the PROGRESS entry.
3. **Accept:** verify green; the files are present; `pothole.onnx` ≤ 5 MB; `git status` shows nothing from `out/`.

## Phase 1. Verify the model offline and decide

1. A Python check (`tools/dashcam/verify_model.py`, CPU, `onnxruntime`) that:
   - loads `pothole.onnx`, asserts the input/output names, shapes and dtype above;
   - reruns every golden case and asserts the same detections as `golden.json` (IoU ≥ 0.99, score ±0.005);
   - prints the ship gate from `metrics.json`: test pothole AP50, precision and recall at the chosen threshold,
     false-positive rate on negatives, int8 vs fp32 AP50 gap, file size.
2. **Ship gate** (from `tools/colab/PROMPT.md` T4): AP50 ≥ 0.45, precision ≥ 0.80 at the threshold, negatives
   FP ≤ 2 %, ≤ 5 MB, int8 within 0.03 of fp32.
3. **Decision (owner):**
   - **Passes:** go on to Phase 2.
   - **Fails only on AP50, but precision ≥ 0.80 and FP ≤ 2 %:** the 3-frame confirmation makes a low-recall,
     high-precision model usable (it misses potholes but rarely invents one). Ask the owner whether to ship
     it as opt-in at this recall; record the answer as a reserved `DECISIONS` entry
     (`node tools/decision-id.mjs reserve "Dashcam ship gate"`).
   - **Fails on precision or FP:** do not build T5. Retrain on a Colab A100 with the full staged run
     (`--split 0.36,0.34,0.30 --budget 8400`, teacher + distillation) and repeat Phase 1.
4. **Accept:** script output pasted into PROGRESS; the decision is recorded.

## Phase 2. Native runtime spike (before writing the feature)

`onnxruntime-react-native` on Expo SDK 58 / RN 0.88 is unproven here. Prove it first, cheaply:
1. `pnpm --filter mobile add onnxruntime-react-native jpeg-js`; add its config plugin to `app.config.ts`; add
   `onnx` to the asset extensions in `apps/mobile/metro.config.js` (next to `glb`).
2. A dev-only deep link `crewmapdev://dev/dashcam?action=golden` (dev build only, like the other `dev/` links)
   loads the bundled model, runs the 10 golden JPEGs (bundled only in dev) and logs one `CMDASH {json}` line
   per case.
3. `pnpm android`, then `bash tools/device/dev-link.sh 'dashcam?action=golden'`; compare with `golden.json`.
4. **Accept:** builds on Android locally and on iOS through `verify-native.yml` in CI; on-device detections
   match golden (IoU ≥ 0.9, score ±0.03: JPEG decoders differ slightly). Three honest failures: stop,
   revert the dependencies with explicit paths, and report. Nothing fake.

## Phase 3. Shared logic (pure TS, `packages/shared/src/dashcam/`)

- `thresholds.ts`: `fpsMax 2`, `minBatteryPct 20`, `chargingOnlyDefault true`, `confirmFrames 3` (IoU ≥ 0.3),
  `cooldownMs 120000`, `spotRadiusM 30`, `minSpeedKmh 15`, `shutoffThermal ['serious','critical']`, `input 416`,
  `padValue 114`, `nmsIou 0.45`, `confPothole` = the value from `metrics.json`.
- `letterbox.ts`: frame → 416 BGR float32 tensor (top-left, pad 114) and boxes back to frame pixels. Resize
  bilinear with half-pixel centres (cv2 `INTER_LINEAR` semantics), so the Node parity test can match Python.
- `decode.ts`: output `[N,7]` → boxes exactly like the Python `decode()`: class = argmax of the class probs,
  score = obj × that prob, threshold, class-wise NMS at 0.45, then keep `pothole`. No grid decode.
- `gate.ts`: `mayRun({optIn, charging, chargingOnly, batteryPct, thermal, speedKmh}) → {ok, reason}`
  (`thermal === null` = unknown → behave as charging-only); `nextFrameDelay(lastMs, now)`; a `Debouncer`
  (report after `confirmFrames` matching frames, then cooldown + spot radius).
- `packages/shared/test/dashcam.test.ts`: every gate reason, the FPS cap, a one-frame glitch never reported,
  3 frames reported exactly once, cooldown and radius, decode + NMS on a hand-built tensor, letterbox round trip.
- **Golden parity test** (root devDependency `onnxruntime-node`): runs the committed model on the committed
  fixtures through `jpeg-js` + `letterbox.ts` + `decode.ts`, and asserts a match with `golden.json` (IoU ≥ 0.9)
  and no detection on the negatives. Commit `apps/mobile/assets/models/pothole.onnx` (the only copy in git) and
  3 positive + 1 negative fixtures from `golden/` into `apps/mobile/src/dashcam/fixtures/` with their RDD2022
  source names.

## Phase 4. Platform thermal API

As specified in `tools/colab/PROMPT.md` T5: `thermal(): Promise<'nominal'|'fair'|'serious'|'critical'|null>`
in the power section of `packages/platform/src/contracts.ts`; Android `PowerManager.getCurrentThermalStatus()`
(API 29+, else `null`) in the Kotlin module, `native.ts` and `power/android.ts`; iOS
`ProcessInfo.thermalState` in the Swift module, `nativeIos.ts` and `power/ios.ts`; `null` when the module is
missing. Unit-test the mappings.

## Phase 5. The feature in the app

Follow `tools/colab/PROMPT.md` T5 (spec of record), with these corrections:
- Decode is threshold + NMS only (the export already decodes).
- Frames: expo-camera `takePictureAsync({ quality: 0.3, skipProcessing: true, shutterSound: false })` →
  `platform.photos.compress(uri, 416, 200_000)` → `jpeg-js` → letterbox (RGBA → BGR) → session. Delete each
  temp file right after decoding; never store, upload or log a frame.
- `apps/mobile/src/dashcam/detector.ts`: one session (CPU EP, 2 threads), released when the screen stops.
- A confirmed pothole → `engine.hazards.report('pothole', { lat, lng, heading })` from the current fix
  (`pothole` is already a `FRIEND_REPORT_TYPES` entry, so the crew sees it like a hand report).
- Settings (driving section): dashcam detection switch (off), charging-only switch (on), persisted in `store.ts`.
- `apps/mobile/src/app/dashcam.tsx`: preview, a status line from `mayRun`'s reason, potholes this drive;
  `expo-keep-awake` while open; opened from the drive screen's tools menu only when the setting is on.
- Camera permission like `scan.tsx`; update both camera texts in `app.config.ts`. i18n keys in en, fr and ru.

## Phase 6. Device verification (the "verified" part)

1. `pnpm verify`, `pnpm test:tools`, the golden parity test, `node tools/check-docs.mjs`.
2. Golden on device: the Phase 2 deep link must still match after the feature lands.
3. A Maestro flow `apps/mobile/.maestro/NN_dashcam.yaml` (not destructive): enable the setting, open the
   screen from the drive tools, see the status line, back out. Run it with `bash tools/device/run-maestro.sh`
   (fails on any new logged error).
4. Gate checks through a dev link (`dev/dashcam?action=sim&battery=15|thermal=serious|charging=0`) that feeds
   fake inputs to `mayRun` and asserts the status line flips (tested by the Maestro flow).
5. Battery: `bash tools/device/battery-window.sh 10` with the dashcam screen running on the charger; write the
   numbers to `docs/BATTERY.md`.
6. Real drive (owner, add it to `docs/HUMAN-CHECKLIST.md`): one drive with the phone in a windshield mount;
   note reported potholes and false reports. Until then, list it as Unverified.

## Phase 7. T6 and T7

- T6 glare-proof hazard icons, as in `tools/colab/PROMPT.md` (SVG sources, resvg @1x/@2x/@3x, test).
- T7 licences in `apps/mobile/src/ui/shell/licenses.generated.ts`: YOLOX (Apache-2.0, code + checkpoint),
  RDD2022 data credit (**read its licence on the figshare page first; it must allow redistributing a trained
  model, or stop**), `onnxruntime-react-native`, `jpeg-js`, `onnxruntime-node`; the ride count is 15.

## Voice (separate, private)

Inventory `MyDrive/crewmap-voice` with the owner first. The friend's voice model and clips stay on Drive or on
the phone: never in git, the public repo, CI or any other service. Only after the owner says how it should be
used, plan its integration as its own task.

## Rules for every phase

- One feature commit per phase, explicit paths (`bash tools/commit-own.sh`), with `Verified:` / `Unverified:`
  lines, the `Adversarial:` trailer after `node tools/loop/predict-risks.mjs` (spawn the read-only reviewers its
  tier asks for), and the PROGRESS section, ledger items and PRODUCT-GAPS line in the same commit.
- `node tools/done-check.mjs Dnn` passes before the feature is called done.
- Privacy hook on (no real addresses; public landmarks in fixtures). No model weights other than
  `pothole.onnx`, no datasets, nothing over 5 MB.
- After the last phase: `bash tools/publish-public.sh`, then wait for the public CI (incl. `verify-native`).
