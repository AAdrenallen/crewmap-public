# D152 WIP — calmer UI

Inventory (before → after, anchors): docs/UI-INVENTORY.md. Check: `node tools/ui-inventory.mjs`.
Emulator: private AVD in the session scratchpad (port 5600, adb server 5038), Metro 8097, x86_64 dev client built with
`INCLUDE_X86=1 npx expo prebuild` + `gradlew :app:assembleDebug -PreactNativeArchitectures=x86_64`.

## Plan and status
- [x] kit: one row/section/empty style, ActionTiles, neutral icon tiles
- [x] map: menu sheet, layers sheet, two-button side group
- [x] settings: index, appearance, voice, notifications, map, driving, advanced, privacy, sos, offline
- [x] crew: tiles, invite screen, edit crew
- [x] friend: four tiles, list, folded arrivals; sharing screens
- [x] trips filter, driving HUD (free drive line, one music control)
- [x] docs, Maestro flow 04 edited (not run), verify, done-check
