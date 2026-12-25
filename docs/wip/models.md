# D150 3D kit

Status: full set in the app. Decision, measurements and budgets: `docs/DECISIONS.md` D150.
Contact sheets: `docs/wip/models/set-*.jpg` (`set-fixes.jpg`: close-ups after the coordinator's review); slice history: `faces.jpg`, `face-variants.jpg`, `*-before-after.jpg`.

## Work on it
- Build: `BLENDER=<repo>/.tools/blender/blender.exe node tools/blender/kit2/build.mjs apps/mobile/assets/models/kit [part,part*|all|none]`.
  One Blender, about 20 minutes for everything; parts are cached in `.cache/kit2`, `none` only repacks. It writes the part
  files, `manifest.json`, `parts.gen.ts` and `kit2/report.json` (sizes, materials, rider fit; read by tests).
- Look: `node tools/blender/webpreview/preview.mjs <spec.json> <outDir> [--density 2.55]` runs the app's kit and baker in
  headless Chrome. Spec format: `Spec` in `webpreview/page.ts`; `count` logs triangles and draw calls, `probe` compares
  colours with their swatch; `edges` lists sprites cropped by their cell (all headings); `--root <tree>` previews an older checkout.
- Code: `sdf.py` (sculpting), `head.py`, `hair.py` + `styles.py`, `body.py`, `wear.py` + `clothes.py`, `extras.py` (hats,
  glasses, accessories), `rides.py` + `garage.py`, `pack.py` (file format). Triangles: `detail.json`. Face design: `STYLES`
  in `head.py`. Body against head: `STOCK` in `avatar.py`.
- App: `avatar3d/partFile.ts`, `shader.ts`, `kit.ts`, `baker.ts`. A new part needs its id in `packages/shared/src/avatar.ts`,
  a builder, and an entry in `kit2/parts.json`.
- Phone benchmark: `crewmapdev://dev/bench` (`?quick=1`), `CMBENCH {json}` lines, last one `{"t":"done"}`.
