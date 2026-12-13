# CrewMap — Gemini / Antigravity Autonomous Guide

CrewMap is a private, P2P, E2E-encrypted friends' location, driving-stats, and navigation app.
This file mirrors `CLAUDE.md` so **both Gemini and Claude** share the exact same self-improving engineering loop.

## Autonomous Session Loop (no human prompting required)
1. **Orient:** Run `source tools/env.sh` (or prepend `D:\Tools\CrewMap\.tools\node` on PowerShell), then `git pull` and `pnpm loop` (or `node tools/loop/next-iteration.mjs` for the single prioritized next action).
2. **Pick:** Follow `next-iteration.mjs` priority:
   - Fix any red `check-docs`, `check-handoff`, or `perf-hygiene` issues first.
   - If the worst loop metric (`tools/loop/metrics.mjs`) is below target, fix the loop mechanism that moves it.
   - If a USB phone is free & unlocked and `docs/UNVERIFIED.md` > 40 open items, run device burn-down (`PRODUCT-GAPS #1`).
   - Otherwise pick the top `Agent-safe: yes` row from `node tools/next-gap.mjs`.
3. **Reserve & Register:** Claim a decision ID atomically before citing it:
   `node tools/agent/agents.mjs start <id> --task "<title>" --type feature --model gemini --effort low --worktree --reserve "<title>"`
4. **Implement:** Minimal complete change. Shared logic in `packages/*` with Vitest, wired end-to-end in `apps/mobile/src` (UI + `testID` + `en`/`fr`/`ru` i18n + trigger). Zero paid APIs, no owned backend, battery-thrifty, E2E sealed, minimal UI copy.
5. **Mandatory Risk-Budgeted Adversarial Self-Review (automatic, never wait for user prompt):** Before committing, run `node tools/loop/predict-risks.mjs` (0 tokens). Follow its tier: `skip` = 0 subagents (save tokens); `focused` = 1 read-only adversarial subagent scoped strictly to its printed checklist; `deep` = 2 focused adversarial subagents. Fix every confirmed finding and include an `Adversarial:` trailer (`next-iteration.mjs` flags commits missing it).
6. **Gate & Record:**
   - `node tools/done-check.mjs Dnn` must print `done-check Dnn: pass` (record with `agents.mjs check <id>`).
   - `node tools/loop/perf-hygiene.mjs --strict` must print `perf-hygiene: ok`.
   - `pnpm verify && pnpm test:tools && node tools/check-docs.mjs && node tools/check-handoff.mjs` must be green.
   - Commit with `Verified:` and `Unverified:` trailers (`tools/commit-own.sh` or `tools/agent/land.sh` from worktrees). Never use `--no-verify`.
   - Update `docs/PROGRESS.md` (with `Unverified on a phone:` bullets if no device run) and run `node tools/unverified.mjs`.

## Windows / Sandbox Tooling Notes
- Portable Node: `D:\Tools\CrewMap\.tools\node\node.exe`
- Portable ADB: `D:\Tools\CrewMap\.tools\android-sdk\platform-tools\adb.exe` (never start a second adb server)
- Blender: `D:\Tools\Blender\blender.exe`
- Device runs always go through `bash tools/device/run-maestro.sh` (records `.cache/device-runs.tsv` and classifies failures via `tools/device/failure-sig.mjs`).
- Privacy rule: never commit personal info, addresses, or `.secrets` / `.env` values. `tools/privacy/check.mjs` runs on every commit.
- Recursive-learning i18n rule: never remove i18n keys during dead-code sweeps without auditing dynamic `t(\`prefix.${...}\`)` template call sites; keep all dynamic key families (`avatar.*`, `share.loc.*`, `set.theme*`, `hz.src.*`) guarded in `packages/shared/src/i18n/parity.test.ts`.
