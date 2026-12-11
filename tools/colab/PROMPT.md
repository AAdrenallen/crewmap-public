# CrewMap — Colab A100 one-shot (redo of `colab-a100-upgrade`)

This file lives at `tools/colab/PROMPT.md` on the `colab-a100-upgrade` branch. The agent follows everything below the line. It is self-contained.

**Before pasting:** start the coding agent (OpenHands, Aider, opencode, whichever you use) on the Ollama model
`qwen3.8:27b`, with a context of 64K. Run it on an A100 only: Setup stops on any other GPU. The agent cannot switch its own model mid-run. The prompt calls the
other two models itself through Ollama's API.

---

You are working on CrewMap, a React Native / Expo app (iOS + Android): a monorepo with pnpm workspaces.
Repository: `https://github.com/AAdrenallen/crewmap-public`, branch `colab-a100-upgrade`.

The last run on this branch did not compile, and most of it was mock code. Redo it properly as a queue of tasks.
Run them one after another without stopping to ask: finish a task, prove it, push it, then start the next.

## Execution model (read first, follow for every task)

1. **Resume.** Run `git fetch origin && git log --oneline origin/colab-a100-upgrade | grep -o '\[T[0-9]\+ done\]'`. Every task already marked done is skipped. If Colab disconnected mid-task, restart that task from its beginning.
2. **One task at a time**, in the order T1, T2, T3, T4, T5, T6, T7. Never start a task while the previous one is red.
3. **Gate** (section G) after every task. Do not move on until all of it passes.
4. **Review** (section R) with the second model after the gate passes. Fix confirmed findings, then run the gate again.
5. **Commit and push.** Commit with explicit paths, never `git add -A`. The last commit of a task has `[Tn done]` in its subject. Every commit message ends with:
   ```
   Verified: <gates that passed, e.g. pnpm verify, test:tools, expo export ios+android, verify-native ios+android>
   Unverified: <what was not checked, e.g. on-device look, bake time on a real phone>
   Reviewed: <ADVERSARY>, <n> findings, <n> fixed
   ```
   Push with `git push origin colab-a100-upgrade`: a normal push, never amend or force.
6. **Native check.** From T1 on, every push runs `verify-native.yml` (iOS and Android builds on GitHub). Wait for it to be green (G4) before the next task. If it fails, fix it, push again and wait again.
7. **Blocked.** If a task cannot be done for real (a tool missing, a limit hit after three honest attempts), do not fake it. Revert that task's uncommitted changes with the paths named, never the whole tree (`git checkout -- <paths> && git clean -fd -- <paths>`), push nothing for it, note the blocker, and go on to the next task.
8. **End.** After T7, print the final report (section F).

"No mistakes" means every gate is green before every push. "No placeholders" means every function does what its name says, with a test proving it.

## 0. Hard rules (any violation = the run failed)

- **Branches and releases:**
  - Only push to `colab-a100-upgrade`, with a normal push. Never force-push.
  - Never touch `main`, `gh-pages`, any tag or any release.
  - Never run or dispatch `.github/workflows/android.yml` or `.github/workflows/ios-sidestore.yml`. They publish the live previews (`ios-preview` release). Native builds use the new `verify-native.yml` from T1, which publishes nothing.
- **Real code only:**
  - No mock, simulated, placeholder or "in a real implementation…" code.
  - No `console.log` used as a feature.
  - No functions that only return constants.
  - `pnpm check:stubs` greps for TODO, FIXME, XXX, "not implemented", "placeholder data", stub.
  - If something cannot be built for real in this pass, leave it out and list it in the final report.
- **Code layout:**
  - TypeScript strict.
  - Shared logic goes in `packages/shared`.
  - Platform code goes only in `packages/platform`, behind its interfaces; ESLint `no-restricted-imports` enforces this.
  - Tunables go in one config file per domain, with tests.
- **Copy and units:**
  - Every user-visible string goes through i18n, with keys in all three of `packages/shared/src/i18n/en.ts`, `fr.ts` and `ru.ts`.
  - Never add a key that already exists; duplicates are a compile error.
  - Minimal UI copy. Metric units. 24 h time.
- **Dependencies, crypto and secrets:**
  - Do not add runtime dependencies to `apps/mobile`, except the two T5 names (`onnxruntime-react-native`, `jpeg-js`). `expo-camera` and `expo-keep-awake` are already installed: use them, add nothing else. No other native modules, no gzip libraries. Dev-only tooling dependencies in the root `package.json` are allowed if a script needs them.
  - Never hand-roll crypto.
  - Never commit secrets, tokens, `.env` files, datasets, model weights (the one exception: T4's `pothole.onnx`, ≤ 5 MB), `.pmtiles`, or anything over 5 MB.
- **Privacy:**
  - Use public landmarks only in fixtures, tests and docs (e.g. Eiffel Tower 48.8584, 2.2945; Times Square 40.7580, -73.9855).
  - Never use a real home or work address.
- **Do not edit:**
  - `apps/mobile/src/core/tracking.ts`, `packages/p2p/**` or any location/motion/sharing code. A newer private copy of those files exists and would conflict.
  - Battery work in this pass is limited to asset weight and bake cost (T2, T3), plus T5's thermal API, gate and settings.

## Setup (run once per Colab session, also when resuming)

```bash
set -euo pipefail
command -v sudo >/dev/null || sudo() { "$@"; }   # Colab runs as root; some images have no sudo
# A100 only: stop here on any other GPU (the owner reconnects until Colab gives an A100)
nvidia-smi --query-gpu=name --format=csv,noheader | grep -q A100 || { echo 'Not an A100: stop, do nothing else'; exit 1; }
# Toolchain
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs xz-utils
sudo corepack enable && corepack prepare pnpm@12.23.0 --activate
# Blender 4.2 LTS or newer (the scripts use BLENDER_EEVEE_NEXT, which needs a GL context: run every render under xvfb-run -a)
sudo apt-get install -y xvfb libxi6 libxrender1 libxkbcommon0 libsm6 libgl1 libegl1 libxxf86vm1
curl -fsSL https://download.blender.org/release/Blender4.2/blender-4.2.9-linux-x64.tar.xz | tar -xJ -C /opt && ln -sf /opt/blender-4.2.9-linux-x64/blender /usr/local/bin/blender
# GitHub CLI, authenticated from the Colab secret GITHUB_TOKEN (Contents, Workflows: read/write; Actions: read).
# Colab secrets are not environment variables: in a Python cell first run
#   import os; from google.colab import userdata; os.environ['GH_TOKEN'] = userdata.get('GITHUB_TOKEN')
# (from a terminal, export GH_TOKEN=$GITHUB_TOKEN yourself). Never print it.
export GH_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}"; sudo mkdir -p -m755 /etc/apt/keyrings && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/gh.gpg >/dev/null && echo "deb [signed-by=/etc/apt/keyrings/gh.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/gh.list >/dev/null && sudo apt-get update -qq && sudo apt-get install -y gh && gh auth setup-git && gh auth status   # gh reads GH_TOKEN from the environment
# Repo
cd /content && { [ -d crewmap-public ] || git clone https://github.com/AAdrenallen/crewmap-public; } && cd crewmap-public
git config user.name "AAdrenallen" && git config user.email "AAdrenallen@users.noreply.github.com"
git checkout colab-a100-upgrade && git pull --ff-only && git fetch origin main
pnpm install --frozen-lockfile
```

## Models (one job each, three different families)

| role | model (A100 40 GB) | if the GPU has ≥ 80 GB | why this one |
|---|---|---|---|
| **Builder**: all code, the Blender `bpy` modelling, i18n, tests | `qwen3.8:27b` (dense, tools, vision, 256K context, ~18 GB) | the same, at the `q8_0` tag if `ollama pull qwen3.8:27b-q8_0` exists | the strongest open agentic coder that fits: vendor-reported Terminal-Bench 2.1 73.0 and SWE-bench Pro 61.7. A 30B mixture-of-experts like qwen3-coder:30b runs only 3.3B active parameters per token, so it is weaker at long multi-file work. It can also see images, so it can open its own renders. |
| **3D judge**: scores the renders in T2/T3 | `gemma4:31b` (Google, vision, ~20 GB) | the same | a different family from the builder, so the builder is never grading its own work. 2026 Blender-code benchmarks (3DCodeBench, CodeGen-3D) find that models write runnable `bpy` easily but judge their own shapes poorly. An independent vision judge closes that gap. |
| **Adversary**: red-teams every diff (section R) | `gpt-oss:20b` (OpenAI, Apache 2.0, reasoning, ~14 GB) | `gpt-oss:120b` (~65 GB) | a third family: its blind spots differ from both the builder's and the judge's. Run it with high reasoning effort. |

Set this once, in Setup. Only one model stays in VRAM at a time; Ollama swaps them by itself, so never `ollama stop` the builder (the agent runs on it):

```bash
command -v ollama >/dev/null || curl -fsSL https://ollama.com/install.sh | sh
VRAM=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -1)
# Colab shell cells do not share variables: keep them in a file and `source /content/env.sh` at the start of every command.
cat > /content/env.sh <<EOF2
export OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_KEEP_ALIVE=10m CTX=65536
export BUILDER=qwen3.8:27b JUDGE=gemma4:31b ADVERSARY=$([ "$VRAM" -ge 80000 ] && echo gpt-oss:120b || echo gpt-oss:20b)
EOF2
source /content/env.sh
pgrep -x ollama >/dev/null || (nohup ollama serve >/content/ollama.log 2>&1 &)   # if it already ran without these settings, the agent's server keeps them as they were: then models just swap more slowly
ollama pull "$JUDGE" && ollama pull "$ADVERSARY"
```

Every call to the judge or the adversary goes through this helper. It lives outside the repo and is never committed:

```bash
mkdir -p /content/bin && cat > /content/bin/ask.py <<'PY'
# usage: python3 /content/bin/ask.py MODEL PROMPT_FILE [IMAGE ...]  -> prints the reply
import base64, json, os, sys, urllib.request
model, prompt = sys.argv[1], open(sys.argv[2]).read()
imgs = [base64.b64encode(open(p, 'rb').read()).decode() for p in sys.argv[3:]]
msg = {"role": "user", "content": prompt, **({"images": imgs} if imgs else {})}
body = {"model": model, "messages": [msg], "stream": False, "options": {"num_ctx": int(os.environ.get("CTX", "65536")), "temperature": 0.2}}
if model.startswith("gpt-oss"): body["think"] = "high"
req = urllib.request.Request("http://localhost:11434/api/chat", json.dumps(body).encode(), {"Content-Type": "application/json"})
print(json.loads(urllib.request.urlopen(req, timeout=1800).read())["message"]["content"])
PY
```

If a model tag is missing when you pull it, use the next best one of a **different** family from the other two roles, and say so in the final report:
- **Judge:** `qwen3-vl:32b`, only if the builder is not Qwen.
- **Adversary:** `devstral:24b` (Mistral).

Never let one model hold two roles.

## T1. Reset the branch and add the native build check

Skip the reset if `git log --oneline | grep -q 'Reset colab-a100-upgrade to main'` finds it (resume). Reset the branch to the `main` snapshot, keeping the history (no force-push):

```bash
git diff --name-only --diff-filter=A origin/main HEAD | grep -v '^tools/colab/' | xargs -r git rm -q   # keep this prompt
git checkout origin/main -- .
git commit -qm "Reset colab-a100-upgrade to main (previous run did not compile)" -m "Verified: tree equals main"
git diff --quiet origin/main HEAD -- . ':!tools/colab' && echo "tree == main (plus tools/colab)"
pnpm install --frozen-lockfile
pnpm verify        # must print: lint ok, typecheck ok, test ok, stubs ok, privacy ok (privacy skips without .secrets)
pnpm test:tools
```

If this baseline is red, stop and print the failures: nothing after it can be trusted. Otherwise push the reset commit, then add (iOS cannot compile on Linux, so this is the only iOS compile check) `.github/workflows/verify-native.yml`:

- **Triggers:** `push` with `branches: [colab-a100-upgrade]`, plus `workflow_dispatch`.
- **Permissions:** `contents: read`.
- **Releases:** no `gh release` step and no artifact upload; nothing is published.
- **Concurrency:** `group: verify-native-${{ github.ref }}`.
- **Job `ios`** (`macos-latest`):
  - Copy the checkout, Node 24, pnpm 12.23.0 and `pnpm install --frozen-lockfile` steps, then the `expo prebuild --platform ios --no-install` step with `APP_VARIANT: preview` and `MAPBOX_PUBLIC_TOKEN` from secrets, then `pod install` and the `xcodebuild … -sdk iphoneos CODE_SIGNING_ALLOWED=NO build` step, all exactly as in `ios-sidestore.yml`.
  - Stop at the build. No ipa, no source feed, no release.
- **Job `android`** (`ubuntu-latest`):
  - Copy the swap, JDK 17, cmake, prebuild and `assembleDebug` steps from `android.yml`.
  - No upload.

Commit the workflow as `[T1 done] Native build check on this branch`, push, and wait for G4.


The reset discards `assets/map-3d-kit/` and `assets/voice-pack/`, and that is intended:
- **map-3d-kit:** the 284-triangle boxes are replaced by T2 and T3.
- **voice-pack:** the espeak clips sound worse than the phone's own TTS, which the app already uses.

## T2 and T3. 3D kit overhaul (the main work)

These are two tasks with the same rules:
- **T2:** the avatar kit. Build with `blender -b -P tools/blender/build_assets.py -- apps/mobile/assets/models avatar`.
- **T3:** the rides. Build with `… apps/mobile/assets/models cars`, then re-measure the seats.

Each gets its own gate, review, `[T2 done]` / `[T3 done]` push and native check. In T2, only the avatar budget rows apply; in T3, only the ride rows.

### How the kit works

- `tools/blender/build_assets.py` builds both kits procedurally in headless Blender.
- `tools/blender/optimize.mjs` dedups, welds and quantizes them.
- The app loads `apps/mobile/assets/models/avatar.glb`, `cars.glb` and `manifest.json` in `apps/mobile/src/avatar3d/kit.ts`.
- `baker.ts` bakes them into map sprites. The map never renders live 3D, so a lighter kit means faster, cheaper bakes and less memory. That is where the battery gain comes from.

Read all of `build_assets.py`, `kit.ts`, `looks.ts`, `baker.ts`, `packages/shared/src/avatar.ts`, `packages/shared/test/avatar-assets.test.ts` and `apps/mobile/src/avatar3d/looks.test.ts` before changing anything.

### Contract: keep it exactly, or the app breaks

- **Part ids:** every part id in `packages/shared/src/avatar.ts` / `manifest.json`: 4 bodies, 26 hair, 6 faces, 6 tops, 20 bottoms, 7 shoes, 20 hats, 19 glasses, 26 accessories.
- **Rides:** all 15 rides: bathtub, carpet, cart, compact, convertible, hatchback, hotdog, motorcycle, pickup, rocket, scooter, skateboard, sports, suv, van. No ids are added, removed or renamed.
- **Node names:**
  - Slot prefixes `body_`, `face_`, `hair_`, `top_`, `bottom_`, `shoes_`, `hat_`, `glasses_`, `acc_`, `car_`.
  - Variant tags `_B<body>-<body>`, `_H`, `_W`.
  - Unprefixed shared parts: head, neck, nose, ears.
  - Pivots `legL`, `legR`, `armL`, `armR`, and the vehicle roots.
- **Materials:**
  - Every material name the tests check stays: skin, hair, top, bottom, shoe, shoe2, hat, frame, extra, accent, paint, glass, tyre, rim, light, trim, every name in `FINISH_MATERIALS`, and every `*2_white` / `*2_accent` trim.
  - Do not add materials beyond what an existing name can cover.
- **Frame:** Blender Z up, the figure faces −Y, about 1 unit tall, hip pivot at Z = 0.3 (`HIP` in kit.ts), feet and wheels at Z = 0.
- **Manifest:** `manifest.json` keeps its shape. Re-measure each ride's `seat` / `scale` / `rider` / `pose` with `tools/blender/preview_rides.py` so the rider sits on the new geometry.

### Discard the old geometry and rebuild every part from its name

Keep the modelling helpers (lathe, bevelled box, Bezier tube, ellipsoid, consolidate, export). Delete and rewrite every part's shape function.

The rule is that **jeans are jeans**: each id must be recognisable as that thing in a 96 px sprite, seen from a 3/4 front view.

1. Before modelling, write the slot's section of `tools/blender/PARTS.md`: one line per id, giving 2–3 signature features that tell it apart from its neighbours in the same slot.
2. Model each part to show those features in its silhouette or as a contrasting trim.

Examples of the standard expected:

| id | must read as |
|---|---|
| bottom jeans | straight leg, waistband with belt loops, fly seam, rear pocket outline, slight hem break, indigo default |
| bottom joggers | tapered leg, elastic cuffed ankle, drawstring at the waist |
| bottom cargo | relaxed leg, boxy thigh side pockets with flaps |
| bottom skirt | A-line flare from the waist, no leg split |
| top hoodie | hood folded behind the neck, kangaroo pocket, drawstrings |
| top jersey | V-neck, contrasting number panel (accent material) |
| shoes boots | ankle-high shaft, heel block, thick sole |
| shoes sandals | open toe, straps, visible foot (skin) |
| hat cowboy | wide curled brim, pinched crown, band |
| hat tuque / beanie | tuque: folded cuff + pom-pom; beanie: snug, no pom |
| glasses aviator | teardrop lenses, double bridge |
| acc backpack | straps over the shoulders, body visible behind the torso |
| car pickup | cab + open bed with tailgate, high ground clearance |
| car van | one-box, sliding-door seam, flat front |
| car sports | low, long hood, wide rear haunches, spoiler |
| hotdog | sausage in a bun on wheels |
| bathtub | clawfoot tub with wheels |

Keep the style simple, clean and grown-up: chunky stylised proportions, bevelled edges, flat colours. No noise, no photoreal detail, no textures (the kit is untextured; `optimize.mjs` drops UVs). Every part stays original. Never copy or imitate a brand, logo or another game's characters or cars.

### Battery and size budgets (fail the run if exceeded)

| metric | old | new limit |
|---|---|---|
| worst-case composed avatar (`avatarTris.worstCaseTris`) | 15 271 | ≤ 10 000 |
| tris per ride | ≤ 3 846 | ≤ 2 500 |
| `avatar.glb` after optimize | 1.60 MB | ≤ 1.0 MB |
| `cars.glb` after optimize | 655 KB | ≤ 450 KB |
| draw calls | one per part variant × material | unchanged or fewer |

Enforce these by adding assertions to `packages/shared/test/avatar-assets.test.ts`: read `manifest.json` and the file sizes, and keep the limits as named constants at the top of the test.

### Visual judge loop (T2 and T3)

After each slot builds (hair, then tops, then bottoms, …), render one close-up per part id. Use `tools/blender/preview.py` (its modes are `lineup|closeup|cars`, the 3rd argument). Add a mode `part:<slot>:<id>` so `xvfb-run -a blender -b -P tools/blender/preview.py -- apps/mobile/assets/models /tmp/parts/$ID.png part:<slot>:<id>` renders one part, 3/4 front view, 512 px, plain background. Then ask the judge, one image per call:

```bash
printf 'This is a stylised 3D game asset. Its id is "%s" and it should read as: %s.\nAnswer in JSON only: {"reads_as_id": true|false, "score": 1-10, "looks_like": "<what you actually see>", "fix": "<the single most important shape change>"}' \
  "$ID" "$FEATURES_FROM_PARTS_MD" > /tmp/judge.txt
python3 /content/bin/ask.py "$JUDGE" /tmp/judge.txt /tmp/parts/$ID.png
```

- **Pass:** `reads_as_id` is true and `score` ≥ 7.
- **Fail:** apply the `fix` in `build_assets.py` and re-render, up to 3 rounds per part.
- **Still failing after 3 rounds:** keep the best-scoring version and list that id in the final report with the judge's last `looks_like`.

Also ask the judge once per slot with all of that slot's renders in one contact sheet: "Which two of these are hard to tell apart?" Fix the pair it names.

Keep the scores in `/tmp/judge-scores.tsv` (id, round, score); they go into the final report, not the repo.

### Build commands

```bash
blender -b -P tools/blender/build_assets.py -- apps/mobile/assets/models
node tools/blender/optimize.mjs apps/mobile/assets/models
xvfb-run -a blender -b -P tools/blender/preview.py -- apps/mobile/assets/models docs/previews/kit.png          # see preview.py for its args
xvfb-run -a blender -b -P tools/blender/preview_rides.py -- apps/mobile/assets/models docs/previews/rides.png
```

Commit the contact sheets (`docs/previews/*.png`, each ≤ 400 KB) so the owner can judge the look on GitHub.

## T4. Dashcam pothole detector: train it on the A100

This is the GPU work the dashcam feature needs. Without a trained model there is no feature, so T5 depends on it.

**Scope: potholes only.** The public road-damage datasets label potholes well. Accidents, closures and debris have no open dataset good enough to ship, so they are out of scope; say so in the final report.

**Detector: YOLOX-Nano** (Megvii, Apache-2.0, ~0.9 M parameters, 416×416 input).
- It is small enough to run at 2 FPS on a phone CPU and to ship in the app (≤ 5 MB).
- Never use Ultralytics YOLO (AGPL-3.0).
- Check the LICENSE of the exact repository and checkpoint you download, and stop the task as blocked if it is not Apache-2.0 or MIT.

**Data: RDD2022** (Crowdsensing-based Road Damage Detection, class `D40` = pothole).
- Read its license where you download it. It must allow commercial use and redistributing a model trained on it. If it does not, stop as blocked.
- Download it to `/content/data/`, never into the repo.
- Keep every image with a D40 box, plus an equal number of images with none (negatives, so the model learns that cracks and patches are not potholes).
- Split 85/15 by image into train and validation, with a fixed seed.

**Training: `tools/dashcam/train_colab.py`**, one committed script that does all of the steps below, so the run can be repeated:
1. Download and filter the data.
2. Fine-tune YOLOX-Nano from its COCO checkpoint at 416 px.
   - Mosaic + HSV + flip augmentation, with extra low-light/glare HSV jitter for windshield footage.
   - Stop early on validation mAP50.
   - Hard limit: 2 hours of training.
   - VRAM: batch size so training stays under 16 GB, because the builder model stays loaded. Do not `ollama stop` anything.
3. Export to ONNX (opset 17, static 1×3×416×416), simplify, then dynamically quantize it to int8.
4. Write `tools/dashcam/metrics.json` (committed; outside the ignored `out/` folder): mAP50 for the pothole class, precision and recall at the chosen threshold, and the false-positive rate on the negative validation images.
- Outputs go to `tools/dashcam/out/`; add that folder to `.gitignore`.

**Ship gate (all must hold, or the task is blocked and T5 is skipped):**
- pothole mAP50 ≥ 0.45
- precision ≥ 0.80 at the chosen confidence threshold
- false positives on negative images ≤ 2 %
- int8 model ≤ 5 MB
- int8 mAP50 within 0.03 of the fp32 mAP50

If it passes:
- Copy the int8 model to `apps/mobile/assets/models/pothole.onnx`.
- Copy 3 validation images (with their license noted) plus the expected boxes to `apps/mobile/src/dashcam/fixtures/`.
- Write the chosen threshold, input size and strides to `packages/shared/src/dashcam/thresholds.ts`.

Commit `train_colab.py`, `tools/dashcam/metrics.json`, `apps/mobile/assets/models/pothole.onnx` (the only copy of the model in git) and the fixtures, with the metrics in the commit message.

## T5. Dashcam auto-hazard in the app (iOS and Android)

Only if T4 shipped a model. The feature, from the owner's spec:

- **Opt-in, off by default.**
- **Charging-only by default.**
- **At most 2 FPS.**
- **Shuts off** when the phone is hot (thermal state serious or critical) or below 20 % battery.
- **A pothole is reported only after 3 matching frames in a row**, and once per spot.

**Shared logic: `packages/shared/src/dashcam/`** (pure, tested)
- **`thresholds.ts`:**
  - `fpsMax` 2
  - `minBatteryPct` 20
  - `chargingOnlyDefault` true
  - `confirmFrames` 3 (consecutive frames, IoU ≥ 0.3)
  - `cooldownMs` 120 000 and `spotRadiusM` 30 (no second report within 30 m of the last one)
  - `minSpeedKmh` 15 (only while driving)
  - `shutoffThermal: ['serious', 'critical']`
  - the confidence threshold, input size and strides from T4
- **`gate.ts`:**
  - `mayRun({ optIn, charging, chargingOnly, batteryPct, thermal, speedKmh })` returns `{ ok, reason }`.
  - `nextFrameDelay(lastMs, now)` enforces the FPS cap.
  - A `Debouncer` takes one frame's boxes and returns a confirmed pothole only after `confirmFrames` matching frames, then applies the cooldown and the spot radius.
- **`decode.ts`:**
  - Turns the YOLOX output tensor into boxes: grid + stride decode, objectness × class score, confidence threshold, NMS at IoU 0.45.
  - Includes letterbox helpers: map a frame into 416×416 and the boxes back.
- **`packages/shared/test/dashcam.test.ts`:**
  - every gate reason
  - the FPS cap
  - a one-frame glitch that is never reported
  - 3 frames that report exactly once
  - the cooldown and the spot radius
  - decode + NMS on a small hand-built tensor with known boxes

**Thermal state:** a new platform API, real on both systems.
- Add `thermal(): Promise<'nominal' | 'fair' | 'serious' | 'critical' | null>` to the power section of `packages/platform/src/contracts.ts`.
- **Android:** `PowerManager.getCurrentThermalStatus()` (API 29+; `null` below), mapped as:
  - NONE/LIGHT → nominal
  - MODERATE → fair
  - SEVERE → serious
  - CRITICAL/EMERGENCY/SHUTDOWN → critical

  Add it in `packages/platform/android/.../CrewmapPlatformModule.kt` and `native.ts`, then `power/android.ts`.
- **iOS:** `ProcessInfo.processInfo.thermalState` in `ios/CrewmapPlatformModule.swift` and `nativeIos.ts`, then `power/ios.ts`. It returns `null` when the module is missing (older IPA).
- Treat `null` as unknown, not as cool. The gate then falls back to charging-only, whatever the setting says.

**Inference in the app:**
- Add `onnxruntime-react-native` (MIT) with its Expo config plugin in `app.config.ts`, and `jpeg-js` (MIT, pure JS). Install them with `pnpm --filter mobile add` and commit the updated `pnpm-lock.yaml`: CI installs with `--frozen-lockfile`.
- Metro must bundle the model: add `onnx` to the asset extensions in `apps/mobile/metro.config.js` and load it with `require` + `expo-asset`, the way `kit.ts` loads the `.glb` files.
- `apps/mobile/src/dashcam/detector.ts` loads `pothole.onnx` once with the CPU execution provider and 2 threads, and releases the session when the dashcam stops.
- **Frames:** take them with expo-camera's `takePictureAsync({ quality: 0.3, skipProcessing: true, shutterSound: false })`. Rate-limit with `nextFrameDelay`.
  - Resize with `platform.photos.compress(uri, 416, 200_000)` (from `@crewmap/platform`; never import `native.ts` directly, ESLint forbids it).
  - Decode with `jpeg-js` and letterbox into a Float32 tensor.
  - Never write a frame to storage, the gallery or the network. Delete each temp file right after decoding.
- **Detections:** each confirmed pothole goes to `engine.hazards.report('pothole', { lat, lng, heading })` from the current fix. That is the path a hand report takes, so the crew sees it the same way.

**Screen and settings:**
- **Setting:** in Settings, under the driving section, add an opt-in switch for dashcam detection (off) and a switch for charging only (on). Persist them like the other settings in `store.ts`.
- **Screen:** `apps/mobile/src/app/dashcam.tsx` shows the camera preview, a status line from `mayRun`'s reason and a count of potholes reported this drive. Keep the screen awake with `expo-keep-awake` while it runs.
- **Entry point:** open it from the drive screen's existing tools/menu only when the setting is on. The camera must be visible: iOS gives no camera in the background, and that is fine.
- **Copy and permissions:**
  - All new strings in en, fr and ru, with minimal copy.
  - Ask for camera permission the way `apps/mobile/src/app/scan.tsx` does.
  - `app.config.ts` has two camera permission texts: `NSCameraUsageDescription` and the `expo-camera` plugin's `cameraPermission`. Update both so they also cover the dashcam.

**Tests:**
- **Golden test:** `apps/mobile/src/dashcam/detector.test.ts` runs the shipped `pothole.onnx` with `onnxruntime-node` (root devDependency) on the 3 committed fixture images through the same decode code. It asserts that each expected pothole is found (IoU ≥ 0.5) and that nothing is found on one negative image.
- The gate and debouncer tests above.
- G4 proves that the native runtime compiles on both systems. If `onnxruntime-react-native` cannot build with this Expo/React Native version after three honest attempts, the task is blocked: revert all of T5, including the dependencies.

## T6. Glare-proof hazard icon atlas

`apps/mobile/assets/hazards/generate.mjs` renders the hazard pins. They reach the map through one Mapbox `<Images>` atlas (`CrewMapView.tsx`, `hazardIcons.ts`), so they already cost one symbol layer. Rework the source, not the wiring:

- Draw each of the 9 icons (police, speedTrap, camera, accident, hazard, closure, construction, jam, pothole) as hand-written SVG in `apps/mobile/assets/hazards/svg/`:
  - bold glyph
  - a 2 px dark outer halo so it reads in sun glare and at night
  - contrast of at least 4.5:1 between the glyph and its fill
- Rasterise with `@resvg/resvg-js` (root devDependency) to `@1x`, `@2x` and `@3x` PNG, keeping the existing `@3x` file names; `@1x` and `@2x` are new files (today `generate.mjs` writes only `@3x`).
- Keep the pins multicolour. Mapbox SDF tinting flattens an icon to one colour, which would erase the pin and glyph contrast. Use `sdf: true` only for any single-colour glyph you add, and say so in the code comment.
- Add a test asserting that every `HazardType` has an SVG and all three PNG densities.

## T7. Whole-branch review and licences

- Update `apps/mobile/src/ui/shell/licenses.generated.ts` for anything T2–T6 changed: asset descriptions, the YOLOX code and checkpoint (Apache-2.0), the RDD2022 data credit, `onnxruntime-react-native`, `jpeg-js`, any new devDependency. "8 incl. hot-dog car" is already wrong: there are 15 rides.
- Run R on the whole branch (`git diff origin/main...HEAD`) instead of one task, fix confirmed findings, then G.
- Push `[T7 done]`, wait for G4, then print F.

## G. Gate (after every task)

- **G1.** `pnpm verify && pnpm test:tools` must pass: lint, typecheck, all tests including the asset budgets, stubs, privacy.
- **G2.** Run the Metro bundles. They catch missing modules and bad imports that typecheck cannot:
  ```bash
  (cd apps/mobile && npx expo export --platform android --output-dir /tmp/exp-android && npx expo export --platform ios --output-dir /tmp/exp-ios)
  ```
- **G3.** `git status --short` shows only files this task meant to change. Never edit `tools/colab/PROMPT.md` (the task list itself). Never commit `apps/mobile/android`, `apps/mobile/ios`, `/tmp` output, weights or datasets.
- **G4.** After the push, the native builds on GitHub must be green:
  ```bash
  sleep 20; RUN=$(gh run list -R AAdrenallen/crewmap-public -b colab-a100-upgrade -w verify-native.yml -L1 --json databaseId -q '.[0].databaseId')
  gh run watch "$RUN" -R AAdrenallen/crewmap-public --exit-status || gh run view "$RUN" -R AAdrenallen/crewmap-public --log-failed | tail -80
  ```
  If a job fails, fix it, run G1–G3, push a new commit and run G4 again. Never amend or force-push.

## R. Second-model review (after every gate)

Run it after G1–G3 pass, before the task's commit.

```bash
git add -N .   # so new files show in the diff
git diff -- . ':!*.glb' ':!*.png' > /tmp/review.diff   # T7: git diff origin/main...HEAD instead
```

Feed `/tmp/review.diff` to `$ADVERSARY` through `ask.py`, in chunks of at most 60 KB, one file per chunk where possible. Put this instruction before each chunk:

> Red-team this diff. Report only confirmed defects, each with file:line and a concrete failing input:
> - code that does not compile
> - mock or placeholder logic
> - a missing i18n key in en/fr/ru, or a duplicate key
> - a dependency imported but not in package.json
> - a part id or node name that changed against packages/shared/src/avatar.ts
> - a budget not enforced by a test
> - a debounce that can emit on one frame
> - a gate that runs on low battery, high or unknown temperature, or without opt-in
> - a camera frame written to storage or sent anywhere
> - a workflow that can publish a release
> - any secret or real address

Verify each finding yourself: a finding you cannot reproduce or point to in the code is dropped. Fix the real ones, then run G1–G3 again.

Ollama swaps back to the builder by itself on the agent's next turn.

## F. Final report (after T7; print it, do not create a markdown file for it)

- The commits pushed, and the verify-native run URL.
- A before/after table: worst-case avatar tris, max ride tris, avatar.glb and cars.glb sizes.
- Links to `docs/previews/kit.png` and `rides.png` on the branch.
- Every reviewer finding and what you did about it.
- The three models actually used, and the judge's score per part id (lowest first).
- The detector's metrics from T4 and whether T5 shipped.
- Anything you left out and why. Nothing may be faked to fill a gap.
