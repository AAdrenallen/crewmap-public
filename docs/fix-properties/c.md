# Fix properties, chunk c

| Fix commit | Bug | Test file > name |
|---|---|---|

None: no commit in this chunk has a pure-logic bug with a failing pre-fix input.

Skipped (13):
- 4e5dad4: hold-to-record race lived in QuipSection UI; `holdRecord.ts` is new in the fix (no pre-fix helper), and apps/mobile vitest only runs `src/**` without fast-check.
- ebcb32c: dev-build perf (replayClock/poseEqual are new helpers, same output); dev menu and Maestro tooling.
- 2b844f1: SOS feature (hold 2 s to 3 s tunable, new recipient prefs); no wrong output before.
- 652f4c7: docs/tooling only.
- 51967d0: bug was in native-bound `devReplay.ts`; the pure `ReplayTimeline` is new in the fix and covered by `replayTimeline.test.ts`.
- da289f4: SOS mute / full-screen SOS feature, no prior bug.
- b5a0e10: docs only.
- bf558f6: LogBox/back-navigation UI and device scripts.
- f5a2620: loop tooling only.
- c0dad9a: app nav wiring (`core/nav.ts`) and i18n.
- 0745e91: regroup gate app wiring (new feature).
- 79dba01: GPS-loss feature; the `f.t > old.fix.t` guard in MotionSmoother is only reachable via the new `recoverMs` path, so no pre-fix input fails.
- 61f9a3a: agent tooling only.
