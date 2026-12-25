# Asset licences

| Asset | Source | Licence |
|---|---|---|
| Characters, clothes and rides `apps/mobile/assets/models/kit/*.glb` | Sculpted procedurally (signed-distance shapes) by `tools/blender/kit2` | Original work (project licence) |
| Emote jingles `apps/mobile/assets/emotes/*.wav` | Synthesised by `tools/sounds/gen.mjs` | Original work |
| Emote art | Hand-written SVG in `apps/mobile/src/ui/emotes/EmoteArt.tsx` | Original work |
| Maneuver arrows | SVG in `apps/mobile/src/ui/drive/NavBanners.tsx` | Original work |
| Map tiles, styles, terrain, traffic | Mapbox (runtime, not bundled) | Mapbox ToS; © Mapbox © OpenStreetMap contributors (attribution shown on the map) |
| Québec road works / events / photo radar | Données Québec / MTMD (runtime) | CC-BY 4.0 — attribution "Gouvernement du Québec (MTMD)" shown on hazards |
| Fixed speed / red-light cameras | OpenStreetMap via Overpass API (runtime, cached on device) | ODbL 1.0 — "© OpenStreetMap contributors, ODbL" shown on hazards |
| Fuel prices (regular / super / diesel, every Québec station) | Régie de l’énergie du Québec, Régie essence Québec public file `regieessencequebec.ca/stations.geojson.gz` (runtime, cached on device) | Official data published for download; no licence text published (see docs/DECISIONS.md D64) — "Régie de l’énergie du Québec" shown on each station |
| Traffic cameras (location + link to the Québec 511 viewer) | Données Québec / MTMD `ms:infos_cameras` (runtime) | CC-BY 4.0 — "Gouvernement du Québec (MTMD)" shown on each camera; images are not copied |
| Snow-removal parking lots | Ville de Montréal, "Stationnements gratuits et payants (déneigement)" (runtime, cached on device) | CC-BY 4.0; coordinates converted, addresses shortened |
| Air quality index forecast | Environment and Climate Change Canada, MSC GeoMet (runtime) | Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada |
| Bike stations | BIXI Montréal GBFS feed (runtime) | Non-commercial use, unmodified, source BIXI (website terms, see docs/DECISIONS.md D158) |
| Fuel stations and EV chargers | OpenStreetMap via Overpass API (runtime, cached on device) | ODbL 1.0 — "© OpenStreetMap contributors, ODbL" shown on each point |
| EV chargers (optional, only with a key) | Open Charge Map API (runtime) | Open-licence records only (CC BY 4.0 and other open licences); provider and licence shown per record |
| Waze alerts | waze.com Live Map (runtime, not bundled) | Shown with "Waze" attribution; see docs/RESEARCH.md |
| Glare-proof hazard map pins `apps/mobile/assets/hazards/*@3x.png` | Rendered procedurally by `apps/mobile/assets/hazards/generate.mjs` | Original work |
| English friend-voice nav clips `apps/mobile/assets/voice/en/*.m4a` | Synthesised by `tools/voice/render-en-clips.mjs` with local Supertonic-3 ONNX weights (BigScience OpenRAIL-M) and consented friend voice style | Original work (inference weights under OpenRAIL-M, not bundled) |
| Android ONNX Runtime `apps/mobile/vendor/ort/*.aar` | Built from microsoft/onnxruntime v1.32.0 by `tools/voice/ort/build-android.sh` | MIT, © Microsoft |
| Voice pack, an optional download (`voice-supertonic-*` releases) | Supertone/supertonic-3 (https://huggingface.co/Supertone/supertonic-3), modified: weights quantised, our own consented voice style; later packs also retrained on street names | BigScience OpenRAIL-M: you may use it only as its Attachment A allows; the licence comes with the pack |
| App icon, adaptive icon, splash, favicon | Rendered from the first avatar kit (script in git history before D150) | Original work |

No third-party 3D assets (Kenney/Quaternius) are used; if added later, list them here with their CC0 licence.
