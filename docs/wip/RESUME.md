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
- Later: "make sure everything works perfectly Android & iOS & between the two then push to preview when all your work is done" and "you already emulated some mac/ios features last time": publishing the preview at the end is approved (public snapshot, preview APK, iOS SideStore IPA). Not approved: voice pack release. ML1/ML4 untouched.

## State
All agent branches are merged on `main` and pushed (4623d66); public snapshot published from it.
| Area | State | Next |
|---|---|---|
| Android emulator flows | 01-05 and 08 passed; 06, 07, 09, 10 no clean pass on a loaded PC | rerun: `bash tools/device/run-maestro.sh --quick 06 07` |
| iOS simulator | run 51725596802: all flows passed; run 51817931176 on 4623d66 | read its result |
| Android <-> iOS exchange | not run; `docs/wip/ios-sim.md` | after the smoke run is green (`create --wipe` erases the emulator app) |
| Preview build | snapshot 4623d66 published; `android/` is now the PREVIEW prebuild | assembleRelease, check-page-size, check-embedded-config, smoke test, publish-preview.sh, ios-sidestore.yml |
| Voice requantisation (cloud) | branch `claude/voice-requant-2`, session `cse_012ihhYncLD5oUGWGTufpo7N`; still running, test set unopened | read its results file, then run the bar in `docs/wip/voice-cloud.md`; `claude/voice-requant` is an earlier attempt |
| Voice street-name retraining (cloud) | not started; inputs in private pre-release `voice-lab-20261224` | after requantisation |

## Lead notes
- Emulator: C: SDK, AVD `Pixel_10_Pro_Fold`, `-port 5554 -no-window -no-snapshot -cores 4`; set `ANDROID_SERIAL=emulator-5554` in every command; a smart TV keeps attaching to adb, `adb disconnect` it.
- The owner's miner keeps the CPU near 100%: leave it running. Expect timeouts and "not responding" dialogs on the emulator.
- `android/` is the dev variant until the preview prebuild (old release APK: `.cache/apk-backup/preview-release-2026-12-21.apk`).
- Friends run the preview built from a99145f.
- Final report: spec Section 7; D159 behaviour changes (five new confirmations, place-list permissions, missing-friend stats page); old snow-parking list; BIXI licence question; what no real phone has tested. Ask about ML1/ML4.
