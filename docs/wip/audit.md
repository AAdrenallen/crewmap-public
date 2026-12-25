# Audit WIP (speed/battery/deletion/bug-properties/invariants), 2026-12-21

Running notes so the work survives a usage limit. Base: main a99145f.

## A. Baseline (a99145f)
- Lines (git ls-files, .ts/.tsx/.js/.mjs/.kt/.swift/.sh/.py): total 141,864. apps/mobile/src 53,524; shared src 29,880 +
  test 12,159; p2p src 7,134 + test 6,981; hazards 8,649; platform 7,056; relay 449; tools 15,052; plugins 429.
- `pnpm sim:ratchet` (RATCHET_JOBS=6): ok, 18 rows x 3 seeds, 0 worse, 3 better, 62 s. Baseline values in
  tools/replay/baseline.json, e.g. drive-p2p 1729.8 KB/h total of which 1017.5 KB/h duplicate downloads; idle-p2p 229.0 KB/h
  (dup 111.7); idle-relay 86.6 KB/h; car-off 5732.6 KB/h (dup 2176.3).
- JS bundle (`expo export --platform android --source-maps`, same bytes as the 2026-12-20 release APK): 10,086,076 B Hermes
  bytecode, 3290 modules. (The 12,443,377 B noted first came from an export without --source-maps: not comparable.)
- Release APK 134.5 MB (95.4 MB on 2026-12-08); 34.6 MB of the growth is libonnxruntime.so (Supertonic voice, 833f8d5): the
  owner is deciding, not touched here. Assets: Inter fonts 5 x ~343 KB,
  avatar.glb 3 MB, cars.glb 655 KB.

## B. Deletion (knip 5.88 via pnpm dlx, temporary knip.json, not committed)
- knip with platform variants, Expo Router routes, config plugins and tool CLIs as entries: 3 unused files
  (platform ble/contract.ts + health/contract.ts one-line re-exports; tools/replay/src/index.ts barrel), 43 exported
  symbols unused anywhere (incl. tests) AND unused inside their own file.
- 40 more symbols are used only by tests (production-dead but tested, e.g. stats/board buildBoard, insight/roughness):
  not deleted (would delete tests; several are planned features).
- "Unused dependencies" from knip are false positives (expo-* used by packages/platform; autolinking needs them in
  apps/mobile/package.json). zod in packages/shared is unused (hazards has its own).
- Own checks (TypeScript symbol-level reachability over all 856 files, jscpd, i18n/style key scan): only ~130 lines were dead;
  ~800 lines are reachable from tests only (list for the owner at the end); copy-paste is 1.5 % and most of that is the
  frozen era fixtures (packages/p2p/test/eras) and platform variants. So "half" is not there without removing features.
- Commit 1: dead symbols, 9 i18n keys x 3, unused styles, unused zod dependency, two one-line contract re-exports, D148 notes.
- Scope since then (lead): voice (supertonic.ts, voiceClip.ts, tools/voice, onnxruntime), UI (apps/mobile/src/app, src/ui, i18n
  copy) and 3D (tools/blender, assets/models, avatar3d, Sprites.tsx) belong to other agents. Already changed there, all in
  f2dd95a, dead code only: src/app/stats/index.tsx (2 unused styles), src/ui/avatar/AvatarPickers.tsx (2 unused styles),
  packages/shared/src/i18n/{en,fr,ru}.ts (9 unused keys: gd.pickDriver(s), gd.roleDriver, gd.rolePassenger, music.liked,
  music.dailyMix, music.discover, music.releaseRadar, music.drivingMix).
- Commit 2: D151 (goal 4 + 3): fixes, INVARIANTS second pass, BUG-PROPERTIES. Next: presence duplicates (gap filler in
  packages/p2p/src/transport/nostr.ts), then startup/render, then the owner list.
- WIP commit 3 (D153): packages/p2p/src/transport/presenceLive.ts (fast presence stream heard on one relay) + tests. The first
  version measured (MODELLED) drive-p2p 1730 -> 1565 KB/h, car-off 5733 -> 4160 KB/h, 0 worse. Two reviews found lost-fix cases
  (relay down while subscribing, since filter, tiers, clock steps); rewritten, all tests pass, BUT the rewrite no longer
  saves (car-off dup 2073): find out why, then rerun two reviewers, `pnpm sim:ratchet -- --update`, write DECISIONS D153.
- Same reviews, D151 follow-ups fixed: pause after a restart, end of a missed pause, invite of a removed person, removal by
  someone demoted in the same fork (tests PB3, ML6).
- Bundle: metro.config.js leaves out code nothing reaches (QR logo's CSS parser, zod languages): 10,086,076 -> 9,431,660 B
  (measured, `expo export --platform android --source-maps`). Unverified on a phone: the invite QR code still draws.
- The rewrite counted a second relay copy as another part of a fix (the sim pool does not ask alreadyHaveEvent): fixed, ratchet 0 worse,
  19 better again (drive-p2p 1565, car-off 4162 KB/h, MODELLED). Next: two reviewers, baseline update, DECISIONS D153.
- Review A rerun: 6 findings on presenceLive.ts, all handled (no limit 0, overlap at the split, parts straddling a second, retry ends).
- D155 started: relay events of our own sealed kinds are checked by id hash only (acceptEvent), friends author keys remembered
  (AuthorKeys, kv authorKeys.v1). Code in nostr.ts, relayPool.ts, network.ts; tests, bench numbers and DECISIONS still to write.
- D155 is written up; review of D155 + final D153 running. Then: baseline update, full verify, final commit, owner list.

## Reachable from tests only (~800 lines; the owner decides)
emotes.placeOverlay 116; stats/board (buildBoard, bestTrend, ...) 65; navigation/externalNavParse 200 (the spec of the Kotlin
parser, keep) and externalNav URL builders 25; insight/roughness merge + potholes 32; platform/nativeCaps 57; hazards merge
helpers, hazardsFromRoutes, MemoryLedger 24; p2p MemoryChatPersistence 33, customFromSummary 14, ssidHash 3; crewCluster
clusterByPixels 28; tripView filterTrips, scoreBand 22; stats leaderboard 14; postcard trailAt 12; location keepTrailPoint and
its tunables (since D151 the trail is not sent) 10; small one-liners.
- Review of D155: 4 findings handled (junk events, retry, hard brake, a crew left came back through the mailbox: a real old bug).
  Next: baseline update, full verify, final commit.
- Done: baseline updated, pnpm verify green, final bundle 9,437,128 B. Not done: idle traffic (229 KB/h idle p2p unchanged),
  inbox duplicates, render hot paths, any phone measurement. ML1 and ML4 wait for the owner.
