# CrewMap — Colab A100 one-shot (redo of `colab-a100-upgrade`)

This file lives at `tools/colab/PROMPT.md` on the `colab-a100-upgrade` branch. The agent follows everything below the line. It is self-contained.

**Before pasting:** start the coding agent (OpenHands, Aider, opencode, whichever you use) on the Ollama model
`qwen3.8:27b`, with a context of 64K on an A100 (32K on an L4). The agent cannot switch its own model mid-run. The prompt calls the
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
7. **Blocked.** If a task cannot be done for real (a tool missing, a limit hit after three honest attempts), do not fake it. Revert that task's uncommitted changes (`git checkout -- . && git clean -fd` inside the paths you touched), push nothing for it, note the blocker, and go on to the next task.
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
  - Do not add runtime dependencies to `apps/mobile`. No native modules, no ONNX runtime, no gzip libraries. Dev-only tooling dependencies in the root `package.json` are allowed if a script needs them.
  - Never hand-roll crypto.
  - Never commit secrets, tokens, `.env` files, datasets, model weights, `.pmtiles`, or anything over 5 MB.
- **Privacy:**
  - Use public landmarks only in fixtures, tests and docs (e.g. Eiffel Tower 48.8584, 2.2945; Times Square 40.7580, -73.9855).
  - Never use a real home or work address.
- **Do not edit:**
  - `apps/mobile/src/core/tracking.ts`, `packages/p2p/**` or any location/motion/sharing code. A newer private copy of those files exists and would conflict.
  - Battery work in this pass is limited to asset weight and bake cost (T2, T3).

## Setup (run once per Colab session, also when resuming)

```bash
set -euo pipefail
# Toolchain
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs xz-utils
sudo corepack enable && corepack prepare pnpm@12.23.0 --activate
# Blender 4.2 LTS or newer (the scripts use BLENDER_EEVEE_NEXT)
curl -fsSL https://download.blender.org/release/Blender4.2/blender-4.2.9-linux-x64.tar.xz | tar -xJ -C /opt && ln -sf /opt/blender-4.2.9-linux-x64/blender /usr/local/bin/blender
# GitHub CLI, authenticated from the Colab secret GH_TOKEN (Contents, Workflows: read/write; Actions: read).
# Colab secrets are not environment variables: in a Python cell first run
#   import os; from google.colab import userdata; os.environ['GH_TOKEN'] = userdata.get('GH_TOKEN')
# (from a terminal, export GH_TOKEN yourself). Never print it.
sudo apt-get install -y gh && gh auth setup-git && gh auth status   # gh reads GH_TOKEN from the environment
# Repo
cd /content && { [ -d crewmap-public ] || git clone https://github.com/AAdrenallen/crewmap-public; } && cd crewmap-public
git config user.name "AAdrenallen" && git config user.email "AAdrenallen@users.noreply.github.com"
git checkout colab-a100-upgrade && git pull --ff-only && git fetch origin main
pnpm install --frozen-lockfile
```

## Models (one job each, three different families)

| role | model (A100 40 GB; also fits an L4 24 GB, one model at a time, slower) | if the GPU has ≥ 80 GB | why this one |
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
export OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_KEEP_ALIVE=10m OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0
# Under 40 GB (an L4 has 24 GB) a 64K context does not fit beside a 27B model: use 32K there.
export CTX=$([ "$VRAM" -ge 40000 ] && echo 65536 || echo 32768)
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
body = {"model": model, "messages": [msg], "stream": False, "options": {"num_ctx": int(os.environ.get("CTX", "32768")), "temperature": 0.2}}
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

After each slot builds (hair, then tops, then bottoms, …), render one close-up per part id. Use `tools/blender/preview.py`: read its modes, add a single-part mode if there is none, 3/4 front view, 512 px, plain background. Then ask the judge, one image per call:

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
blender -b -P tools/blender/preview.py -- apps/mobile/assets/models docs/previews/kit.png          # see preview.py for its args
blender -b -P tools/blender/preview_rides.py -- apps/mobile/assets/models docs/previews/rides.png
```

Commit the contact sheets (`docs/previews/*.png`, each ≤ 400 KB) so the owner can judge the look on GitHub.

## T4. Dashcam auto-hazard: safety gate only

No camera pipeline ships in this pass, because it needs a native ONNX/CoreML runtime, which is out of scope. Build the parts that are real and testable.

**`packages/shared/src/dashcam/`**

- **`thresholds.ts`:**
  - `fpsMax` 2
  - `minBatteryPct` 20
  - `chargingOnlyDefault` true
  - `confirmFrames` 3 (consecutive frames, same class, IoU ≥ 0.3)
  - per-class `cooldownMs` 120 000
  - `shutoffThermal: ['serious', 'critical']`
  - minimum confidence per class
- **`gate.ts`:** pure functions.
  - `mayRun({ optIn, charging, chargingOnly, batteryPct, thermal })` returns `{ ok, reason }`.
  - `nextFrameDelay(lastMs, now)` enforces the FPS cap.
  - A `Debouncer` takes per-frame detections and emits a hazard only after `confirmFrames` matching frames, then applies the per-class cooldown so one pothole never becomes a burst of alerts.
  - Map detector classes to the existing `HazardType` values in `packages/hazards` (pothole, accident, hazard, closure, construction). Drop classes that have no match.
- **`packages/shared/test/dashcam.test.ts`:** cover every gate reason, the FPS cap, a one-frame glitch that is never emitted, 3 frames that emit exactly once, the cooldown, and the battery and thermal shutoff.

**`packages/platform/src/contracts`**

- Add a `HazardDetector` interface (`start(onFrame)`, `stop()`, `thermalState()`) to the contracts only, documented like the existing iOS contracts. No implementation, no UI and no setting in this pass: a toggle with nothing behind it is a stub.

**`tools/dashcam/train_colab.py`**

- A standalone trainer for an Apache-2.0 detector: YOLOX (Megvii, Apache-2.0) or RF-DETR (Roboflow, Apache-2.0). Never Ultralytics YOLO (AGPL-3.0).
- It streams a dataset only when it runs. Do not download any dataset now. Use RDD2022 for road damage and check its license in the script header.
- Fine-tunes, then exports ONNX (and CoreML via coremltools).
- Writes outputs to `tools/dashcam/out/`; add that folder to `.gitignore`.
- Lint it with `python -m py_compile`.

## T5. Glare-proof hazard icon atlas

`apps/mobile/assets/hazards/generate.mjs` renders the hazard pins. They reach the map through one Mapbox `<Images>` atlas (`CrewMapView.tsx`, `hazardIcons.ts`), so they already cost one symbol layer. Rework the source, not the wiring:

- Draw each of the 9 icons (police, speedTrap, camera, accident, hazard, closure, construction, jam, pothole) as hand-written SVG in `apps/mobile/assets/hazards/svg/`:
  - bold glyph
  - a 2 px dark outer halo so it reads in sun glare and at night
  - contrast of at least 4.5:1 between the glyph and its fill
- Rasterise with `@resvg/resvg-js` (root devDependency) to `@1x`, `@2x` and `@3x` PNG, keeping the existing file names and the `@3x` set the app requires.
- Keep the pins multicolour. Mapbox SDF tinting flattens an icon to one colour, which would erase the pin and glyph contrast. Use `sdf: true` only for any single-colour glyph you add, and say so in the code comment.
- Add a test asserting that every `HazardType` has an SVG and all three PNG densities.

## T6. Salvage from the old run: replay scenarios

The old commit `86ac9c1` had six replay fixtures in `tools/replay/src/fixtures/`:
- tunnelDropout
- deviceClockSkew
- packetReordering
- urbanCanyonTeleport
- freezingRain
- splitConvoy

Read them with `git show 86ac9c1:<path>`. Port only the ones that exercise existing code, in the fixture format the other fixtures in that folder use. The assertions must be on real outputs: the trip is not split by a 45 s tunnel gap, a 300 m teleport is rejected, reordered packets keep the newest position.

Fix or drop the two that failed:
- **tunnel:** it expected one trip and got none.
- **splitConvoy:** it had a null target.

Tests go in `tools/replay/test/`.

## T7. Whole-branch review and licences

- Update `apps/mobile/src/ui/shell/licenses.generated.ts` for anything T2–T6 changed (asset descriptions, any new devDependency). "8 incl. hot-dog car" is already wrong: there are 15 rides.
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

Feed `/tmp/review.diff` to `$ADVERSARY` through `ask.py`, in chunks of at most 60 KB (30 KB when `CTX` is 32768), one file per chunk where possible. Put this instruction before each chunk:

> Red-team this diff. Report only confirmed defects, each with file:line and a concrete failing input:
> - code that does not compile
> - mock or placeholder logic
> - a missing i18n key in en/fr/ru, or a duplicate key
> - a dependency imported but not in package.json
> - a part id or node name that changed against packages/shared/src/avatar.ts
> - a budget not enforced by a test
> - a debounce that can emit on one frame
> - a gate that runs on low battery or high temperature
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
- Anything you left out and why. Nothing may be faked to fill a gap.
