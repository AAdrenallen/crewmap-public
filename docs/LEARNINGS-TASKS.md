# Workflow tasks (from docs/LEARNINGS.md)

Small, independent tasks. Each one says which files to touch, gives a check that proves it is done, and says whether
a low-effort agent can do it. "Device" means it needs the USB phone; only the agent that holds the device runs those.
The tasks need no owner decisions; those are under "Open questions" in LEARNINGS.md. Order matters only where a task
says "after N". Shell tasks are checked without a phone, using a fake `adb` on PATH:

```bash
# fake adb used by the checks below: logs its args, answers `devices` and `shell pidof`
mkdir -p /tmp/fakeadb && cat > /tmp/fakeadb/adb <<'EOF'
#!/usr/bin/env bash
echo "adb $*" >> /tmp/fakeadb/calls.log
case "$1" in devices) printf 'List of devices attached\nSERIAL\tdevice\n';; esac
EOF
chmod +x /tmp/fakeadb/adb
```

1. **Launch Claude with the repo environment.**
   - Files: `.launch/start-crewmap.ps1` (git-ignored; if task 10 is done, edit `tools/launch/start-crewmap.ps1`).
   - Change: dot-source `tools/env.ps1` after `Refresh-Path` and before the tool listing, so the portable adb, node,
     pnpm and maestro come first on PATH.
   - Check: run the script's listing block only, e.g.
     `powershell -NoProfile -Command ". .\tools\env.ps1; (Get-Command adb).Source"`. It prints a path under `.tools\`.
   - Safe for a low-effort agent: yes.

2. **`run-maestro.sh` preconditions.**
   - Files: `tools/device/run-maestro.sh`.
   - Change: after the adb precheck, add these steps.
     - Fail with one line if `curl -s -m 3 http://localhost:8081/status` is not `packager-status:running`; skip with
       `NO_METRO=1`.
     - Run `"$ADB" reverse tcp:8081 tcp:8081`.
     - Run `"$ADB" forward --remove-all`.
     - Run `"$ADB" shell am force-stop dev.mobile.maestro` and `... dev.mobile.maestro.test`.
     - Fail if `"$ADB" shell pm list packages "$APP_ID"` lacks `package:$APP_ID`.
   - Check: `bash -n tools/device/run-maestro.sh`, then
     `ADB=/tmp/fakeadb/adb NO_METRO=1 bash tools/device/run-maestro.sh 2>&1 | head -3`. It prints the "not installed"
     failure line, because the fake adb lists no packages. `/tmp/fakeadb/calls.log` contains `forward --remove-all`
     and `force-stop dev.mobile.maestro`.
   - Note: run-maestro sources `tools/env.sh`, which sets `ADB` when `.tools/node` exists. Make the script keep a
     pre-set `ADB` (`ADB_OVERRIDE="${ADB:-}"` before sourcing, restore after), and check that too.
   - Safe for a low-effort agent: yes.

3. **Device lock.**
   - Files: new `tools/device/lock.sh`; `tools/device/run-maestro.sh`; `tools/dev-relaunch.sh`.
   - Change: `lock.sh acquire <owner>` creates `.cache/device.lock` atomically (`mkdir .cache/device.lock.d`) holding
     the owner, PID and time. It fails with "device held by <owner> since <time>" if the lock is held and is less than
     2 h old. `lock.sh release` removes it, and `lock.sh status` prints it. Both callers acquire the lock at the start
     and release it in a `trap ... EXIT`. `DEVICE_LOCK_OWNER` (default `$USER`) names the holder.
   - Check:
     `bash tools/device/lock.sh acquire a && ! bash tools/device/lock.sh acquire b && bash tools/device/lock.sh release && bash tools/device/lock.sh acquire b && bash tools/device/lock.sh release; echo $?`
     prints `0`.
   - Safe for a low-effort agent: yes.

4. **Append-only device run history.**
   - Files: `tools/device/run-maestro.sh`.
   - Change: for each `report-*.xml` testcase, append one TSV row to `.cache/device-runs.tsv` (outside the wiped
     `.cache/maestro/`):
     `iso-time  git-short-sha  dirty(0/1)  app-id  flow-name  pass|fail  seconds  first-80-chars-of-failure`.
     Also add one `__run__` row with `maestro=$M errors=$E`.
   - Check: copy a junit file from a past run (`.launch/maestro-out/*/report.xml` if present, or write a 2-case
     sample) into a temp dir, point the parsing function at it, and confirm 2 rows plus the `__run__` row appear.
     Easiest is to factor the parsing into a function guarded by `RUN_MAESTRO_PARSE_ONLY=<dir>`.
   - Safe for a low-effort agent: yes.

5. **`pnpm verify`.**
   - Files: new `tools/verify.sh`; root `package.json` (`"verify": "bash tools/verify.sh"`).
   - Change: run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm check:stubs` and `node tools/privacy/check.mjs` in
     order. Capture each to `.cache/verify-<step>.log`. On failure, print the step name and the last 30 lines of its
     log. End with one line, e.g. `verify: lint ok, typecheck ok, test ok, stubs ok, privacy ok`. Exit non-zero if
     any step fails, but run all steps.
   - Check: `pnpm verify; echo $?`. Prints one summary line and exit code 0 on a clean tree. Then add a deliberate
     `const x: number = 'a'` to a scratch `.ts` file in `packages/shared/src`, run again, expect `typecheck FAIL` and a
     non-zero exit, and delete the file.
   - Safe for a low-effort agent: yes.

6. **Allowlist the deliberate location warning.**
   - Files: `tools/device/error-allowlist.txt`.
   - Change: add one documented entry matching `location start deferred until foreground`. It is deliberately
     non-fatal: Android refuses a foreground-service start from the background (54d1370).
   - Check: `grep -Ev -f <(grep -Ev '^\s*(#|$)' tools/device/error-allowlist.txt) .cache/test-errors.txt | grep -c 'location start deferred'`
     prints `0`.
   - Safe for a low-effort agent: yes.

7. **Reset-to-home subflow at the start of every flow.**
   - Files: new `apps/mobile/.maestro/subflows/reset_home.yaml`; flows `02`–`09`.
   - Change: the subflow runs `dismiss_devmenu`, then `openLink: crewmapdev://dev/goto?path=/`, then `close_sheets`,
     then `extendedWaitUntil` the home id (`open-search`, as in `.launch/maestro-prep.yaml`). Each flow calls it first,
     in place of its current first `dismiss_devmenu` call.
   - Check (device): `bash tools/device/run-maestro.sh --each`, then `bash tools/device/run-maestro.sh`. No flow fails
     on its first step in either mode, and `.cache/device-runs.tsv` rows show the same pass/fail set for both modes.
   - Safe for a low-effort agent: no (device).

8. **Handoff check.**
   - Files: new `tools/check-handoff.mjs`.
   - Change: fail with one line unless all of these hold:
     - the last `## ` heading in `docs/PROGRESS.md` matches `/^## Status \d{4}-\d{2}-\d{2}.*\(handoff\)/`;
     - its date is on or after the newest commit date touching `apps/`, `packages/` or `tools/` (`git log -1 --format=%cs -- apps packages tools`).
   - Don't wire it into hooks (owner-controlled).
   - Check: `node tools/check-handoff.mjs; echo $?` exits 1 today (the last handoff is 2026-11-25, mid-file). In a
     temp copy (`PROGRESS_PATH` env override), append a fresh handoff section and get exit 0.
   - Safe for a low-effort agent: yes.

9. **Unverified ledger.**
   - Files: new `tools/unverified.mjs`; generated `docs/UNVERIFIED.md`.
   - Change: parse `docs/PROGRESS.md` and emit a checklist grouped by section. Include every bullet whose text starts
     with `Unverified`, `Not verified` or `Needs a new dev client`, splitting comma lists into items. Each item is
     `- [ ] <item> (<section heading>)`. Existing `[x]` ticks are preserved when regenerating: match on item text.
   - Check: `node tools/unverified.mjs && grep -c '^- \[' docs/UNVERIFIED.md` prints at least 30. Running it twice
     gives an identical file (`git diff --exit-code docs/UNVERIFIED.md` after the second run).
   - Safe for a low-effort agent: yes.

10. **Version the launchers** (do before 11).
    - Files: new `tools/launch/run-maestro.sh` and `tools/launch/publish-preview.ps1`, copied from `.launch/`;
      `tools/launch/start-crewmap.ps1`.
    - Change: use `cd "$(dirname "$0")/../.."` / `Set-Location (Join-Path $PSScriptRoot '..\..')` instead of an
      absolute repo path. Leave the root `.cmd` files and `.launch/` untouched; whether to repoint them is an owner
      question.
    - Check: `node tools/privacy/check.mjs` passes. `grep -rniE 'd:[\\/]|/d/tools' tools/launch` prints nothing.
      `bash -n tools/launch/run-maestro.sh` succeeds.
    - Safe for a low-effort agent: yes.

11. **Make the launchers robust** (after 10).
    - Files: `tools/launch/run-maestro.sh`, `tools/launch/publish-preview.ps1`.
    - Change: in run-maestro.sh, wrap the body in `main() { ...; }; main "$@"; exit $?`, so the file is parsed fully
      before it runs and edits during a run can't break it. Drop the duplicate
      `--test-output-dir/--format/--output` arguments. In publish-preview.ps1, pipe gradlew output through
      `Tee-Object -FilePath .cache/publish-gradle.log`, run `.\gradlew.bat --stop` before the build, and on failure
      print the last 40 lines of that log.
    - Check: `bash -n tools/launch/run-maestro.sh`. `grep -c 'test-output-dir' tools/launch/run-maestro.sh` prints
      `0`. `grep -n 'Tee-Object\|--stop' tools/launch/publish-preview.ps1` shows both.
    - Safe for a low-effort agent: yes.

12. **Prebuild variant stamp.**
    - Files: new `tools/android-variant.sh`.
    - Change: `tools/android-variant.sh` prints `preview`, `dev`, `release` or `none`. It reads `applicationId` and
      the scheme from `apps/mobile/android/app/build.gradle` and `AndroidManifest.xml` (`app.crewmap.preview` means
      preview; `crewmapdev` means dev). `tools/android-variant.sh require <v>` exits 1 with
      "android/ is prebuilt for X; re-prebuild (`APP_VARIANT=… npx expo prebuild --platform android`) first" on a
      mismatch.
    - Check: `bash tools/android-variant.sh` prints one word. `bash tools/android-variant.sh require dev; echo $?` and
      `... require preview; echo $?` give opposite results, unless `android/` is absent (`none`, both exit 1).
    - Safe for a low-effort agent: yes.

13. **Trailer report (read-only).**
    - Files: new `tools/trailer-report.mjs`.
    - Change: `node tools/trailer-report.mjs [since-ref]` (default: the last 50 commits) prints counts per
      `Co-Authored-By` value, plus commits with no trailer and with/without `Claude-Session`, one line each. It never
      fails the build.
    - Check: `node tools/trailer-report.mjs HEAD~40` prints counts that sum to 40.
    - Safe for a low-effort agent: yes.

14. **Address the replayed trip directly.**
    - Files: `apps/mobile/src/core/devReplay.ts`; the dev deep-link handler for `dev/goto` (find it with
      `grep -rn "dev/goto\|'goto'" apps/mobile/src`); `apps/mobile/.maestro/03_trip_detail.yaml`.
    - Change: the replay remembers the id of the trip it produced (dev-only, in memory or kv). `dev/goto?path=/trips/last-replay`
      opens that trip, or shows nothing if there is none. Flow 03 uses it instead of `trip-row-0`. No change to
      stored trip data or the schema.
    - Check: `pnpm verify` passes, plus a Vitest for the path mapping if the handler is pure. Device: flow 03 passes 3
      runs in a row (`.cache/device-runs.tsv`).
    - Safe for a low-effort agent: no (app source + device).

15. **Bisect flows 03 and 06** (after 2, 4 and 7).
    - Files: none until the culprit is found.
    - Change: check out older commits in a worktree and run one flow per step with `run-maestro.sh <flow>`. Record each
      step in `.cache/device-runs.tsv`. Write the culprit commit and cause into PROGRESS.md.
    - Check: PROGRESS.md names the commit, and the fixed flow passes 3 runs in a row.
    - Safe for a low-effort agent: no (device, judgement).

16. **Research turning off the dev-client tools sheet.**
    - Files: a note in `docs/RESEARCH.md` only.
    - Change: find, in the installed `expo-dev-client` / `expo-dev-menu` / `expo-dev-launcher` sources under
      `node_modules` (pnpm virtual store), how to turn off the show-at-launch sheet and the shake gesture for the dev
      client. Record the file and line that expose it, or state that none exists. The `__expo_disable_onboarding=1`
      URL parameter seen in the Metro launch URL is a lead.
    - Check: the note cites a concrete source path and symbol, or says "not exposed" with the files searched.
    - Safe for a low-effort agent: yes.

17. **`.cache` hygiene.**
    - Files: new `tools/cache-clean.sh`.
    - Change: delete from `.cache/` only these top-level files: `*.png`, `edit-*.cjs`, `ed*.mjs`, `fix-*.cjs`,
      `maestro[0-9]*.log`, `m-*.log`, `err-*.txt`, `r*.txt`, older than 3 days (`find -maxdepth 1 -mtime +3`). Never
      touch directories (`gradle`, `pnpm-store`, `npm`, `corepack`, `maestro`, `public-*`, `voice-*`) or `*.apk` and
      `*.db*`. `--dry-run` lists only.
    - Check: `bash tools/cache-clean.sh --dry-run` lists only files that match those patterns and lists no directory.
    - Safe for a low-effort agent: yes.

## Status (meta-review 2026-12-01, checked by file and behaviour, not by commit message)
| Task | Status | How it was checked |
|------|--------|--------------------|
| 1 | done in `tools/launch/start-crewmap.ps1` (line 24 dot-sources `tools/env.ps1`). The root `.cmd` files still call the git-ignored `.launch/` copies, so the launcher the owner clicks is unchanged (open question 6) | `grep env.ps1` |
| 2 | **not done**: `run-maestro.sh` has no Metro, `adb reverse`, `forward --remove-all`, driver stop, package or `ADB_OVERRIDE` step | `grep` for each step |
| 3 | **not done**: no `tools/device/lock.sh`; `dev-relaunch.sh` has no lock | file absent |
| 4 | **not done**: no `device-runs.tsv` writer; `pnpm loop` reports "no run history" | `grep device-runs` |
| 5 | done | `pnpm verify` exit 0, all five steps ok (18 s) |
| 6 | **not done**: no `deferred` entry in `error-allowlist.txt` | `grep` |
| 7 | **not done**: no `subflows/reset_home.yaml`; no flow calls it | file absent |
| 8 | done; it fails today, correctly (last section is not a handoff) | `node tools/check-handoff.mjs` exit 1 |
| 9 | done, but its own check failed at HEAD: db36423 hand-edited the ledger. Fixed in this review: the generator keeps unknown lines under "Manual"; `check-docs` fails on drift | regenerate twice, `cmp` identical |
| 10 | done | `grep -rniE 'd:[\/]\|/d/tools' tools/launch` empty; `bash -n` ok |
| 11 | done | `main "$@"`, 0 × `test-output-dir`, `Tee-Object` and `--stop` present |
| 12 | done | prints `dev`; `require dev` 0, `require preview` 1 |
| 13 | done | `HEAD~40` counts sum to 40 |
| 14 | **not done**: no `last-replay` link | `grep` |
| 15 | **not done** (blocked on 2, 4, 7) | — |
| 16 | **not done**: no dev-menu note in `RESEARCH.md` (ebcb32c "dev menu quiet launch" changed app code instead; the research note is still useful) | `grep` |
| 17 | done | `--dry-run` lists 85 top-level files, no directories |

Do 2, 3, 4 and 6 next: PRODUCT-GAPS #1 (device burn-down) depends on them, and they are all low-effort-safe.

## Meta-review tasks (2026-12-01)
Guardrails that turn loop rules into script checks. `tools/check-docs.mjs`, `tools/decision-id.mjs`, `tools/next-gap.mjs`
and `tools/loop.sh` (`pnpm loop`) already exist; these tasks extend them.

18. **Commit-message check (report-only).**
    - Files: new `tools/check-commits.mjs`; `tools/loop.sh` (call it after the trailer report).
    - Change: for commits in `[since]..HEAD` (default `HEAD~10`), print one line per commit that touches `apps/` or
      `packages/` and has no `Verified:` or `Unverified:` line, or whose subject cites a `Dnn` that `docs/DECISIONS.md`
      lacks at that commit (`git show <sha>:docs/DECISIONS.md`). Exit 0 always; `--strict` exits 1 when anything printed.
    - Check: `node tools/check-commits.mjs 74f3b07..2b844f1` (fixed range; accept a range as well as a ref) lists exactly
      2b844f1, 45a4e9c, 59b57ae, b8ac0d8 and 530f880 for missing `Verified:` lines, and not db36423; `--strict` exits 1.
    - Safe for a low-effort agent: yes.

19. **Self-tests for the doc gates.**
    - Files: `tools/check-docs.mjs` (add `DOCS_ROOT` env override for the four docs paths); new
      `tools/test/check-docs.test.mjs` using `node:test`; root `package.json` `"test:tools": "node --test tools/test"`.
    - Change: fixtures in a temp dir: duplicate `## D5`, a hand-added ledger line, a missing re-rank line, an unverified
      loop row with no ledger item. Each gives exactly its one problem line; a clean fixture gives `check-docs: ok`.
      Also test `decision-id.mjs reserve` twice in a row returns two different ids.
    - Check: `pnpm test:tools` passes; breaking the duplicate-id regex makes it fail.
    - Safe for a low-effort agent: yes.

20. **Handoff skeleton generator.**
    - Files: new `tools/handoff.mjs`.
    - Change: print (never write) a `## Status YYYY-MM-DD (handoff)` section: HEAD short sha, unpushed count, dirty paths,
      `tools/android-variant.sh` output, open ledger count, `next-gap.mjs` output, open LEARNINGS tasks from the status
      table above, open id reservations. The agent appends it to PROGRESS.md and adds prose. This replaces the
      machine-state lines in the memory handoff note (the note said PREVIEW while `android/` is `dev`).
    - Check: `node tools/handoff.mjs > x.md`; `PROGRESS_PATH=<copy with x.md appended> node tools/check-handoff.mjs`
      exits 0.
    - Safe for a low-effort agent: yes.

21. **Ledger ticks need evidence** (after 4).
    - Files: `tools/check-docs.mjs`.
    - Change: fail on any `- [x]` line in `docs/UNVERIFIED.md` without `(evidence: <sha|device-runs row id|test file>)`
      after the item. `unverified.mjs` already keeps ticks (it matches on item text, so the suffix must sit inside the item
      text; adjust the tick regex if needed and add a fixture for it under task 19).
    - Check: tick one item without evidence → `check-docs` exits 1; add `(evidence: 2b844f1)` → exits 0.
    - Safe for a low-effort agent: yes.

22. **Prune stale id reservations.**
    - Files: `tools/decision-id.mjs`.
    - Change: `next` and `reserve` ignore reservations older than 7 days; `prune` deletes them; `list` shows age.
    - Check: reserve, set the `who` file's ISO time 8 days back, `next` no longer counts it, `prune` removes it.
    - Safe for a low-effort agent: yes.

23. **Commit only your own paths.**
    - Files: new `tools/commit-own.sh`.
    - Change: `bash tools/commit-own.sh -m "<msg>" -- <paths...>` refuses if any listed path has staged changes it did not
      stage itself (`git diff --cached --name-only` before vs the list), runs `node tools/check-docs.mjs` (warn only),
      then `git commit --only -m "<msg>" -- <paths>`, so another agent's staged files in the same checkout are never swept
      in. (Seen in this review: another agent had DECISIONS.md and IMPROVEMENT-LOOP.md staged while this one worked.)
    - Check: stage a scratch file, run commit-own on a different path: the scratch file stays staged and is not in the
      commit (`git show --stat HEAD`). Reset afterwards with `git reset HEAD~1 --soft` only in a throwaway worktree.
    - Safe for a low-effort agent: yes (run the check in a temporary worktree).

Status (2026-12-01): 18–23 done, each by its check. 18: `check-commits.mjs 74f3b07..2b844f1` lists exactly the five,
`--strict` exits 1; called from `pnpm loop`. 19 + 21: `pnpm test:tools` 8/8 (fixtures incl. tick with/without evidence;
`unverified.mjs` keeps the evidence suffix); disabling the duplicate-id check fails 1 test. 20: `handoff.mjs` output
appended to a PROGRESS copy passes `check-handoff`. 22: a backdated reservation is ignored by `next` and removed by
`prune` (`DECISION_IDS_DIR` override for tests). 23: in a throwaway worktree a staged scratch file stayed staged and out
of the commit; an already-staged listed path is refused. 24 done (owner approved): pre-commit runs check-docs as a warning, pre-push runs `pnpm verify`.

24. **Wire the doc gate into pre-commit** (DONE, owner approved).
    - Files: `tools/githooks/pre-commit`.
    - Change: after the privacy scan, run `node tools/check-docs.mjs` as a warning (print, exit 0) when staged paths include
      `docs/` or `apps/`/`packages/`; `CHECK_DOCS_STRICT=1` makes it blocking. Never adds `--no-verify` advice.
    - Check: stage a hand edit to `docs/UNVERIFIED.md`; the commit prints the check-docs line.
    - Safe for a low-effort agent: yes, once the owner approves.

## Agent-mechanism tasks (2026-12-02)
25. **Definition-of-done checker** (DONE): `tools/done-check.mjs`; test `tools/test/done-check.test.mjs`. Check: logic-only
    commits 31f7442 (D90), 434f4fb (D89), 8c1a2c2 (D91), 6d8bb56 (D81) FAIL `wired`; 0745e91, 0ad7a63, c0dad9a, 01650fb
    and D83–D99 at HEAD pass.
26. **Agent registry, ledger and prompt generator** (DONE): `tools/agent/agents.mjs`, `tools/agent/ledger.mjs`; test
    `tools/test/agents.test.mjs` (first pass, re-sends, lapse, suggest, preamble, guard, commit-own refusal).
27. **Worktree landing with union merge** (DONE): `tools/agent/land.sh`, `tools/agent/i18n-dupes.mjs`; test
    `tools/test/agent-land.test.mjs` (two agents' keys and sections merge; one key with two values, a real conflict and
    a dirty target all abort with HEAD unchanged). Fresh worktree `pnpm i --frozen-lockfile --prefer-offline`: 7 s.
28. **Metrics: code-only rework, first-pass, re-sends, model pick** (DONE): `tools/loop/metrics.mjs`; tests in
    `tools/test/loop-metrics.test.mjs`.
29. **Device failure signatures** (DONE): `tools/device/failure-sig.mjs`, `tools/device/known-fixes.tsv`, wired into
    `run-maestro.sh` and `pnpm loop`; test `tools/test/failure-sig.test.mjs`. Not yet seen on a real failing run.
30. **Pending reserved ids** (DONE): check-docs prints `pending:` for a cited id with a fresh reservation; test in
    `tools/test/check-docs.test.mjs`.
