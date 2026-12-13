# Fix properties, chunk a

| Fix commit | Bug | Property (test file › name) |
|---|---|---|
| a2ff06d | `coarsen` sized longitude cells from the raw latitude, so points in one latitude band used different grids (re-coarsening moved the point) | shared `fixes.a.property.test.ts` › coarsening is idempotent |
| cc31fbf | `formatAge` returned hard-coded English ("now", "min") in every locale | shared `fixes.a.property.test.ts` › a Russian age never contains Latin letters |

Skipped (11):
- 98f1d0a: on-device native fixes (webcrypto shim, three ESM, GL baker, permissions).
- dcc8a85, 63ec440: CI YAML only.
- d09e017: UI overhaul; hazard announcement and dedupe logic are new features, no pre-fix failing input.
- 96e245d: startup/UI-thread perf, same output.
- 82a6976: `slicePolyline` binary search is perf (same output); ru units and close-turn tunables are features/tuning.
- 7f3f9e3, a20cd8e, c28d709, 16a2598: feature commits; the pure modules they touch are new, nothing to fail before.
- 3740e4c: clipped turn arrow lived in `NavBanners.tsx` (UI); `maneuverGeom.ts` is new in that commit.
