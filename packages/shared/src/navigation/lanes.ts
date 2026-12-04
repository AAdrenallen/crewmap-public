import type { Lane, ManeuverModifier } from './route';

/** Lane-guidance tunables. */
export const LANE_LIMITS = {
  /** Strips wider than this are treated as bad data and hidden. */
  maxLanes: 10,
  /** Every lane of the approach is shown; a single lane only when it carries an arrow (a turn-only lane). */
  minLanes: 1,
  /** Lane strip appears this far (m) before the maneuver and stays until the step ends at the turn. */
  showWithinM: 800,
} as const;

/** Best-effort "you are in this lane" estimate (always presented as approximate). */
export const LANE_POSITION = {
  /** Assumed lane width (m) when OSM gives none. */
  laneWidthM: 3.4,
  /** Error of the mapped road centreline itself (m, 1 sigma), added to the GPS error. */
  centrelineSigmaM: 1.5,
  /** Fixes with a reported accuracy worse than this (m) give no estimate. */
  maxAccuracyM: 10,
  /** Only this close (m) to the maneuver: further back, turn bays have not opened and the lane count differs. */
  nearManeuverM: 250,
  /** Farther than this (m) from the route line, the snap is not the road we are on. */
  maxOffsetM: 15,
  /** Time constant (s) of the lateral-offset smoothing. */
  smoothingS: 3,
  /** Smoothing restarts after a gap this long (s) between fixes. */
  resetGapS: 10,
  /** The best lane must hold at least this probability to be shown. */
  minProbability: 0.45,
} as const;

/** Canonical lane indication (Mapbox `directions` / `indications`, OSM `turn:lanes` spellings). */
export type LaneIndication = 'uturn' | 'sharp left' | 'left' | 'slight left' | 'straight' | 'slight right' | 'right' | 'sharp right' | 'merge-left' | 'merge-right' | 'none';

const ALIASES: Record<string, LaneIndication> = {
  uturn: 'uturn',
  'u-turn': 'uturn',
  reverse: 'uturn',
  'sharp left': 'sharp left',
  sharp_left: 'sharp left',
  left: 'left',
  'slight left': 'slight left',
  slight_left: 'slight left',
  merge_to_left: 'merge-left',
  straight: 'straight',
  through: 'straight',
  'slight right': 'slight right',
  slight_right: 'slight right',
  merge_to_right: 'merge-right',
  right: 'right',
  'sharp right': 'sharp right',
  sharp_right: 'sharp right',
  none: 'none',
  '': 'none',
};

/** Left-to-right sort order of indications inside one lane glyph. */
export const INDICATION_ORDER: readonly LaneIndication[] = ['uturn', 'sharp left', 'left', 'merge-left', 'slight left', 'straight', 'none', 'slight right', 'merge-right', 'right', 'sharp right'];

export function normalizeIndication(s: string | undefined): LaneIndication | null {
  if (s === undefined) return null;
  return ALIASES[s.trim().toLowerCase()] ?? null;
}

/** Raw lane shape from Mapbox banner `sub` components (`directions`, `active`, `active_direction`) or intersections (`indications`, `valid`, `valid_indication`). */
export interface RawLane {
  type?: string;
  directions?: string[];
  indications?: string[];
  active?: boolean;
  valid?: boolean;
  active_direction?: string;
  valid_indication?: string;
}

/** One physical lane per raw entry, indications de-duplicated and ordered left→right. Unknown spellings become 'none'. */
export function parseLanes(raw: readonly RawLane[] | undefined): Lane[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  return raw.map((c) => {
    const ind = new Set<LaneIndication>();
    for (const d of c.indications ?? c.directions ?? []) ind.add(normalizeIndication(d) ?? 'none');
    if (ind.size === 0) ind.add('none');
    if (ind.size > 1) ind.delete('none');
    const directions = INDICATION_ORDER.filter((i) => ind.has(i));
    const valid = c.valid ?? c.active ?? false;
    const lane: Lane = { directions, valid, active: c.active ?? valid };
    const dir = normalizeIndication(c.active_direction ?? c.valid_indication);
    if (valid && dir && directions.includes(dir)) lane.activeDirection = dir;
    return lane;
  });
}

const SIDE: Record<LaneIndication, number> = { uturn: -3, 'sharp left': -3, left: -2, 'slight left': -1, 'merge-left': -1, straight: 0, none: 0, 'slight right': 1, 'merge-right': 1, right: 2, 'sharp right': 3 };

/** Indication of `lane` that matches the route maneuver, if any. */
export function matchingIndication(lane: Lane, modifier: ManeuverModifier | undefined): LaneIndication | null {
  const dirs = lane.directions as LaneIndication[];
  if (lane.activeDirection) return lane.activeDirection as LaneIndication;
  if (!lane.valid) return null;
  const m = normalizeIndication(modifier ?? 'straight') ?? 'straight';
  if (dirs.includes(m)) return m;
  // Same side (e.g. 'left' lane for a 'slight left' maneuver).
  const side = Math.sign(SIDE[m]);
  return dirs.find((d) => Math.sign(SIDE[d]) === side && d !== 'none') ?? (dirs.length === 1 ? dirs[0]! : null);
}

/**
 * Every lane of the approach, one entry per physical lane, each with all the movements it allows. Lanes that serve
 * the route are `valid`; when the data flags none, the lanes whose arrows point to the maneuver side are inferred.
 * When nothing can be inferred the strip is still shown, with no lane highlighted. Null only without lane data, for a
 * lone unmarked lane, or for implausibly wide strips.
 */
export function laneStrip(
  bannerLanes: readonly Lane[] | null | undefined,
  modifier: ManeuverModifier | undefined,
  intersectionLanes?: readonly Lane[] | null,
): Lane[] | null {
  const lanes = reconcileLanes(bannerLanes, intersectionLanes);
  if (!lanes || lanes.length < LANE_LIMITS.minLanes || lanes.length > LANE_LIMITS.maxLanes) return null;
  if (lanes.length === 1 && lanes[0]!.directions.every((d) => d === 'none')) return null;
  const out = lanes.map((l) => ({ ...l }));
  if (out.some((l) => l.valid)) return out;
  // No lane flagged valid (common on urban OSM data): infer the lanes whose arrows serve the maneuver side.
  const m = normalizeIndication(modifier ?? 'straight') ?? 'straight';
  const side = Math.sign(SIDE[m]);
  const serves = (l: Lane): boolean => (l.directions as LaneIndication[]).some((d) => d !== 'none' && (m === 'uturn' ? d === 'uturn' : Math.sign(SIDE[d]) === side));
  let inferred = out.filter(serves);
  if (inferred.length === 0 && out.every((l) => l.directions.every((d) => d === 'none'))) {
    // Unmarked lanes: a right turn is made from the right-most lane, a left/U-turn from the left-most.
    if (side > 0) inferred = [out[out.length - 1]!];
    else if (side < 0) inferred = [out[0]!];
    else inferred = out;
  }
  for (const l of inferred) {
    l.valid = true;
    l.active = true;
  }
  return out;
}

function merge(a: Lane, b: Lane): Lane {
  const set = new Set([...a.directions, ...b.directions]);
  if (set.size > 1) set.delete('none');
  const lane: Lane = { directions: INDICATION_ORDER.filter((i) => set.has(i)), valid: a.valid || b.valid, active: a.active || b.active };
  const dir = a.activeDirection ?? b.activeDirection;
  if (dir) lane.activeDirection = dir;
  return lane;
}

/**
 * Banner `sub` lanes and the lanes on the maneuver intersection describe the same approach. The banner (what Mapbox
 * itself shows) sets the lanes; with the same count, the intersection adds any movement or validity flag the banner
 * lacks. Lanes are never merged or dropped: every physical lane stays in the strip.
 */
export function reconcileLanes(banner: readonly Lane[] | null | undefined, intersection: readonly Lane[] | null | undefined): Lane[] | null {
  const a = banner && banner.length > 0 ? banner : null;
  const b = intersection && intersection.length > 0 ? intersection : null;
  if (!a && !b) return null;
  if (!a || !b) return (a ?? b)!.map((l) => ({ ...l, directions: [...l.directions] }));
  if (a.length !== b.length) return a.map((l) => ({ ...l, directions: [...l.directions] }));
  return a.map((l, i) => merge(l, b[i]!));
}
