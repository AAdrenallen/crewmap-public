/**
 * Our own place labels (replacing Mapbox Standard's): a small dot on the place and its name lifted above its 3D
 * building (`symbolZElevate`), from the Mapbox Streets v8 `poi_label` tiles the map already loads (no extra network).
 * A fixed zoom → max `filterrank` table gives a stable progression: important places at every zoom, smaller ones
 * appear as you zoom in, instead of collision-driven pop-in. Fuel and chargers are drawn by PoisLayer instead.
 */

/** [min zoom, highest filterrank shown from that zoom]. filterrank 0 = most important (streets v8). */
export const POI_RANK_BY_ZOOM: readonly (readonly [number, number])[] = [
  [12, 0],
  [13.5, 1],
  [14.5, 2],
  [15.5, 3],
  [16.5, 5],
];

/** Highest filterrank visible at `zoom` (-1 = none). Mirrors `poiLabelFilter` for tests. */
export function maxRankAt(zoom: number): number {
  let r = -1;
  for (const [z, rank] of POI_RANK_BY_ZOOM) if (zoom >= z) r = rank;
  return r;
}

const rankAtMost = (n: number) => ['<=', ['get', 'filterrank'], n];
const NOT_ENERGY = ['!', ['in', ['get', 'maki'], ['literal', ['fuel', 'charging-station']]]];

/** Zoom may only appear in a top-level step, so the table becomes one step expression. */
export const POI_LABEL_FILTER = [
  'all',
  ['has', 'name'],
  NOT_ENERGY,
  ['step', ['zoom'], false, ...POI_RANK_BY_ZOOM.flatMap(([z, r]) => [z, rankAtMost(r)])],
] as const;
