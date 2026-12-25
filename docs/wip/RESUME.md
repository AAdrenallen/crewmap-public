# Resume here (2026-12-24, owner request: "fix everything")

To continue after a usage limit or a new session: run `bash tools/agent/checkpoint.sh`, then take each row below from
"Next". Agent ids work with SendMessage only in the session that started them; otherwise start a new agent on the same
branch with the row as its task.

## Owner's asks and decisions (2026-12-24)
- Fix battery, storage, performance, UI/UX and abandoned features; add free APIs with real value; improve a lot.
- Remove no feature without telling them. No made-up findings.
- Opus subagents where useful. Model training and quantisation run in Claude cloud sessions, not on their PC.
- 3D: eye colours including fun and RGB ones, on the newest D150 models only. Rosy cheeks are fine; cheek protrusions are not.
- They approved ("do what's best"): push `main` to the private repo and upload the training inputs there.
- Not approved: publishing releases to friends, the public repo, voice pack release. ML1/ML4 untouched.

## Work in flight
| Area | Branch `worktree-agent-…` | Agent id | State | Next |
|---|---|---|---|---|
| Eye colours, weak 3D parts | `ab08a6c2efa5be3e4` | ab08a6c2efa5be3e4 | kit packed, was rendering final sheets; wip commit | finish sheets in `docs/wip/models/eyes-*.jpg`, verify, land |
| Battery, performance, storage | `a75eb89b1296a371b` | a75eb89b1296a371b | 4 fixes committed + wip | finish, verify, report, land |
| UI/UX, abandoned features | `ac0ff1f387addb79e` | ac0ff1f387addb79e | 55 files in wip commit | finish, verify, report, land |
| Free data (snow parking, BIXI, air, D158) | `afcbc33e7efa43a07` | afcbc33e7efa43a07 | committed (51134bd) | report, review, land |
| Voice requantisation (cloud) | `claude/voice-requant` on origin | session `cse_012ihhYncLD5oUGWGTufpo7N` | restarted 2026-12-24 21:20 with the original prompt; run 1 scripts kept on local `keep/voice-requant-run1` (a566cfb) | score candidates on dev, then the unseen final set once |
| Voice street-name retraining (cloud) | not started | | inputs: private pre-release `voice-lab-20261224` | start after the requantisation run; measure CPU seconds per step first |

Land a branch with `bash tools/agent/land.sh worktree-agent-<id>`, one at a time, `pnpm verify` after each.

## Lead's own open items
- `main` is pushed only when `pnpm verify` passes; tests time out while this PC is loaded.
- Emulator (C: SDK, AVD `Pixel_10_Pro_Fold`): F1b, F1d, F1e passed. Flows 05-10 timed out on a loaded PC: rerun them.
  Start it with `-no-window`; it used about 7 cores, so stop it when done. `android/` is the dev variant: prebuild for
  preview before any preview build (old release APK: `.cache/apk-backup/preview-release-2026-12-21.apk`).
- After the next native build: `node tools/release/check-page-size.mjs <apk>` (16 KB pages fix).
- Phone checks: the phone was not connected; everything phone-only stays unverified.
- Final report: spec Section 7, then ask about ML1/ML4 and a new preview for friends.

## Added 2026-12-24 evening (owner)
"Make sure everything works perfectly Android & iOS & between the two then push to preview when all your work is done."
This approves publishing the preview at the end (public snapshot, preview APK, iOS SideStore IPA). Order:
1. Land D160 (battery) and D159 (UI); D157 and D158 are on `main`.
2. Android: native build, 16 KB check, emulator flows and the UI checks in `docs/wip/ux.md`.
3. iOS and Android <-> iOS: compatibility review of today's changes, CI iOS build.
4. Publish: `bash tools/publish-public.sh`, preview APK (`tools/release/publish-preview.sh`), iOS IPA workflow.
