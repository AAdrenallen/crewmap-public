# Workflow learnings (2026-12-01)

How the Claude-driven workflow on this repo loses time, tokens and trust, and what to change. Built in three passes
from repo evidence (git history, `.cache/` and `.launch/` logs, Maestro output, docs, the agent memory notes).
Actionable items: `docs/LEARNINGS-TASKS.md`. Nothing here was re-run on the phone (another agent owned the device).

## Friction log

Pass 1 list, corrected by passes 2 and 3 (see "How the list changed" at the end of this section).

| # | Friction | Evidence |
|---|----------|----------|
| F1 | **Dev and preview apps shared the `crewmap` scheme.** Every `crewmap://dev/...` link opened the Android app chooser instead of the dev app. Result: 8 of 8 flows failed in the 2026-11-30 21:36 run, which looked like broken flows. | `.launch/maestro-out/2026-11-30_213607/*/logs/device-logcat.txt`: `START ... dat=crewmap://dev/... cmp=android/com.android.internal.app.ResolverActivity`. The fix (`crewmapdev`, 5d14453) landed at 23:56 the same day, after that run. |
| F2 | **The Expo dev client tools sheet covers the app.** It appears after every Metro relaunch, and again mid-run (shake from a notification vibration). Flows needed `dismiss_devmenu` before and after replays, and `openLink` instead of `launchApp`. | 033e7e9 message; `apps/mobile/.maestro/subflows/dismiss_devmenu.yaml` matches on the text "Fast Refresh"; `.launch/maestro-prep.yaml` taps "Continue". |
| F3 | **Flow 03 (trip detail) has failed for a week, each time at a later step.** | `.cache/run-maestro.log` 11-25: `"Hard brake"` not found. `.launch` run 11-30: `trip-row-0` (scheme, F1). `.cache/maestro` 12-01 01:14: `trip-map` not visible. SESSION-REVIEW-2026-11-26 asked for a git bisect. It was never done, and the memory note still carries it. |
| F4 | **Flow 06 (driving emote popup) fails as well** (`emote-popup` not visible), from 11-25 to 11-30. | `.cache/run-maestro.log`; `.launch/maestro.log`. |
| F5 | **Fixes are committed without a passing run recorded after them.** 033e7e9 ("Device flows: ...") was committed 01:15:38. The only run log before it (01:14:13) shows flow 03 failing. No later log exists, because `run-maestro.sh` wipes `.cache/maestro/` on every run. | `git log --format=%ci 033e7e9`; mtime of `.cache/maestro/maestro.log`; `rm -rf "$OUTDIR"` in `tools/device/run-maestro.sh`. |
| F6 | **Flows run against the owner's real app data.** Replays add fake trips to the real history. Flow 03 assumes `trip-row-0` is the replayed trip. Demo crews were left orphaned on failed joins until 033e7e9. State builds up from run to run. | Memory note "device testing"; `apps/mobile/src/core/devReplay.ts` has no dev/replay tag on trips; 033e7e9 demo-crew cleanup. |
| F7 | **Two adb binaries are on PATH.** The launcher that starts Claude (`.launch/start-crewmap.ps1`) puts the Android Studio SDK `adb` on PATH and never sources `tools/env.ps1`. The memory note says a second adb server makes adb hang. Agent commands that skip `source tools/env.sh` get the wrong adb. | `.launch/launch.log` (`--- adb:` resolves to the Android Studio SDK); the memory note on device testing; `tools/env.sh` sets `$ADB` to the portable copy. |
| F8 | **An edit to a running script crashed the one-click launcher.** It died with `syntax error near unexpected token ')'` at line 25 after the suite finished: bash reads scripts lazily, and the file had been edited while it ran. The launcher also passes `--test-output-dir/--format/--output` to `tools/device/run-maestro.sh`, which already sets them. | Tail of `.launch/maestro.log`; `.launch/run-maestro.sh`. |
| F9 | **The launchers live in git-ignored `.launch/`.** Two untracked `.cmd` files at the repo root call into it, so nobody reviews or versions the scripts the owner actually clicks. | `git status` (`?? publish-preview.cmd`, `?? run-maestro.cmd`); `.gitignore` has `.launch/`. |
| F10 | **Dev and preview builds overwrite each other's native folder.** `android/` holds a single prebuild. The launcher's dev-client build cleared the preview prebuild (`Clearing android`), so the next preview publish must prebuild and rebuild again. Each switch costs minutes, and nothing says which variant is on disk. | `.launch/maestro.log` lines 1-20; memory handoff ("android/ is prebuilt for PREVIEW"). |
| F11 | **Preview publish failures are opaque.** The 11-29 `publish-preview.ps1` run logged only `build APK failed (exit 1)`, because Gradle output goes to the console and not to the transcript. | `.launch/publish.log`; the `Run 'build APK'` line in `.launch/publish-preview.ps1`. |
| F12 | **Leftover Gradle daemons and memory pressure.** The lead reported background builds killed for low memory. No log evidence of a kill was found. Related signs: `2 busy Daemons could not be reused` in the launcher log, and memory notes requiring `--max-workers=3` and big apps closed, plus a codegen race on parallel workers. | `.launch/maestro.log` line 25; memory handoff "Build gotchas". |
| F13 | **The error gate flags known, accepted warnings.** `location start deferred until foreground` is deliberately non-fatal (54d1370), yet it fails runs. So do Reanimated and expo-router `presentation` warnings. Every run then needs manual triage of "errors=1". | `.cache/run-maestro.log` (23 lines), `.cache/test-errors.txt`, `tools/device/error-allowlist.txt`. |
| F14 | **Unverified-on-device work piles up.** "Unverified / Not verified" appears 34 times in `docs/PROGRESS.md`, spread over 10 sections. There is no single checklist, and nothing gets ticked off. | `grep -c` on PROGRESS.md; SESSION-REVIEW "Nothing from this list has been seen on a phone". |
| F15 | **Report claims can't be checked after the fact.** Status sections and commits make claims ("100% tests green", "worstCaseTris = 14,620", "600+ group scenes") with no command or exit status recorded, so a later agent cannot tell what was run. One spot check held (CrewmapSyncTaskService exists). The issue is traceability, not proven falsehood. | PROGRESS.md "Status 2026-11-28" sections; d0afb20/5b1e85c messages. |
| F16 | **Commit trailers are inconsistent.** Of the last 80 commits, 28 have no trailer, 27 say Sonnet, 25 say Opus, and 2 have `Claude-Session`. This commit is a live case: it was written by an Opus agent and carries the Sonnet trailer it was told to use. | `git log -80 --format=%(trailers)`. |
| F17 | **The docs disagree on the subagent model.** CLAUDE.md Conventions says "Subagents ... (Opus, low effort)". The memory note says Sonnet/low "until told otherwise". This probably explains part of F16. | CLAUDE.md; agent memory note "subagent model". |
| F18 | **Resume docs drift.** CLAUDE.md says the latest "Status … (handoff)" section is at the end of PROGRESS.md. The last one is at line 99 of 250, dated 2026-11-25. The memory index says "State handoff 2026-11-25" while the note says 2026-11-26 and claims "nothing pushed / no preview". SESSION-REVIEW-2026-11-26 is a third resume doc. A resuming agent reads all three and reconciles them by hand. | `grep -n handoff docs/PROGRESS.md`; agent memory index and note. |
| F19 | **CLAUDE.md still lists a raw `maestro test --exclude-tags destructive apps/mobile/.maestro` command.** It skips the adb precheck, the a11y-settings snapshot and error collection, so agents can bypass the standard run by accident. | CLAUDE.md "Device tests:" line next to the `run-maestro.sh` line. |
| F20 | **Throwaway edit scripts.** On 11-26, 22 string-replace scripts (`.cache/edit-*.cjs`, `ed*.mjs`, `fix-*.cjs`) were written instead of using the Edit tool. That means unreviewed one-shot code, extra tokens to write it, and no diff preview. | `ls .cache/*.cjs .cache/*.mjs`. |
| F21 | **`.cache/` is a dumping ground.** It holds 18 `phoneN.png`, 7 `sN.png`, 6 sprite screenshots and 10 Maestro logs from different eras. Screenshots are the costliest thing to read, and `du -sh .cache` did not finish in 120 s. No "latest run" pointer exists. | `ls .cache`. |
| F22 | **No device lock.** Only a convention ("another agent owns the device") stops two agents from running adb, Maestro or Metro relaunches at the same time. `dev-relaunch.sh` force-stops the app and clears logcat unconditionally. | `tools/dev-relaunch.sh`; this task's brief. |
| F23 | **`run-maestro.sh` doesn't check Metro or the Maestro driver.** If Metro is down, the dev client shows a red screen and every flow fails on its first id. It never runs `adb forward --remove-all`, although the memory note asks for it before runs. | `tools/device/run-maestro.sh` (adb precheck only); memory handoff "Device testing". |
| F24 | **No single verify command.** Lint, typecheck, test, stub check and privacy check are separate commands with verbose output. Agents run a subset, or paste long logs. | Root `package.json` scripts. |
| F25 | **Feedback loops are slow.** A full suite takes about 12 to 15 min (flow 06 alone 1 to 3 min). Every relaunch starts Metro with `--clear`. A dev-client build takes 2.5 min, plus prebuild. | `.cache/run-maestro.log` timings; `tools/dev-relaunch.sh`; `.launch/maestro.log` "BUILD SUCCESSFUL in 2m 33s". |
| F26 | **Commits are very large.** The largest are 5b1e85c (135 files) and 6db6fa0 (106 files). Merge commits come from parallel worktree agents. Bisecting (F3) is much harder when one commit mixes UX, perf and assets. | `git log --shortstat`. |
| F27 | **Unpushed work.** `main` is 8 commits ahead of `origin/main`, and the preview release lags further behind. | `git status -sb`. |

### How the list changed (passes 2 and 3)
- **Corrected:** pass 1 blamed the 8/8 failure run on cascade state (one failing flow leaving a sheet open). The
  timeline shows the run predates both the scheme fix and the run-maestro rewrite, and logcat shows the app chooser.
  That makes F1 the cause. Cascade state is still a real risk (F6), but no log proves it caused a run failure.
- **Downgraded:** "background builds killed by low memory" has no log evidence (F12 says so). "Agent reports with
  unchecked claims" became "unverifiable claims" (F15).
- **Dropped as low value:** the stale self-hosted runner checkout under `.tools/gh-runner/_work` still has old
  `crewmap://` flows. It is git-ignored, ripgrep skips it, and the next CI job refreshes it. The a11y-settings reset is
  already mitigated (snapshot and warning in `run-maestro.sh`).
- **Kept as a lesson only:** the scheme collision is fixed. The lesson is "every variant gets its own scheme and
  package; check `cmp=` in logcat when links misbehave".
- **Added in pass 2:** F5, F17, F19, F22, F23, F24 (missing from pass 1). **Merged:** "dev menu" items into F2, and
  "docs drift" into F18 and F19.

## Root causes
1. **Device state is implicit.** These are all invisible to the agent until a flow fails: which app variant is
   installed, which `android/` prebuild is on disk, whether Metro is up, whether the dev sheet is open, which adb
   server is running, and what real data has built up (F1, F2, F6, F7, F10, F23). Fix: make every precondition a
   scripted check that fails fast with one line.
2. **Each run leaves no durable evidence.** Wiped output directories, Gradle output missing from transcripts, and
   commit messages without the commands that were run make "verified" unprovable (F5, F11, F15, F21). Fix: an
   append-only run history and a `Verified:` line convention.
3. **Flows are coupled to the previous screen and to real data.** No flow starts from a known screen, and flows find
   "their" trip by position (F3, F6). Fix: a reset subflow, and replay-created items addressed by a dev link rather
   than by list index.
4. **Resume knowledge is spread over CLAUDE.md, PROGRESS.md, SESSION-REVIEW and memory notes,** with no owner for
   each fact (F17, F18, F19). Fix: one handoff section, always last, and a script that checks it.
5. **The workflow scripts live outside version control or review** (`.launch/`, the `.cache` edit scripts) (F8, F9,
   F20).
6. **Throughput was prioritised over verification.** Big batched commits and parallel agents produce more
   unverified surface than one phone can check (F14, F26, F27).

## Improvements ranked
Value is time, tokens or trust saved per week. Effort is for one agent. Task numbers refer to `LEARNINGS-TASKS.md`.

| Rank | Improvement | Value | Effort | Task |
|------|-------------|-------|--------|------|
| 1 | Start Claude with the repo env (`tools/env.ps1`) so the portable adb, node and maestro win, and say "prefix device commands with `source tools/env.sh`" in CLAUDE.md | High (adb hangs cost whole sessions) | XS | 1 |
| 2 | `run-maestro.sh` preconditions: Metro up, `adb reverse`, `adb forward --remove-all`, Maestro driver stopped, dev app installed, device lock | High | S | 2, 3 |
| 3 | Append-only run history (`.cache/device-runs.tsv`) written by `run-maestro.sh` (date, commit, dirty flag, flow, result) | High (makes "verified" provable, gives flake rates) | XS | 4 |
| 4 | `pnpm verify`: lint, typecheck, test, stubs and privacy, failure-only, one summary line | High (frequency) | S | 5 |
| 5 | Allowlist the deliberate "location start deferred" warning | Medium | XS | 6 |
| 6 | Reset-to-home subflow at the start of every flow (dismiss the dev sheet, close sheets, `dev/goto?path=/`) | High | S (needs device to verify) | 7 |
| 7 | Handoff check script: the last `## ` heading of PROGRESS.md must be a `Status YYYY-MM-DD (handoff)` no older than the newest commit touching `apps/` or `packages/` | Medium | S | 8 |
| 8 | Unverified ledger: generate `docs/UNVERIFIED.md` from PROGRESS.md "Unverified" bullets, so the device agent works through one list | Medium | S | 9 |
| 9 | Version the launchers (`tools/launch/`), wrap bodies in `main "$@"` (safe to edit while running), capture Gradle output in the publish transcript, remove the duplicate Maestro flags | Medium | S | 10, 11 |
| 10 | Variant stamp: a script that says which variant `android/` is prebuilt for, and refuses a build of the other one without `--switch` | Medium | S | 12 |
| 11 | Trailer report (read-only): list commits since a ref whose trailers are missing or inconsistent | Low/Medium | XS | 13 |
| 12 | Replay trips tagged as dev, and a `dev/goto?path=/trips/last-replay` link so flow 03 stops depending on `trip-row-0` | High for F3/F6 | M (app source + device) | 14 |
| 13 | Bisect flow 03 and flow 06 with the run history in place | High | M (device) | 15 |
| 14 | Research how to turn off the dev-client tools sheet at launch and the shake gesture, citing the package source | Medium | S | 16 |
| 15 | `.cache` hygiene script (old screenshots, edit scripts, stale logs; never gradle/pnpm/npm stores) | Low | XS | 17 |
| 16 | Commit-message convention `Verified:` / `Unverified:` lines (CLAUDE.md text below) | Medium | XS (docs) | — |

## Rejected ideas and why
- **Automatic retry of failed flows until green:** this hides flakes. The run history (task 4) shows flake rates
  instead.
- **Maestro Cloud or hosted device farms:** the flows need the dev client against local Metro and real OEM overlays.
  Uploading builds also conflicts with the privacy rule, and it adds cost.
- **Screenshots as the verification record:** this costs the most tokens. Use Maestro text output, `dev/state` JSON
  and junit instead. Screenshots only for visual design checks.
- **Making every CMERRLOG warning fail the run, or silencing all of them:** both are policy calls (see Open
  questions). Only the deliberate warning gets allowlisted.
- **A commit-msg hook enforcing a specific trailer:** it would block the owner's own trailer-less commits, and the
  policy is undecided (F16, F17).
- **More parallel device agents:** the phone is a single resource. Parallelism belongs in code and test work, with
  one device owner per session.
- **`--no-verify` or editing the privacy lists to get a commit through:** never. Change the text instead.
- **Speeding replays further to shorten flows (for now):** it is unknown how the trip and event pipeline behaves at
  higher speedups, and a faster replay that silently drops events would hide bugs. Measure with the run history first.
- **Deleting accumulated fake trips automatically:** this needs the owner's yes (memory note), so it is an open
  question.

## Open questions for owner
1. **Trailers:** should each commit name the model that actually wrote it (Opus lead, Sonnet subagent), or one fixed
   trailer? Should `Claude-Session` be on every commit? (F16)
2. **Subagent default:** CLAUDE.md says Opus/low and the memory note says Sonnet/low. Which one wins, and should the
   loser be edited? (F17)
3. **Test data:** keep running flows against the dev app that holds real data? Alternatives are a separate test
   profile, a throwaway install, or an emulator (RAM/CPU budget alongside Gradle and Metro). (F6)
4. **Cleanup:** may the accumulated fake replay trips and demo crews in the dev app be deleted? (F6)
5. **Warnings policy:** should known library warnings (Reanimated layout-animation transform, expo-router
   `presentation`) fail device runs until fixed, or be reported as a separate warnings tier? (F13)
6. **Launchers:** may the root `.cmd` launchers and `.launch/` scripts move into versioned `tools/launch/` (they
   contain only repo paths)? Task 10 assumes yes but leaves the `.cmd` files in place.
7. **Push and preview cadence:** push `main` (8 ahead) and publish a preview after each phase, or batch? (F27)
8. **Commit size:** is "one feature per commit, no mixed asset/perf/UX commits" acceptable even when agents run in
   parallel? (F26)
9. **Device time:** should a fixed slot per session go to working through `docs/UNVERIFIED.md` before new features
   are added? (F14)

## Proposed CLAUDE.md additions (text only; CLAUDE.md not edited)

Under **Commands**:
```
- Device commands: always `source tools/env.sh` in the same Bash call (portable adb; a second adb server hangs adb).
- Device runs only through `bash tools/device/run-maestro.sh` (never raw `maestro test`); history in
  `.cache/device-runs.tsv`. Hold the device lock (`tools/device/lock.sh`) for any adb/Metro/Maestro work.
- `pnpm verify` before every commit (lint, typecheck, test, stubs, privacy; failure-only).
```
Replace the "Device tests: `maestro test ...`" line with the `run-maestro.sh` line above.

Under **Conventions**:
```
- Commit messages end with `Verified: <command> (<result>)` lines and `Unverified: <what, where>`; claim "works on
  device" only with a passing run-history row at that commit.
- One feature per commit; flows fixed only after a recorded failing run and committed only with a recorded passing run.
- Never edit a script while it runs; scripts wrap their body in `main "$@"`.
- Use the Edit tool, not throwaway string-replace scripts; scratch files go to the session scratchpad, not `.cache/`.
- Each app variant has its own package and URL scheme; when a deep link misbehaves, check `cmp=` in logcat first.
```
Under the resume paragraph at the top:
```
The handoff is the LAST section of docs/PROGRESS.md (`node tools/check-handoff.mjs` verifies it); update it, not new
SESSION-REVIEW files. Device-unverified items live in docs/UNVERIFIED.md.
```

## Meta-review (2026-12-01): parallel loop iterations
Second-order review of iterations 0–4 of `docs/IMPROVEMENT-LOOP.md` and of the tasks above. The full table (failure,
evidence, guardrail) is "Meta-lessons iteration 1" in IMPROVEMENT-LOOP.md; task status is at the end of
LEARNINGS-TASKS.md. Short version: every prose step that no script checked was skipped by every parallel iteration
(PROGRESS section, ledger, re-rank, `Verified:` lines, handoff), and the one shared counter (DECISIONS ids) collided.
New scripts: `pnpm loop`, `tools/check-docs.mjs`, `tools/decision-id.mjs`, `tools/next-gap.mjs`; the ledger generator no
longer drops hand-added lines.

### Proposed CLAUDE.md changes (text only; CLAUDE.md not edited)
Under the resume paragraph at the top, replace "first `git pull`, then read …" with:
```
**Resuming a session:** `git pull`, then `pnpm loop` (verify, ledger, doc checks, handoff, next gap, top device checks).
Machine state (android/ variant, unpushed commits, ledger size) comes from scripts, not memory notes; memory notes hold
owner preferences only.
```
Under **Commands**:
```
- `pnpm loop` — one pass of the improvement loop's bookkeeping; red `docs`/`handoff` lines are fixed before new work.
- `node tools/decision-id.mjs reserve "<title>"` — claim a DECISIONS number before citing it anywhere (shared by worktrees).
```
Under **Conventions**:
```
- Every new rule ships with the script check that enforces it (in `tools/check-docs.mjs`, `pnpm loop` or a hook).
- `docs/UNVERIFIED.md` is generated: record unverified items as bullets in PROGRESS.md and run `node tools/unverified.mjs`.
- A feature commit adds its PROGRESS section, ledger items and PRODUCT-GAPS re-rank line in the same commit;
  `node tools/check-docs.mjs` prints ok before committing.
- Parallel agents commit with explicit paths (`git commit --only -- <paths>`), never with whatever else is staged.
```
Fix the subagent line (open question 2 is still open; pick one and delete the other source):
```
- Subagents only for simple, isolated, test-backed leaf tasks (model and effort per the owner's latest instruction in
  the memory note; currently Sonnet, low).
```

## Device and parallel-agent lessons (2026-12-02)
| # | Lesson | Evidence / guardrail |
|---|--------|----------------------|
| L1 | **Check the screen and lock state before blaming the network or the app for a device-flow failure.** A locked or dozing phone makes every flow fail on its first id, which looks like a broken app or a bad Wi-Fi link. | Flow 09 timed out on 2026-12-01 and was first blamed on 33% Wi-Fi loss. Look at `dumpsys power` / `dumpsys window` (awake, keyguard) first; `run-maestro.sh` keeps the screen on over USB. |
| L2 | **A failing Maestro wait: first confirm whether the element or data was really absent** (the time limit was too short for a slow render, or the data was never produced) before changing app code. Re-run the one flow with a longer wait or dump the state (`dev/state?action=dump`) and decide from that. | Flow 03 (`trip-map`, hard-brake rows) failed at a different step each week (F3); app fixes were made without establishing which case it was. |
| L3 | **Only one agent uses the phone at a time.** Two agents running adb, Maestro or a Metro relaunch together force-stop each other's app and clear each other's logcat. | F22 (no device lock); the lead hands the phone to one agent and the others do JS-only work. |
| L4 | **Parallel agents' whole-file commits sweep other agents' hunks** in shared files (i18n `en/fr/ru.ts`, `store.ts`, `PROGRESS.md`, ledger docs): `git commit --only <file>` takes the whole working-tree file. Stage hunks (`git add -p` equivalent) or leave shared files to one agent (the lead) at the end. | `tools/commit-own.sh` now warns when a listed shared hot file (`i18n/*.ts`, `store.ts`, `PROGRESS.md`) has more than `COMMIT_OWN_HOT_LINES` (default 120) changed lines, and prints its diffstat; test `tools/test/commit-own.test.mjs`. It cannot know whose hunks they are, so the warning asks you to read the diff. |
| L5 | **A feature prompt must say "wired end-to-end in the app (UI, strings, triggers), or it is not done".** Low-effort agents otherwise stop at a tested logic layer and report the feature as committed. | 2026-12-02: 5 of 9 low-effort feature agents (D81, D82, D90, D89, D91) stopped at logic and needed a second message. The lead's feature prompt template now includes the line; first-pass completeness is tracked as the loop's "re-send" metric. |
| L6 | **Every commit says what was checked.** `tools/commit-own.sh` refuses a message without a `Verified:` or `Unverified:` line. | Loop metric "trailers" was the worst (0–25 % on 2026-12-01/02); test `tools/test/commit-own.test.mjs`. |
| L7 | **Done means `node tools/done-check.mjs Dnn` passes,** not "tests green". Run it before reporting and paste its last line. | It fails `wired` on the logic-only commits of D81, D89, D90, D91 and passes their wiring commits (test `tools/test/done-check.test.mjs`). |
| L8 | **Cite a decision id only after reserving it,** and write its DECISIONS entry before you report. | check-docs shows a reserved id as `pending`; done-check fails `decision` until the entry exists. |
| L9 | **Classify a device failure before fixing it:** read the `failure-sig:` line run-maestro prints (lock screen, LogBox and driver death outrank network). | `tools/device/failure-sig.mjs`, `tools/device/known-fixes.tsv`; test `tools/test/failure-sig.test.mjs`. |
| L10 | **Guard CPU, RAM and battery in every UI/core change:** use `useActiveInterval` (never raw `setInterval` in UI), arm background timers only while active items exist, never subscribe to whole `s.nav` at 1 Hz (select atomic fields or booleans), and never mount duplicate `<VectorSource>` tilesets. | `tools/loop/perf-hygiene.mjs` runs in `pnpm loop`; 2026-12-02 audit caught 1 Hz `Home`/HUD re-renders, 8x duplicate `mapbox-streets-v8` sources, and 3 idle timers. |
| L7 | **Agent worktrees start at a stale commit: an agent's first step is `git merge --ff-only main`** (or `git rebase main`), and before reporting it rebases again so `land.sh` sees no conflict. | Wave 1 (2026-12-02): all 5 worktree agents found an old base (one had no `tools/`); D103 needed a rebase after D102 landed. `agents.mjs check` run before that rebase recorded a false first-pass failure: the lead runs `check` only after a successful land. |
| L11 | **Run adversarial verification on native clamps, SQLite column names, WebRTC glare, and Three.js disposal before shipping.** | 2026-12-03 adversarial sweep caught: `db.ts` `SELECT k, v FROM kv` (columns are `key, value`, aborting retention purge), `AlertBubble.kt` clamping persistent bubble to 15 s, `PostcardDiorama3D` leaking cloned Three.js materials, and a naive `rtc/android.ts` `disconnect()` cleanup that would have broken offer/glare. Guarded in `tools/loop/perf-hygiene.mjs` (checks 4 & 5). |
| L12 | **Expo re-embeds `app.config` during the native build (Gradle / xcodebuild), not only at prebuild: every env var the config reads (`APP_VARIANT`, `MAPBOX_PUBLIC_TOKEN`, `IOS_BUILD_NUMBER`) must be set for the native build step too.** Check the built artefact, not the prebuild. | iOS 1.0.11 shipped an empty token (grey map, no search/ETAs) and the dev identity; local preview APKs embedded `app.crewmap`. Guard: `tools/release/check-embedded-config.mjs` runs in the iOS workflow and in `publish-preview.sh` (+ `tools/test/check-embedded-config.test.mjs`). |

## Fix regressions as properties

Past pure-logic bug fixes, each turned into a fast-check property (fixed seed `20261212`, < 1 s per file) that fails
against the pre-fix source (`git checkout <fix>^ -- <file>`, re-run, restore) and passes now. Files:
`packages/shared/test/fixes.property.test.ts`, `packages/p2p/test/fixes.property.test.ts`,
`packages/hazards/test/fixes.property.test.ts`. New pure-logic fixes add a property here.

| Fix commit | Bug | Property (test file › name) |
|---|---|---|
| b0a88f8 | `destination` returned lng outside [-180, 180) for unwrapped input | shared › destination keeps lng in [-180, 180) |
| b0a88f8 | `polylineChunks` with a negative pad shrank boxes below the line | shared › polylineChunks boxes contain every point |
| b0a88f8 | `decodePolyline` decoded a half point from a truncated string | shared › decodePolyline on a truncated string |
| b0a88f8 | polyline codec broke on deltas ≥ 2^30 (signed shifts) | shared › encode/decode round-trips deltas >= 2^30 |
| b0a88f8 | `coarsen` gave NaN / out-of-range for bad cell size or unwrapped lng | shared › coarsen is finite and in range |
| 8445219 | road departure fired on a held GPS fix with falling speeds | shared › swerve-and-stop whose position never moves |
| 151bb79 | a pothole before a normal stop at a light confirmed a crash (15 s window) | shared › spike followed by a stop 6.5–15 s later |
| abc6134 | ghost: several unclean matching drives gave no personal best | shared › none clean, the fastest one is picked |
| e03f8c0 | convoy spot lost the flagging car's driver id | shared › parseOp round-trips sourceCarDriverId |
| f1e1ce8 | postcard bounds cropped the drive at some orbit headings | shared › every sample lies inside the inscribed circle |
| 2b98fb8 | a coarse (Wi-Fi / cell) passenger fix unpaired co-pilot | shared › a coarse fix never counts as divergence |
| 68c0f69 | driver kept streaming co-pilot after the passenger went silent | shared › copilot-ping parses and the driver stops |
| d5e5cf3 | short crossing aliases (`a10`) never matched | shared › a short alias matches as a whole word |
| d5e5cf3 | `Mo-Fr 07:00-09:00, 15:00-17:00` (comma-space) misparsed | shared › comma-space list of time ranges |
| d5e5cf3 | one failed slice of the Montréal sign query dropped the whole guard | hazards › a sign in a successful slice is found |
| fa94844 | convoy member never "caught up" when the time gap was unknown | shared › flagged off-route is "caught up" |
| fa94844 | anyone could remove a shared place from a list | shared › only audience members can remove |
| 1a88ce4 | "I'm OK" on the crash notice before the ask was ignored | shared › answering before the ask comes up |
| 29150cf | outbox sent beacons before older full rows (a stop before its start) | p2p › rows go out in the order they were stranded |
| 29150cf | SMS fallback body ended on a dangling "Last position:" colon | p2p › the body never ends on a dangling colon |
| c0e871a | iOS SMS URI used `?body=` (Messages needs `&body=`) | p2p › iOS gets `&body=` |
| 6ecd4ab | mailbox kept unbounded incomplete batches | p2p › never holds more than 16 incomplete batches |

| a2ff06d | `coarsen` sized longitude cells from the raw latitude, so points in one latitude band used different grids (re-coarsening moved the point) | shared `fixes.a.property.test.ts` › coarsening is idempotent |
| cc31fbf | `formatAge` returned hard-coded English ("now", "min") in every locale | shared `fixes.a.property.test.ts` › a Russian age never contains Latin letters |
| 5b1e85c | `sunTimes` used the UTC day, so far from Greenwich solar noon could be ~a day away from `t` | `packages/shared/test/fixes.b.property.test.ts` > solar noon lies within half a day of t at any longitude |
| 6ef1d13 | current-lane estimate assumed a symmetric two-way road without OSM layout (wrong on divided boulevards) | `packages/shared/test/fixes.b.property.test.ts` > an ordinary street without OSM layout never gets a lane estimate, whatever the sideways offset |
| e3209da | friend marker stopped extrapolating at 6 s (`FRIEND_MOTION.maxExtrapolateMs`), so the car froze between late updates | `packages/shared/test/fixes.f.property.test.ts` > a friend driving straight keeps moving 6-10 s after the last presence |
| 0758164 | same fix re-sent by a still phone: an older `seen` copy arriving last replaced the newer check-in | `packages/p2p/test/fixes.f.property.test.ts` > the same fix re-sent keeps the latest check-in, whatever order the copies arrive in |
Sweep 2026-12-12 (chunks a-f, 75 more fix commits): 6 more properties above, 69 skipped (native, UI, build, docs, features, perf with same output, helpers created by the fix). Per-chunk skip reasons: `docs/fix-properties/*.md`. Open: 237cee5, a2dac15, d60258e, e3d1079 are newer than the `fix-properties` base (ArrivalDetector settle, `fuseWalkDistance` cadence, `resolveShare` override, DeadReckonGate heading); b9bedce (Mapbox token scrub) needs fast-check in apps/mobile.

Skipped (13; no pure-logic failing input):
- b0a88f8 letterbox: allocation/perf change, same output.
- b0a88f8 `haversineM` / `bboxOf` clamps: no in-range input fails before the fix (cos never reaches 0 in floats).
- abc6134 walkie `maxClipBytes` 24 → 36 KB: tunable for a bitrate change; 4 s at 32 kbps fit the old limit too.
- fa94844 gpsLoss frozen timestamp: needs the full estimator + route harness; covered by `test/gpsLoss.test.ts`.
- 6ecd4ab hazards `trustVerified`, p2p `sync` `skipInitialLoad`: perf / new option, no wrong output before.
- c0e871a iOS splash freeze, ToastAndroid crashes, walkie codec: native/iOS only.
- d5e5cf3 native co-pilot bubble, 055634f crewmate visibility/relays: app wiring and live transports.
- fc8f0c5 camera followPadding crash, db70c3a sprite sheets, 05195e5 release keep rules: native/UI/build only.

## Recurring errors (2026-12-16): check these before debugging, add a row when you diagnose a new one
Rule for every agent: when a command fails, first look here and in `tools/device/known-fixes.tsv`. If the error is not covered, diagnose the cause, fix it in a script where possible, and add a row below plus a known-fixes line in the same commit.
| # | Lesson | Evidence / guardrail |
|---|--------|----------------------|
| L13 | **`adb: no devices/emulators found` with the phone plugged in: restart the adb server, do not replug or give up.** `tools/device/adb-heal.sh` does it (kill-server, start-server, wait) and run-maestro and `pnpm android` call it first. | Happened four times on 2026-12-15/16 (after Gradle/Expo runs and idle gaps); `adb kill-server && adb start-server` brought the phone back each time. |
| L14 | **Bash tool calls are fresh shells: `node`, `pnpm`, `adb` are not on PATH until `source tools/env.sh`.** Start every command chain with it. | `node: command not found` 6+ times this session (PATH is only set by env.sh). |
| L15 | **The phone shows a raw i18n key (`set.wake`) or old UI after you edited `packages/shared`: Metro served a stale bundle.** Run `bash tools/dev-relaunch.sh` (clean Metro) before judging a screen. | 2026-12-16: "Instant wake" row showed `set.wake / set.wakeOn` until the relaunch; the keys were in en/fr/ru. |
| L16 | **`pnpm android` used to end in "CrewMap or CrewMap preview?" because `expo run:android` opens its link without a package (both variants register exp+crewmap).** `pnpm android` now runs `tools/android-dev.sh`: Gradle `installDebug` plus `tools/dev-relaunch.sh`, which launches `app.crewmap` by name. Never launch with an unqualified VIEW intent. | Owner report 2026-12-16; dev-relaunch already used the package, expo run did not. |
| L17 | **Never press the phone's power key over adb: a secure lock screen cannot be opened by an agent.** To test dozing use `adb shell svc power stayon usb` and `adb shell dumpsys deviceidle force-idle` (undo: `dumpsys deviceidle unforce`). | Owner asked for this 2026-12-16 after a power-key press locked the phone and blocked the on-screen checks. |
| L18 | **`pnpm sim -- <file>` once wrote the report to a tracked file literally named `--`.** The CLI now ignores a bare `--`; the stray file is removed. Use `pnpm sim -- .cache/name.md` for scratch output. | `git status` showed ` M tools/replay/--` after every sim run. |
| L19 | **Native changes (config plugins, Kotlin) need `unset APP_VARIANT; npx expo prebuild --platform android --clean` then `pnpm android`; JS changes need neither.** A plugin edit that was never rebuilt is untested. | withOkHttpPing (2026-12-16) only took effect after a prebuild; android/ holds one variant at a time (F10). |
| L20 | **ntfy.sh answers HTTP 507 "cannot publish to UnifiedPush topic without previously active subscriber" when the distributor app is frozen by the phone's battery manager (OnePlus).** A wake ping is then silently lost. CrewMap no longer depends on it (sentinel connection), so do not build features that need ntfy. | 2026-12-16 measurement on the OnePlus 8; `adb shell dumpsys deviceidle whitelist +io.heckel.ntfy` fixed the test phone only. |
| L21 | **Finished work left uncommitted is not in any build or snapshot.** Builds and `publish-public.sh` use HEAD (or CI), so the 2026-12-16 data-saving work sat in the working tree and missed the preview builds. At session start run `git status`; if it shows finished work, run verify and commit it before building or reporting "done". | Owner found 2026-12-19 that the data-saving work was not in the builds; commit `706ed30` landed it, builds must be redone. |
| L22 | **Scratch scripts get an `_` prefix and are deleted (or `.gitignore`d) before handoff.** `tools/replay/src/cli/_one.ts` and `_seeds.ts` lingered untracked for days. | 2026-12-19 `git status` noise. |
| L23 | **"Push somewhere Gemini can see" means the scrubbed public repo:** `bash tools/publish-public.sh` (commit first; it snapshots HEAD, privacy-scans, fresh history). `origin` is private, so `git push` alone is invisible to Gemini. | Owner request 2026-12-19. |
| L24 | **`publish-public.sh` push rejected as non-fast-forward (another process pushed a snapshot): reset the work clone onto the remote and recommit, never force.** `git -C .cache/public-repo fetch origin && git -C .cache/public-repo reset --soft origin/main`, then `add -A`, commit "Snapshot <sha>", push. A rerun of the script says "already up to date" because the local clone is ahead, so confirm with `gh api repos/AAdrenallen/crewmap-public/commits`. | 2026-12-19: public repo stayed at 99c7f72 after the script reported success-looking output. |
| L25 | **Python edit scripts on Windows (Blender's 3.11 at `.tools/blender/4.5/python/bin/python.exe`) write CRLF in text mode: open files with `newline=''` for both read and write.** Otherwise every line of the file changes and the commit diff is unreadable. | 2026-12-19 D135: the first commit rewrote all of `router.ts` / `nostr.ts` (1629 lines); fixed by a follow-up LF commit. Spot it with `git diff --stat` (a whole-file count for a small edit) or `file <path>` ("CRLF line terminators"). |
| L26 | **When beats or keep-alives are skipped because other traffic flows, every receive path must count as liveness.** D135 skipped hub beats while traffic flowed but only raw frames refreshed a peer's "last heard", so sealed direct messages did not: roles flapped every 25 s and the hub re-subscribed 199 times in 10 sim minutes (33 MB/h). | Found by counting `resubscribe` calls per role in the group sim; `Router.accept` now calls `hub.heard()` for every direct envelope; the sim test asserts mobile data drops with the hub on. |
| L27 | **A peer that leaves a role must tell the peer it leaves, not only its new targets.** D135 members sent role-change beats only to their new hub, so the old hub kept them as followers and kept forwarding; it stayed hidden until downlinks were restricted to hubs, which then refused those forwards (sim acks 28/30). | Found by bisecting the car sim after the adversarial fixes; `GroupHub.evaluate` now also beats the previous hub on a change. Bisect sim regressions per file with a scratch single-scenario run, not the full suite. |
| L28 | **Sim randomness must be keyed per frame, not drawn from a shared sequence.** With one draw stream per phone, a change that sends fewer frames shifts every later frame's latency and loss, so before/after runs face a different network: D136 cursors showed sentinel p95 latency 1.1 → 2.4 s that was pure re-drawn noise. `SimRelayNet.draw` keys draws by phone, relay, frame and time. | 2026-12-19 D136 bisect: the regression vanished with per-frame draws while the real one (radio wake-ups from a single presence copy) stayed. |
| L29 | **Rates over few samples need a count-aware tolerance and several seeds; one seed's "worse" can be noise.** Old-code idle runs swung app-open misses 2–18 across seeds. The ratchet pools 3 seeds and judges a rate by one sample + 2.8 σ binomial noise. If it still flaps, add seeds; never widen the tolerance or change the sim to pass a change. | 2026-12-19 D136 calibration with a 6-seed sweep. |
| L30 | **Do not run the sim ratchet in parallel with vitest.** The CPU-bound sim children starved the platform `glare.test.ts` into a timeout. `tools/verify.sh` runs the ratchet after the parallel steps. | 2026-12-19 first D136 `pnpm verify`. |
| L31 | **nostr-tools `oneose` is not proof that a replay completed.** It also fires on the 4.4 s EOSE timeout and on a failed connection. D136 cursors advance only on a live event (created after the REQ, ≥ 10 s in) that arrived on that relay's own ordered socket. | nostr-tools 2.26.1 source read for D136. |
| L32 | **iPhone on Windows: iloader stuck on "loading devices" while Windows and the Apple service both list the phone.** Cause chain (2026-12-19): the Apple Mobile Device Service had a stale session after the Apple driver cleanup, so it listed the phone but its Connect to lockdown port 62078 never answered (iloader's log ends at `Connecting to device N on port 62078`). Fix, in order: close iloader (a hung one keeps connections open), restart the service as admin, repair "Apple Mobile Device Support" as admin (`msiexec /fa {35B5DA0A-868F-41A1-8BDF-26ABB8525F3D}`), then physically replug into a rear motherboard port. Check with a usbmuxd probe to `127.0.0.1:27015` (ListDevices, then Connect to port 32498 = 62078 byte-swapped) before reopening iloader; the DeviceID changes after every restart or replug. Run iloader normally, not as admin. | Owner, iPhone + iloader 2.4.5 + iTunes 12.13 classic installer. Log: `%APPDATA%\me.nabdev.iloader\logs\iloader.<date>.log`; filter updater/h2/hyper lines, they are huge. |
| L33 | **Never run `pnputil /restart-device` (or disable/enable) on the iPhone's USB device to "fix" a hang.** Two restarts, plus a replug, dropped it to `USB\VID_0000&PID_0002` "Device Descriptor Request Failed" ("USB device not recognized"). Recovery was only a physical replug (rear motherboard port, other cable if needed). Use the service restart and MSI repair from L32 instead. | 2026-12-19: the phone fell off USB right after the agent's second restart-device. |
| L34 | **The Trust prompt does not reappear when a pairing record exists.** Check `C:\ProgramData\Apple\Lockdown\<UDID>.plist` (never delete it) instead of waiting for the prompt. Only SystemConfiguration.plist there means the phone was never trusted since the wipe. A wiped or half-repaired Apple driver set can also leave a failed MTP child device (`MI_00`, problem code 10); the MSI repair cleared it. | 2026-12-19 pairing file appeared at 15:18 after the Trust tap; no prompt on later replugs. |
