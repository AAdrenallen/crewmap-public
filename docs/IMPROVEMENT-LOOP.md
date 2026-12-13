# Improvement loop

The repeatable protocol for making CrewMap better, one item per iteration. Backlog: `docs/PRODUCT-GAPS.md`.
Process lessons live in "Meta-lessons" below and change how the next iteration runs.

## One iteration
0. **Gate.** Run `pnpm loop` (or `LOOP_SKIP_VERIFY=1 pnpm loop` right after a verify). It runs verify, regenerates the
   ledger, runs `tools/check-docs.mjs` and `tools/check-handoff.mjs`, reports trailers, and prints the next gap and the top
   unverified device checks. Fix red `docs` lines left by earlier iterations first; they are minutes of work.
1. **Resume.** Run `git pull`. Read the handoff (end of `docs/PROGRESS.md`), this file's last log row and the Meta-lessons.
2. **Pick.** Take the row `node tools/next-gap.mjs` prints (first `open` row of the PRODUCT-GAPS table). If it needs the phone and no device is
   free, take the highest "Agent-safe: yes" row instead and say so in the log.
3. **Scope.** Write 3–5 acceptance checks before you write code (unit test names, the replay fixture, the Maestro step).
   Add a DECISIONS entry only if a real choice was made, and claim its number first with
   `node tools/decision-id.mjs reserve "<title>"` (shared by every worktree) before any code comment cites it.
4. **Implement.** Make the smallest complete change. Tunables go in the domain thresholds file, strings go through i18n
   (en, fr), and there is no placeholder data.
5. **Verify.**
   - `pnpm verify` must be green (lint, typecheck, tests, stubs, privacy).
   - Targeted device check: `bash tools/device/run-maestro.sh <flow>` for the touched flow, or the replay/sim check that the
     row names. A result counts only if it has a row in `.cache/device-runs.tsv`.
   - If no device check ran, add `Unverified on a phone: a, b, c` bullets to the item's PROGRESS.md section and run
     `node tools/unverified.mjs`. Never edit `docs/UNVERIFIED.md` by hand (it is generated). Do not call it done.
6. **Record.** Append one row to the Iteration log below. Update at least one Meta-lesson: add, sharpen or retire one.
7. **Re-rank.** Edit PRODUCT-GAPS: remove or demote the finished item, move items whose value or effort changed, and add
   new gaps found along the way. Append one line to its Re-rank log.
8. **Commit.** One commit for the item with `Verified:` / `Unverified:` lines. Update the PROGRESS handoff.
   `node tools/check-docs.mjs` must print `ok` before the commit (PROGRESS section, ledger, re-rank line, unique id).

Stop conditions: verify stays red after two fix attempts, or the item grows past its effort size. Then log it as
"blocked", write down why, re-rank, and stop. Do not chain into the next item in the same context.

## Anticipate the owner
Goal: the loop picks and finishes what the owner would have asked for, without being asked, and never what they already
said no to. The model below is inferred from repo evidence only. When the owner corrects a pick, sharpen or add one line
here in the same commit, citing the evidence. The memory note can hold the same preference; this table is what the
loop reads.

### Owner-preference model
| Preference | Evidence | What it means for a pick |
|------------|----------|--------------------------|
| Zero cost | Free tiers only (D2, D60 budget, D79 hard caps); paid Waze off by default (D11); Actions minutes saved (D24); local LLM on demand only (CLAUDE.md) | No paid API, no server of ours. A new network call needs a budget or fair-use line in its row |
| Battery thrift | Viewer demand + radio governor (D33); offline downloads on Wi-Fi + charger only (D79); `battery-window.sh`; gap #6 | Every row states its battery cost. Reuse existing wakes; nothing new runs in the background without a governor |
| Privacy first | No backend, E2E (spec); no personal info on GitHub (privacy hooks); public landmarks in fixtures | Prefer on-device. Anything that leaves the phone is sealed. Docs and fixtures use landmarks |
| Minimal UI copy | "No taglines/helper text" (CLAUDE.md); compact 48 dp SOS control (D77); muted SOS as a chip, not a card (D80) | The smallest control that works; settings over prompts; no explanatory text |
| Transient alerts | D76 replaced D74's persistent icon; lesson 10 | Announce a change once (voice/toast); no persistent badge unless the driver must act |
| Consent before alerting others | Crash alert opt-in (D77); lesson 11 | Anything that notifies others automatically is opt-in, default off, and reuses the manual path |
| Safety and the crew first | D73–D80 are all safety; convoy, emotes, quips, crew voice (D49, D53, D65) | Safety rows outrank comfort rows of equal score; a fun crew row is fine every few iterations |
| Real-phone testing as the phone is | One USB phone, often on low battery; never unplug via `dumpsys`, never wipe real data (CLAUDE.md, memory note) | Device checks go through `run-maestro.sh`; low-battery and battery-saver behaviour is test surface, not a reason to skip |
| Verification over throughput | Ledger growth (lesson 15); `Verified:` lines | Burn-down #1 first while the ledger is over ~40 items |
| A "no" is sticky | Widget deferred; transit, reviews, dispatch rejected; Waze persistent state rejected | Never reopen without new evidence; ask in the handoff instead |
| Local relevance | Right on red banned on the island of Montréal (D61); Régie fuel prices, MTMD feeds (D64) | Prefer free official Québec/Canada feeds over global paid ones |

### Proactive pick rule
1. Each session starts with `pnpm loop` and takes the row `node tools/next-gap.mjs` prints. Do not ask the owner which
   item to do.
2. Before starting, test the row against the model. If it breaks a preference (paid, server, persistent badge, extra
   copy, auto-alert without opt-in, reopens a "no"), do not start it: set its Status to `blocked (owner question)`, put
   the question in the handoff, and take the next row.
3. **Restock without prompting.** `tools/check-docs.mjs` fails when fewer than 5 rows are `open`, and
   `tools/next-gap.mjs` prints "research due" when the date in `docs/COMPETITIVE.md`'s title is over 90 days old. Either
   one makes the next iteration a research iteration: refresh COMPETITIVE.md (web-checked, sources linked), score new
   rows with its ranking rule, and re-rank.
4. **Ask ahead.** The handoff names the next row and any owner question that blocks a row in the top five, so the
   owner can answer before the loop gets there.

## Iteration log
| # | Date | Item | Outcome (verified / unverified / blocked) | Evidence (commit, run row) | Lesson |
|---|------|------|-------------------------------------------|----------------------------|--------|
| 0 | 2026-12-01 | Created the loop and the gap ranking | docs only | this commit | Rank by user value under the constraints; verification debt is item 1 |
| 1 | 2026-12-01 | #5 Police-alert fallback (D74) | unverified (Vitest: shape change, 403, blip, kill switch, recovery, cadence; no device run) | this commit | Derive UI state from health already in the store; a pure function made failure and recovery testable without a phone |
| 2 | 2026-12-01 | #3 SOS button (D73) | unverified (Vitest: sealing, removed member, rate limit, auto-stop, inbox; no device run) | this commit | Put the state machine in shared and feed it the clock: repeat, rate limit and timeout tested in ms without timers |
| 3 | 2026-12-01 | Waze down/back-up brief notice (D76) | unverified (Vitest: start, transitions, flap debounce, maneuver defer, ride reset; no device run) | this commit | Model "what the driver was last told", not the raw state: debounce and flap suppression fall out of one comparison |
| 4 | 2026-12-01 | SOS minimal 3 s hold, recipients, opt-in crash countdown, alarm channel (D77) | unverified (Vitest: hold tunable, recipient filter incl. removed member, CrashAlert opt-out/cancel/expiry/no double trigger/passenger; no device run) | this commit | Put consent and recipient choice in pure logic both the button and the crash path share |
| 5 | 2026-12-01 | Meta-review of iterations 0–4 and the LEARNINGS tasks; `pnpm loop`, `check-docs`, `decision-id`, `next-gap` | tooling verified by script runs (see "Meta-lessons iteration 1"); no device | this commit | Prose steps were skipped by every parallel iteration; only checks a script fails on get done |
| 6 | 2026-12-01 | #2 Offline map regions (D79) | unverified (Vitest `packages/shared/test/offlineMaps.test.ts`: tile math, caps, corridor coverage, Wi-Fi/charger policy, stale packs; no device run) | this commit | Read the native module, not the JS typings: three typed methods are missing or broken on Android, which decided the design |
| 7 | 2026-12-01 | Full-screen crewmate SOS, per-sender SOS mute, receiver-side DND request (D80) | unverified (Vitest `packages/shared/test/sosMute.test.ts`: expiry, silent path, suggestion threshold; Kotlin not built here, needs a new dev client) | this commit | Make every new native call optional in the typed module so a JS bundle on an old binary falls back instead of dropping a safety alert |
| 8 | 2026-12-01 | Competitive research + claimed-done audit (`docs/COMPETITIVE.md`), backlog #17–#31, owner-preference model | docs and tooling only (`node tools/check-docs.mjs` ok, `pnpm test:tools`) | this commit | Grep every claim before ranking: the audit found wording drift (#4, multi-stop), not missing features |
| 9 | 2026-12-12 | D132 remembered ETA recipients; then 4 parallel cleanup agents (speed, dead code, bug-fix properties, invariants) and 6 chunk agents over the remaining fix commits | verified: `pnpm verify` green on `integration/cleanup-2026-12-12`; perf 823 -> 53 ms route overlap, verify 28.3 -> 17.6 s; 24 exports + 1 i18n key removed; 28 fix properties (each fails on pre-fix source); 20 invariants held, 3 counterexamples (H5, S4, E2) | branches in PROGRESS "Status 2026-12-12" | Pure-logic fixes were few: 69 of 75 older fix commits had no testable pre-fix failure. Merging parallel branches exposed a conflict-marker commit on main and a test that imported an export the dead-code agent removed |

## Metrics: is the loop making the coding better?
`node tools/loop/metrics.mjs [--batches 5]` (run by `pnpm loop`) reads git history only and writes `.cache/loop-metrics.tsv`.
A batch is one calendar day. Heuristics, not truth: they are cheap, reproducible and comparable across days.

| Metric | Definition | Baseline (2026-12-02) | Target |
|--------|------------|-----------------------|--------|
| rework | share of code commits (older than 24 h, touching a non-doc file) followed within 24 h by a fix/revert/repair commit that touches one of the same non-doc files (docs and `*.md` excluded since 2026-12-02: PROGRESS.md made every fix look like rework) | 33% on 12-01 (was 43% with docs counted); 60% on 11-30 (5 commits) | <= 15% |
| gate-fix | share of those commits followed by a fix naming lint/typecheck/verify/format/CI/check-docs/handoff | 58% (11-23), 8% (11-24), 0% since | <= 5% |
| sweep | share of commits that touch more than 3 files with >= 150 changed lines in i18n/store/PROGRESS (likely swept other agents' hunks) | 16-17% (11-23 to 11-25), 0% since 11-30 | <= 5% |
| trailers | share of commits with a `Verified:` or `Unverified:` line | 0% to 11-30, 25% on 12-01, 0% on 12-02 | >= 80% |
| docs-red | fix commits naming check-docs/handoff (count) | 0 inferable | 0 |
| first-pass | share of registered agents whose FIRST `agents.mjs check` (done-check) passed, by the day of that check (agent ledger) | n/a (ledger starts 2026-12-02; by hand: 4 of 9 feature agents on 12-02) | >= 80% |
| resends | failing done-checks before the first pass + explicit `agents.mjs resend` (+ legacy `Resends: N` commit lines) | n/a (by hand: 5 on 12-02) | 0 |

Honest reading (2026-12-02): gate-fix and sweep fell to ~0 after the guardrails (commit-own hot-file warning, check-docs,
trailers), which is real evidence those rules work. Rework did not improve on the busiest days (83% on 11-23, 43% on
12-01), and trailers are still far below target, so "the agent learns" is only proven for the mechanical checks. Rework
counted doc overlaps until 2026-12-02 (now code files only: 12-01 went from 43% to 33%), and the newest day is excluded until 24 h pass.

Rule: `pnpm loop` prints the last 5 batches and the single worst metric against its target. That metric becomes the next
self-improvement task (a script check, hook or lesson that moves it), logged in the Iteration log with its before/after
value. Do not claim the loop improved quality without a lower number here. Commits should end with `Verified:` or
`Unverified:` so the trailers metric can move.

## Agent mechanisms (how the lead runs subagents; 2026-12-02)
Built from the 2026-12-02 batch: 5 of 9 low-effort feature agents stopped at a tested logic layer, whole-file commits
swept other agents' hunks in i18n/store/companions/engine/PROGRESS, docs went red because ids were cited before their
DECISIONS entry, and device failures were blamed on the network when the phone was locked or a LogBox popup was up.
Each mechanism is a script with a test in `tools/test/`; none relies on an agent reading a rule.

| Mechanism | Prevents / measures | How the lead uses it |
|-----------|---------------------|----------------------|
| `tools/done-check.mjs Dnn [-- paths] [--at sha]` | "Done" = DECISIONS entry, shared logic with a test, a NEW shared export that `apps/mobile/src` imports (directly or through a caller the app imports), every `t()` key of the feature in en/fr/ru, PROGRESS mention; WARN for testID, ledger item, gaps line. Calibrated on history: the logic-only commits of D81, D89, D90, D91 fail `wired`; their wiring commits and D83–D99 at HEAD pass | Agents paste its last line in their report. `pnpm loop` runs it for every id in the last 10 subjects and prints FAIL lines |
| `tools/agent/agents.mjs start <id> --task … --model … --effort … --decision Dnn [--owns …] [--worktree]` | Hand-written preambles that drift. Prints the preamble: definition of done with the exact done-check command, the commit rule for its mode, other open agents and their files, the most common first-pass failures of recent agents (from the ledger, so the prompt sharpens itself), all `LEARNINGS.md` L-rows, and known device fixes for device tasks. `--reserve "<title>"` claims a DECISIONS id | Run it for every subagent and paste the output above the task text. After the agent reports: `agents.mjs check <id>` (records pass/fail; the first result is first-pass, each fail before a pass is a re-send), then `agents.mjs end <id>` |
| Agent ledger (`<git common dir>/crewmap-agents/ledger.jsonl`, shared by worktrees) | first-pass rate, re-sends, per type/model/effort rates. `agents.mjs stats`; `agents.mjs suggest feature` names the cheapest model/effort with >= 80 % first pass over >= 3 agents | Pick the model `suggest` prints (it also warns at `start` when a cheaper config already clears the bar). `pnpm loop` prints both |
| Worktree agents + `tools/agent/land.sh <branch>` | Hunk sweeping, exactly: each agent commits in its own worktree (Agent tool `isolation: "worktree"`; `pnpm i` there took 7 s). `land.sh` cherry-picks the branch onto the main checkout, union-merges conflicts in i18n `xx.ts`, `PROGRESS.md`, `DECISIONS.md`, regenerates `UNVERIFIED.md`, refuses a key given two values (`tools/agent/i18n-dupes.mjs`) and aborts cleanly on any other conflict or a dirty target file | Feature agents run in worktrees with `--worktree` at `start`. Land each branch when its agent reports, then `pnpm verify`. Hooks are shared (`core.hooksPath`); a worktree has no `.tools/` or `.secrets/`, so `tools/env.sh` and `tools/privacy/check.mjs` fall back to the main checkout's (before this, the privacy hook printed "skipped" in a worktree, and cherry-picks never run pre-commit). The preamble tells worktree agents to `pnpm i` first. Device work and Metro stay in the main checkout |
| `commit-own.sh` guard (`agents.mjs guard`) | Shared-checkout fallback: with `CREWMAP_AGENT=<id>`, refuses a path another open agent declared and any hot file (i18n, store/companions/engine, PROGRESS/DECISIONS/UNVERIFIED/PRODUCT-GAPS) while other shared-checkout agents are open. The lead (no id) and worktrees are never refused | Agents in the shared checkout leave hot-file edits uncommitted and list them; the lead commits them once the others are done |
| `check-docs` pending ids | A cited id with a fresh reservation prints `pending:` instead of failing, so docs stay green mid-batch; done-check still fails a feature whose entry never lands | Nothing to do; reserve ids with `decision-id.mjs reserve` or `agents.mjs start --reserve` |
| `tools/device/failure-sig.mjs` + `tools/device/known-fixes.tsv` | Misattributed device failures. One signature per failed flow in a fixed precedence (locked > maestro-driver > app-crash > metro-bundle > app-left > logbox-overlay > network-suspect > element-timeout), history in `.cache/device-failures.tsv`, "seen before N x" plus the known fix; a signature that recurs after its fix date is flagged "the fix did not hold" | `run-maestro.sh` prints it after a failed run; `pnpm loop` prints the top 3 of 30 days. Diagnose a new signature once, then add its line to `known-fixes.tsv` |

## Meta-lessons
Every iteration must edit this list. Seeded from `docs/LEARNINGS.md`.

1. **Make device state explicit.** Run the precondition checks (Metro, adb reverse, variant, dev sheet) before any device
   run. A hidden precondition costs more than the fix itself (LEARNINGS root cause 1).
2. **No evidence, not verified.** Only a run-history row or a test counts. Screenshots are for visual checks only, because they cost the most tokens.
3. **Flows start from a known screen** and address their own data through dev links, never by list position (flows 03/06).
4. **One item, one commit, one device owner.** Big batches and parallel agents create unverified surface faster than one
   phone can check it (root cause 6).
5. **Never retry until green.** Record flakes in the run history and fix the cause.
6. **Resume facts have one home:** the PROGRESS handoff section. Don't spread them over memory notes and session docs.
7. **Low-effort agents get only rows marked Agent-safe: yes,** with the test file named up front.
8. **Privacy beats speed.** Never use `--no-verify`. Use public landmarks in fixtures.
9. **Concurrent agents touch shared docs:** re-read DECISIONS/loop numbering just before writing, and stage only your own hunks.
10. **Notify on change, not on state.** For driver-facing status, ask "does the driver need to act?" first; if not, announce transitions briefly instead of showing a persistent badge (D76 replaced D74's icon).
11. **Escalation needs consent and one path.** Anything that alerts other people automatically is opt-in, default off, and reuses the manual send path (same recipients, same rate limits) rather than a second sender.
12. **A rule nobody's script checks is a suggestion.** Iterations 1–4 all skipped steps 5 (ledger), 7 (re-rank) and 8
    (PROGRESS, `Verified:` lines). Every loop step now has a line in `tools/check-docs.mjs` or `pnpm loop`; add the check
    in the same commit as any new rule.
13. **Claim shared numbers atomically.** Two agents took D75 at once; one renumbered to D77 mid-flight and D75 is now a
    hole. "Re-read before writing" (lesson 9) loses the race; `tools/decision-id.mjs reserve` does not.
14. **Generated files are read-only.** D74 hand-added a ledger line that the next regeneration silently deleted. The
    generator now keeps such lines under "Manual" and check-docs fails on them.
15. **Parallel safety work multiplies unverified surface.** One day added 14 ledger items and zero device rows. When
    `pnpm loop` shows more than ~40 open ledger items, pick #1 (device burn-down) before any new `open` feature.
16. **Typings are a promise, the native module is the contract.** D79: `invalidatePack` is typed but absent on Android,
    `resumePackDownload` loses its bounds after a restart, and the SDK ignores network type. Grep the `.kt`/`.swift` for
    every third-party method a feature depends on before designing around it, and record the gaps in DECISIONS.
17. **New native calls ship to old binaries first.** Metro hot-loads JS onto a dev client built before the Kotlin
    exists (D80). Type new native-module methods as optional, expose `available()`, and keep the previous path as the
    fallback, so a safety alert degrades to the old behaviour instead of throwing in the receive handler.
18. **A backlog that runs dry stops the loop.** Rivals ship every few months (Waze Jan 2026, Life360 Mar 2026); a
    backlog written from memory misses them. Keep at least 5 open rows (check-docs) and refresh COMPETITIVE.md every
    90 days (next-gap), so the next pick never waits for the owner.
19. **Measure the agent, not just the commit.** Git history cannot show a re-send or which model needed one. The agent
    ledger can: every lead `agents.mjs check` is a data point, and the next preamble quotes the most common failure
    back to the next agent. Choose models from `agents.mjs suggest`, not from habit.
20. **Isolate, don't attribute.** Nothing in a shared checkout records which agent wrote a hunk, so a warning cannot
    stop a sweep and a classifier would only guess. Feature agents get worktrees and `land.sh` does the merge.

21. **Every pure-logic bug fix ships with a fast-check property that fails on the pre-fix source** (seed 20261212, < 1 s), added to the fix table at the end of `docs/LEARNINGS.md`. Native, UI and build fixes are exempt; say why in the table's skipped list.
22. **Parallel cleanup agents need a merge check, not just their own green verify.** Run `pnpm verify` on the merged branch: here it caught a test depending on an export another agent deleted, and conflict markers already committed on main. Agents also need the toolchain on PATH (worktrees have no `.tools`); say where node is in the prompt.
23. **Property tests found 3 real counterexamples in 20 invariants** (hazard merge tie, score above 100 on a backwards clock, newest ETA target evicted on equal timestamps). Invariant checks beat bug-archaeology: more yield per agent than mining old fixes.

### Meta-lessons iteration 1 (2026-12-01, review of iterations 0–4)
What the parallel agents got wrong, the evidence, and the guardrail that now catches it:

| Failure | Evidence | Guardrail |
|---------|----------|-----------|
| DECISIONS id collision | D75 used by two in-flight agents (Waze notice and SOS/crash); renumbered to D76 and D77 while uncommitted; D75 never landed | `tools/decision-id.mjs reserve` (atomic `mkdir` in the git common dir, shared by worktrees); check-docs fails on duplicate ids and on code citing a missing Dnn |
| No PROGRESS section | D72, D73, D74, D76, D77 committed without one | check-docs: every DECISIONS entry dated on/after 2026-12-01 must be mentioned in PROGRESS.md (backfilled in this commit) |
| Hand-edited generated ledger | db36423 added a line to UNVERIFIED.md; regeneration dropped it | `unverified.mjs` keeps unknown lines under "Manual" and warns; check-docs fails on drift or open Manual items |
| Unverified iteration missing from ledger | iterations 2–4 marked unverified; no D73/D76/D77 items | check-docs: each unverified loop row's Dnn must appear in UNVERIFIED.md |
| Re-rank step skipped | re-rank log had 1 line for 5 iterations | check-docs: re-rank lines ≥ loop rows; PRODUCT-GAPS Status column parsed by `next-gap.mjs` |
| Handoff stale | last section is D71; last handoff 2026-11-25 (line 99) | `check-handoff.mjs` runs in `pnpm loop` and fails red every time until fixed |
| `Verified:` lines missing | only db36423 of the last 8 commits has them | `trailer-report.mjs` reported in `pnpm loop`; a report-only commit check is task 21 |
| Unchecked claims in loop rows | rows say "Vitest: …" with no command output; verify itself is green (`pnpm verify`, 18 s) | `pnpm loop` runs verify first; rows cite a test file name |
| Trailer drift | last 40: 21 Sonnet, 9 Opus, 10 none; `Claude-Session` on 7 | report-only until the owner picks a policy (LEARNINGS open question 1) |
| Stale memory note | handoff note says android/ is prebuilt for PREVIEW; `tools/android-variant.sh` says `dev` | proposed CLAUDE.md line: trust scripts over memory notes for machine state |
| LEARNINGS tasks marked done by commit message | 09e59a6/f74f2e2 did 1, 5, 8–13, 17; 2, 3, 4, 6, 7, 14, 15, 16 are not done (no lock.sh, no device-runs.tsv, no reset_home, no allowlist entry) | the task list now has a status table checked by file/behaviour, refreshed in each meta iteration |
