import { angleDiffDeg, bearingDeg, pointAlong, projectOnSegment, type BBox, type LatLng } from '../geo';
import type { NavRoute } from './route';

/**
 * Lane dividers from OpenStreetMap `change:lanes` (owner request C). Mapbox lane data says which way each lane goes
 * but not whether the line between two lanes may be crossed; OSM `change:lanes` does, for the roads where it is mapped.
 * The ways come from Overpass (client in `@crewmap/hazards`, cached per small route tile on the phone); this module is
 * the pure part: query text, response parsing, matching a way to the approach of a maneuver by geometry, and turning
 * its tags into one divider per gap between lanes. Without a match the strip keeps its plain dashed look.
 */
export const LANE_MARKINGS = {
  /** Tile size (deg) of the on-device cache: ~1.1 km north-south. */
  tileDeg: 0.01,
  /** Tiles fetched for one route at most (nearest maneuvers first). */
  maxTilesPerRoute: 30,
  /** Route points this far (m) before the maneuver are matched to OSM ways; the junction node itself is skipped. */
  sampleM: [15, 30, 45, 60],
  /** A way matches a sample when it passes within this distance (m)… */
  matchM: 15,
  /** …and runs parallel to the route within this angle (deg), in either direction. */
  parallelDeg: 25,
} as const;

/** OSM `change:lanes` values: may a driver leave this lane to the left / right? */
export type LaneChange = 'yes' | 'no' | 'not_left' | 'not_right' | 'only_left' | 'only_right';

/** Divider between two adjacent lanes. `kind` names the left side's marking first: `dashed-solid` may be crossed from the left lane only. */
export interface LaneDivider {
  /** The lane on the left may move right across this line. */
  toRight: boolean;
  /** The lane on the right may move left across this line. */
  toLeft: boolean;
  kind: 'dashed' | 'solid' | 'dashed-solid' | 'solid-dashed';
}

const CHANGES = new Set<LaneChange>(['yes', 'no', 'not_left', 'not_right', 'only_left', 'only_right']);

/** `yes|not_left|no` → one entry per lane (left → right), or null when any entry is unknown. */
export function parseChangeLanes(value: string | undefined): LaneChange[] | null {
  if (!value) return null;
  const out: LaneChange[] = [];
  for (const raw of value.split('|')) {
    const v = raw.trim().toLowerCase() as LaneChange;
    if (!CHANGES.has(v)) return null;
    out.push(v);
  }
  return out;
}

const mayGoRight = (c: LaneChange) => c === 'yes' || c === 'not_left' || c === 'only_right';
const mayGoLeft = (c: LaneChange) => c === 'yes' || c === 'not_right' || c === 'only_left';

/** One divider per gap between lanes (n lanes → n − 1 dividers). */
export function dividersFromChanges(changes: readonly LaneChange[]): LaneDivider[] {
  const out: LaneDivider[] = [];
  for (let i = 0; i + 1 < changes.length; i++) {
    const toRight = mayGoRight(changes[i]!);
    const toLeft = mayGoLeft(changes[i + 1]!);
    const kind = toRight && toLeft ? 'dashed' : !toRight && !toLeft ? 'solid' : toRight ? 'dashed-solid' : 'solid-dashed';
    out.push({ toRight, toLeft, kind });
  }
  return out;
}

/** OSM way as cached on the phone: geometry and only the tags lane guidance reads. */
export interface OsmLaneWay {
  id: number;
  geometry: LatLng[];
  tags: Record<string, string>;
}

const KEPT_TAGS = ['highway', 'oneway', 'junction', 'lanes', 'lanes:forward', 'lanes:backward', 'change:lanes', 'change:lanes:forward', 'change:lanes:backward'];

/**
 * Overpass QL for every road way with a `turn:lanes*` or `change:lanes*` tag inside any of `boxes`, with geometry.
 * `turn:lanes` ways are the ones Mapbox's lane data comes from, so nearly every lane maneuver finds its approach way
 * (one-way or not, lane counts per direction) even where no `change:lanes` is mapped.
 */
export function laneWaysQuery(boxes: readonly BBox[], timeoutS = 20): string {
  const f = (n: number) => n.toFixed(5);
  const parts = boxes.map((b) => `way["highway"][~"^(turn|change):lanes"~"."](${f(b.south)},${f(b.west)},${f(b.north)},${f(b.east)});`);
  return `[out:json][timeout:${timeoutS}];(${parts.join('')});out tags geom;`;
}

/** Overpass JSON (`out tags geom`) → lane ways. Malformed elements are skipped; anything that is not a result gives null. */
export function parseLaneWays(json: unknown): OsmLaneWay[] | null {
  const els = (json as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(els)) return null;
  const out: OsmLaneWay[] = [];
  for (const e of els as { type?: unknown; id?: unknown; tags?: unknown; geometry?: unknown }[]) {
    if (!e || e.type !== 'way' || typeof e.id !== 'number' || !Array.isArray(e.geometry) || !e.tags || typeof e.tags !== 'object') continue;
    const geometry: LatLng[] = [];
    for (const g of e.geometry as { lat?: unknown; lon?: unknown }[]) {
      if (g && typeof g.lat === 'number' && typeof g.lon === 'number') geometry.push({ lat: g.lat, lng: g.lon });
    }
    if (geometry.length < 2) continue;
    const src = e.tags as Record<string, unknown>;
    const tags: Record<string, string> = {};
    for (const k of KEPT_TAGS) if (typeof src[k] === 'string') tags[k] = src[k];
    out.push({ id: e.id, geometry, tags });
  }
  return out;
}

export interface LaneTile {
  key: string;
  bbox: BBox;
}

export function laneTile(p: LatLng, deg: number = LANE_MARKINGS.tileDeg): LaneTile {
  const y = Math.floor(p.lat / deg);
  const x = Math.floor(p.lng / deg);
  return { key: `${y}:${x}`, bbox: { south: y * deg, west: x * deg, north: (y + 1) * deg, east: (x + 1) * deg } };
}

/** Steps whose maneuver has lane data (banner `sub` lanes before it, or intersection lanes on it). */
export function laneManeuverSteps(route: NavRoute): number[] {
  const out: number[] = [];
  for (let i = 1; i < route.steps.length; i++) {
    const s = route.steps[i]!;
    if (s.maneuverLanes?.length || route.steps[i - 1]!.banners.some((b) => b.lanes?.length)) out.push(i);
  }
  return out;
}

/** Cache tiles covering the approach of every lane maneuver, in route order, at most `maxTilesPerRoute`. */
export function routeLaneTiles(route: NavRoute): LaneTile[] {
  const seen = new Map<string, LaneTile>();
  const maxBack = LANE_MARKINGS.sampleM[LANE_MARKINGS.sampleM.length - 1]!;
  for (const i of laneManeuverSteps(route)) {
    const at = route.steps[i]!.startAlongM;
    for (const p of [pointAlong(route.geometry, route.cum, at), pointAlong(route.geometry, route.cum, Math.max(0, at - maxBack))]) {
      const t = laneTile(p);
      if (!seen.has(t.key)) seen.set(t.key, t);
      if (seen.size >= LANE_MARKINGS.maxTilesPerRoute) return [...seen.values()];
    }
  }
  return [...seen.values()];
}

/** Lane tags of the way that carries the approach to a maneuver, already turned to our direction of travel. */
export interface ApproachMarkings {
  wayId: number;
  /** `change:lanes` for our direction, left → right; null when the way has none for it. */
  changes: LaneChange[] | null;
  /** Lanes in the opposite direction on the same way (0 when one-way); null when unknown. */
  opposite: number | null;
}

const ONEWAY_YES = new Set(['yes', '1', 'true']);

function onewayOf(w: OsmLaneWay): 1 | -1 | 0 {
  const o = w.tags.oneway;
  if (o === '-1' || o === 'reverse') return -1;
  if (o && ONEWAY_YES.has(o)) return 1;
  if (o === 'no') return 0;
  if (w.tags.highway === 'motorway' || w.tags.junction === 'roundabout') return 1;
  return 0;
}

const int = (s: string | undefined): number | null => {
  const n = s === undefined ? NaN : Number.parseInt(s, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** Travel direction along the way that best fits the route just before step `stepIndex`'s maneuver, or null. */
export function matchApproachWay(route: NavRoute, stepIndex: number, ways: readonly OsmLaneWay[]): { way: OsmLaneWay; forward: boolean } | null {
  const step = route.steps[stepIndex];
  const prev = route.steps[stepIndex - 1];
  if (!step || !prev) return null;
  const at = step.startAlongM;
  const room = at - prev.startAlongM - 5;
  const samples = LANE_MARKINGS.sampleM.filter((d) => d <= room).map((d) => {
    const p = pointAlong(route.geometry, route.cum, at - d);
    const brg = bearingDeg(pointAlong(route.geometry, route.cum, at - d - 4), pointAlong(route.geometry, route.cum, at - d + 4));
    return { p, brg };
  });
  if (samples.length === 0) return null;
  let best: { way: OsmLaneWay; forward: boolean; hits: number; dist: number } | null = null;
  for (const way of ways) {
    let fwd = 0;
    let back = 0;
    let dist = 0;
    for (const s of samples) {
      let near: { d: number; brg: number } | null = null;
      for (let i = 0; i + 1 < way.geometry.length; i++) {
        const a = way.geometry[i]!;
        const b = way.geometry[i + 1]!;
        const d = projectOnSegment(s.p, a, b).distanceM;
        if (d <= LANE_MARKINGS.matchM && (!near || d < near.d)) near = { d, brg: bearingDeg(a, b) };
      }
      if (!near) continue;
      const diff = Math.abs(angleDiffDeg(near.brg, s.brg));
      if (diff <= LANE_MARKINGS.parallelDeg) fwd++;
      else if (diff >= 180 - LANE_MARKINGS.parallelDeg) back++;
      else continue;
      dist += near.d;
    }
    const hits = Math.max(fwd, back);
    if (hits * 2 < samples.length || hits === 0) continue;
    const forward = fwd >= back;
    const ow = onewayOf(way);
    if ((ow === 1 && !forward) || (ow === -1 && forward)) continue;
    const mean = dist / (fwd + back);
    if (!best || hits > best.hits || (hits === best.hits && mean < best.dist)) best = { way, forward, hits, dist: mean };
  }
  return best ? { way: best.way, forward: best.forward } : null;
}

/** OSM lane tags for the approach to step `stepIndex`'s maneuver, or null when no way matches. */
export function approachMarkings(route: NavRoute, stepIndex: number, ways: readonly OsmLaneWay[]): ApproachMarkings | null {
  const m = matchApproachWay(route, stepIndex, ways);
  if (!m) return null;
  const t = m.way.tags;
  if (onewayOf(m.way) !== 0) return { wayId: m.way.id, changes: parseChangeLanes(t['change:lanes']), opposite: 0 };
  const ours = m.forward ? 'forward' : 'backward';
  const theirs = m.forward ? 'backward' : 'forward';
  const total = int(t.lanes);
  const mine = int(t[`lanes:${ours}`]);
  const opposite = int(t[`lanes:${theirs}`]) ?? (total !== null && mine !== null && total >= mine ? total - mine : null);
  return { wayId: m.way.id, changes: parseChangeLanes(t[`change:lanes:${ours}`]), opposite };
}

/** Matched approach tags for every lane maneuver of the route, keyed by step index. */
export function routeLaneMarkings(route: NavRoute, ways: readonly OsmLaneWay[]): Map<number, ApproachMarkings> {
  const out = new Map<number, ApproachMarkings>();
  if (ways.length === 0) return out;
  for (const i of laneManeuverSteps(route)) {
    const m = approachMarkings(route, i, ways);
    if (m) out.set(i, m);
  }
  return out;
}

/** Dividers for a strip of `laneCount` lanes, or null when OSM has no `change:lanes` for it or counts a different number of lanes. */
export function stripDividers(m: ApproachMarkings | null | undefined, laneCount: number): LaneDivider[] | null {
  if (!m?.changes || m.changes.length !== laneCount || laneCount < 2) return null;
  return dividersFromChanges(m.changes);
}
