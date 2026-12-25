# x-power: storage, database, map re-renders (D160)

Branch `worktree-agent-a75eb89b1296a371b`. Task: fix battery, storage and performance problems with evidence.

Done
- Cache sweep, photo temp files, stale 3D part copies (`core/tempCache.ts`).
- Database: route cache expiry, left-crew rows, VACUUM, rounded trip points (`core/db.ts`, `driving/tripStorage.ts`).
- Map: unchanged friends keep their view object (`core/friendViews.ts`); places layer and three overlays narrowed.
- Battery audit: no defect found in code; nothing measured.
- Docs for D160; ratchet ok on 2026-12-24.

- Adversarial review: one race (leaving a crew could drop another crew's invites) and two minor points, fixed.

Next
1. Land. Then rerun `pnpm verify` on an idle PC: at 100 % CPU `glare.test.ts` and a p2p property test hit their 5 s limit; both pass alone.

Left for others: kit packing (`avatar3d` owner): delta + byte planes would take the kit from 23.1 to 15.4 MB compressed, lossless.
