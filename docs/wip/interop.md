# Interop and iOS review before the preview (branch worktree-agent-a8705daac4fd95402)

Baseline: the preview friends run is built from a99145f. Range `a99145f..main`.

## Done
- Android backup was only a text with a file path (RN `Share` sends no file there); now written into a picked folder.
- iOS: recovery key and share sheet no longer race; confirm sheets close before their action runs; share after a menu
  waits for the menu; every Modal turns with the phone; photo viewer closes after its confirm sheet.
- Failed playlist loads say so (Kotlin, Swift bridge, `musicQueue.playlists`). `MediaBridge.kt` needs a Gradle build.
- Cache sweep: iOS recordings folder, fresh iOS picks kept. A photo that needed no compression is no longer deleted
  before it is read. `VACUUM` is skipped above 48 MB of live data (it runs in memory).

- Ten expo-file-system writes and moves were not awaited; all are now, with a source scan as guard.
- a99145f code frozen in both `test/eras/e1220` folders; 36 tests both ways, no protocol defect.
- Two adversarial reviews of the first two commits; findings fixed.

## Next
- Lead: Gradle build (`MediaBridge.kt`), device checks, the simulator run below.

## iOS simulator checks (macOS CI runner)
1. Boots on a clean install and over the older IPA's data; no `Unimplemented component` or missing native module.
2. Settings, Privacy, Encrypted backup: share sheet with a `.cmb` file; save to Files; the key sheet then appears. Its
   Share button opens the sheet; cancelling that brings the key back. Restore the same file with that key.
   Also: share sheet, Save to Files, Cancel inside Files, close the sheet: Backup still responds. Same while sharing the
   key: the Recovery key row under Backup opens it again.
3. Memory photo viewer, remove, confirm: the viewer closes and the screen still answers taps.
4. Drives, row menu, Export GPX: the share sheet appears.
5. Confirm sheets inside form sheets (parked car, place, friend): confirm closes the sheet. Rotated to landscape:
   opening any of them does not turn the app to portrait.
6. Crew filter menu: each entry that opens a screen. Friend actions, Emote, and a friend tapped in a cluster list: the form sheet opens.
7. Avatar editor: all eight eye effects, one eye only, then the baked map sprite. No shader compile or link error.
8. Folder names in `Library/Caches` (`xcrun simctl get_app_container booted <id> data`) after a recording, a file pick, a
   photo and an avatar bake: `ExpoAudio`, `DocumentPicker`, `Camera`, `GLView`, `ExponentAsset-<md5>.glb`.
9. Retention from 365 to 7 days, confirm, relaunch: no error in Diagnostics, drives and totals correct.
10. Stats, snow parking, BIXI and air line load (HTTPS only, no ATS exception).

## Only a real iPhone can show
Background location and relaunch, motion, camera, Apple Music and its playlists, GPU precision of the eye effects,
Keychain identity after a SideStore reinstall, sound while the phone is silent, Local Network prompt, battery.
