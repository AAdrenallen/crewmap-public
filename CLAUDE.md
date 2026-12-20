# CrewMap — agent guide

Private friends' location, driving-stats and navigation app. Spec: `crewmap-prompt.md` (source of truth).
**Resuming a session:** `git pull`, then `pnpm loop` (verify, ledger, doc checks, handoff, next gap, top device checks), then read the latest "Status … (handoff)" section at the end of `docs/PROGRESS.md`. Machine state (android/ variant, unpushed commits, ledger size) comes from scripts (`node tools/handoff.mjs`), not memory notes; memory notes hold owner preferences only.
Status: `docs/PROGRESS.md`. Choices and their reasons: `docs/DECISIONS.md`. Research: `docs/RESEARCH.md`.
iOS has no nav overlay on purpose (D123): iOS cannot draw over other apps. Do not build an iOS substitute.

## Architecture (short)
- P2P-first, local-first, E2E-encrypted. No backend of ours. Phones exchange libsodium-encrypted messages over
  WebRTC data channels (direct) or public Nostr relays (store-and-forward); ntfy/UnifiedPush for content-free wake-ups.
- `relay/` is an optional blind Nostr relay for the home PC; a function moves there only via config (D13).
- Durable shared state = Yjs doc per circle; live location/emotes = ephemeral messages; raw history stays on device.
- All shared code is platform-neutral TS. Platform code only in `packages/platform/` behind interfaces; an ESLint
  `no-restricted-imports` rule enforces it.

## Layout
```
apps/mobile          Expo app (Expo Router)
packages/shared      domain logic: driving, trips, scoring, navigation progress, stats, geo, i18n
packages/p2p         crypto, circles, transport (webrtc, nostr, relay), sync, wake
packages/hazards     HazardSource adapters + merge/dedupe
packages/platform    interfaces + android/ implementations + ios/ contracts
relay/               optional central-PC blind relay (Docker Compose)
tools/replay         GPS/motion replay harness + multi-peer simulator + fixtures
tools/blender        headless Blender avatar/car pipeline
```

## Commands (run `. tools/env.ps1` or `source tools/env.sh` first — toolchain is portable under `.tools/`)
- `pnpm i` — install · `pnpm lint` · `pnpm typecheck` · `pnpm test` (Vitest, all packages) · `pnpm verify` (all gates) · `pnpm test:tools`
- **Errors: look them up first.** `docs/LEARNINGS.md` "Recurring errors" and `tools/device/known-fixes.tsv` list the fixes for errors that keep happening (adb losing the phone, `node` not on PATH, stale Metro bundle, variant chooser). Not listed? Diagnose, fix, and add a row there in the same commit.
- `pnpm loop` — one pass of the improvement loop's bookkeeping (incl. metrics trend + worst metric, done-check of recent
  Dnn, device failure signatures); red `docs`/`handoff` lines are fixed before new work.
- **Mandatory Risk-Budgeted Adversarial Self-Review (automatic):** Before committing, run `node tools/loop/predict-risks.mjs` (0 tokens) and follow its tier (`skip`=0, `focused`=1, `deep`=2 read-only adversarial subagents scoped strictly to its printed checklist). Fix confirmed findings and include an `Adversarial:` commit trailer (`node tools/loop/next-iteration.mjs` auto-queues `[adversarial-audit]` for any recent commit missing it).
- `node tools/done-check.mjs Dnn` — feature definition-of-done (logic+test, app import, en/fr/ru keys, docs).
- `node tools/device/failure-sig.mjs` — classify failed device flows; known fixes in `tools/device/known-fixes.tsv`.
- `node tools/decision-id.mjs reserve "<title>"` — claim a DECISIONS number before citing it anywhere (shared by worktrees).
- `pnpm android` — build + install the debug dev client and launch exactly that app (`tools/android-dev.sh`: adb heal, Gradle `installDebug`, `tools/dev-relaunch.sh`; no "CrewMap or CrewMap preview?" chooser) · `pnpm sim` — multi-peer simulator
- `pnpm relay` — start the optional relay locally (or `docker compose -f relay/docker-compose.yml up`)
- `bash tools/dev-relaunch.sh` — restart Metro (clean cache) and relaunch the dev client on the USB phone. Its launch URL
  marks the dev menu onboarding finished (no tools sheet at launch, no rebuild). The `expo-dev-client` plugin options in
  `app.config.ts` (`skipOnboarding`, `showMenuAtLaunch: false`) only apply after a prebuild + native build. Shake
  cannot be turned off without a native patch: expo-dev-menu has no JS API or option for it.
- `bash tools/device/run-maestro.sh [flow.yaml] [maestro args]` — the standard device test run: clears logcat, runs
  Maestro (`--exclude-tags destructive`), then `tools/device/collect-errors.sh end` greps logcat + dumps the app's error
  log (`crewmapdev://dev/errors?action=dump`) into `.cache/test-errors.txt`. Fails on Maestro failure OR any new error;
  benign noise goes in `tools/device/error-allowlist.txt` (documented). In-app log: Settings → Help → Diagnostics.
  `--quick 04 08` runs only the flows given. During a run, system animations are off and the screen stays on over USB;
  both are restored on exit, including Ctrl-C (`KEEP_ANIMATIONS=1` opts out).
  Prints only failed junit cases + failure screenshots (`.cache/maestro/`); prechecks `adb devices` (fails fast on no
  device/hang); `--each` runs flows separately; `FLOW_TIMEOUT` (s, default 300) is the per-flow hard timeout.
  A watchdog (`tools/device/maestro-watchdog.mjs`, logcat + foreground activity every 3 s) aborts a flow on a crash,
  red box, Metro/bundle error, dev launcher/menu, app on the launcher or Maestro `DeviceServerDied`, logs
  `run-maestro: ABORT <flow> <reason>` to `.cache/maestro/abort.txt`, self-heals and retries the flow once.
  Network/Mapbox errors are never fatal. Classifier self-test: `pnpm test:tools`.
- Dev deep links (dev build `app.crewmap` only, scheme `crewmapdev`; preview/release keep `crewmap`): `crewmapdev://dev/errors?action=dump|clear`, `dev/replay?name=..&speedup=..`,
  `dev/demo?action=start|emote`, `dev/state?action=dump` (logs `CMSTATE {json}`: screen, nav, trip), `dev/goto?path=/stats`.
  `bash tools/device/dev-link.sh 'state?action=dump'` fires one and prints the CMSTATE/CMERRLOG lines from logcat.
- `pnpm sim -- docs/P2P-BENCHMARK.sim.md` — multi-peer simulator benchmark
- **Ratchet (D136): no change may make the app worse in any modelled aspect.** `pnpm sim:ratchet` runs the standard sim
  rows (18 rows x 3 seeds, pooled; cold run ~2 min at 7 jobs, ~3.5 min at the default 4) and fails if any metric (mobile
  data, duplicate downloads, delivery ≤5 s / ≤30 s, latency p95, staleness, app-open freshness, broadcasts held,
  sockets, keep-alives, radio wake-ups) is worse than `tools/replay/baseline.json` beyond its noise (rates: one sample +
  binomial noise). `pnpm verify` runs it (skipped while its inputs are unchanged). `pnpm sim:ratchet -- --update`
  replaces the baseline only when nothing is worse, and moves only metrics that got better beyond their noise. Never
  loosen a tolerance or the sim to pass it: more seeds (`RATCHET_SEEDS`) if noise. `RATCHET_DETAIL=1` prints each
  row's class split and duplicate causes. MODELLED only.
- Battery: `bash tools/device/battery-window.sh [min] [pkg]` measures GPS, wake-lock, radio and CPU time WITHOUT unplugging (never use `dumpsys battery unplug`; the script resets any override on exit).
- Device tests: `maestro test --exclude-tags destructive apps/mobile/.maestro` (Maestro in `.tools/maestro/bin`; 01_onboarding wipes app data). `scrcpy --record=x.mkv` / `--no-video --record=tts.opus` captures screen + phone audio (TTS checks); it uses our adb via `$ADB`.
- Assets: `.tools/blender/blender.exe -b -P tools/blender/build_assets.py -- apps/mobile/assets/models` then `node tools/blender/optimize.mjs apps/mobile/assets/models` (weld/dedup/quantize; no decoder needed)

## Privacy (owner rule: no personal info ever reaches GitHub)
- `node tools/privacy/check.mjs` scans for the owner's private terms and coordinates listed in git-ignored `.secrets/private-terms.txt` and `.secrets/private-places.txt`. It runs as the pre-commit and pre-push hook (`git config core.hooksPath tools/githooks`).
- Use public landmarks, never the owner's real addresses, in tests, fixtures, docs and examples.
- Public copy: `bash tools/publish-public.sh` pushes a scanned, fresh-history snapshot of HEAD to `crewmap-public`. CI runs there; the private repo skips CI to save Actions minutes.

## Release signing
- Releases are signed with the public debug key pinned in `apps/mobile/plugins/debug.keystore` (no secrets); runbook: `docs/RELEASE.md`.
- `.secrets/crewmap-upload.jks` is retired: never read, move or delete it, and never open `.env` values.

## Local compute (owner's PC: 7800X3D, 9070 XT) — use it to save Claude tokens and Actions minutes
- Local LLM (gpt-oss-20b, llama.cpp) is ON DEMAND ONLY, never auto-started: `bash tools/local-ai/start.sh` (CPU; `--gpu` uses the 9070 XT, which the owner mines on, so only when worth it), `node tools/local-ai/ask.mjs ...`, then `bash tools/local-ai/stop.sh` when done. Use it for mechanical work: log triage, fr/ru translations, first-pass diff review, boilerplate. Design and final review stay with Claude.
- Self-hosted Actions runner `crewmap-local-7800x3d` (label `crewmap-local`, `.tools/gh-runner`) runs private-repo CI. It is not auto-started: start it with `.tools/gh-runner/run.cmd`. Its `.env` puts Git Bash first on PATH (not WSL bash). Never use self-hosted runners for the public repo.
- Prefer Maestro text reports and scripted checks over screenshots (images cost the most tokens).

## Conventions
- TypeScript strict. No stubs/TODO/placeholder data in shipped code (CI grep). Seed data only behind `__DEV__` + dev flag.
- Never hand-roll crypto; only libsodium primitives via `packages/p2p/src/crypto`.
- Tunables live in one config per domain (e.g. `packages/shared/src/driving/thresholds.ts`) with tests.
- UI copy minimal: no taglines/helper text. All strings through i18n (`en`, `fr`).
- Metric units, 24 h time.
- Build/test output: report only failures + one-line summary.
- Commit at the end of each phase; keep `docs/PROGRESS.md` current.
- Every new rule ships with the script check that enforces it (in `tools/check-docs.mjs`, `pnpm loop` or a hook).
- `docs/UNVERIFIED.md` is generated: record unverified items as bullets in PROGRESS.md and run `node tools/unverified.mjs`.
- A feature commit adds its PROGRESS section, ledger items and PRODUCT-GAPS re-rank line in the same commit;
  `node tools/check-docs.mjs` prints ok before committing.
- Parallel agents commit with explicit paths (`bash tools/commit-own.sh -m … -- <paths>`, i.e. `git commit --only`), never with whatever else is staged. Every commit message has a `Verified:` or `Unverified:` line (enforced).
- Feature agents: register with `node tools/agent/agents.mjs start <id> … [--worktree]` and paste its printed prompt header
  (done-check, commit rule, other agents' files, lessons). Prefer Agent `isolation: "worktree"` and land with
  `bash tools/agent/land.sh <branch>` (union-merges i18n/PROGRESS/DECISIONS). In a shared checkout, agents set
  `CREWMAP_AGENT=<id>` and the lead commits hot files. A feature is done only when `node tools/done-check.mjs Dnn` passes;
  record the outcome with `agents.mjs check`. Pick model/effort from `agents.mjs suggest <task-type>` when it has data.
- Subagent model/effort is chosen per task (owner, 2026-12-01): Sonnet/Opus low for mechanical leaf work, Opus
  low–medium for features and device runs, Opus medium–high for architecture/crypto/nav/reviews. Disjoint files per agent.

## Tooling
- Models, avatars, animation and AI tools for this PC (RX 9070 XT): D:\Tools\TOOLING.md
