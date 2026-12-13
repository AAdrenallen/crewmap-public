import { DRIVE_EST } from '../friend';
import { EARTH_RADIUS_M, haversineM, toLocalXY, type LatLng } from '../geo';
import { MEETUP } from './thresholds';

/**
 * Fair meeting point (D86), pure. Minimax fairness: the chosen spot minimises the slowest person's drive time; among
 * spots within `tieTolS` of that best, the lowest total time wins (named places get a small bonus). Candidates are the
 * geometric fair centre (smallest enclosing circle), the centroid and geometric median, rings around the fair centre,
 * and named places (POIs) inside the people's hull. One Matrix call scores them (people × candidates); `null` cells
 * mean "no route" (water, closed area) and drop that candidate. Offline, straight-line estimates stand in.
 */

export interface MeetPerson extends LatLng {
  id: string;
  /** Position is a coarse cell (approximate / city sharing): every ETA for this person is approximate. */
  approx: boolean;
}

export interface MeetPoi extends LatLng {
  id: string;
  name: string;
  category?: string;
}

export type CandidateKind = 'centre' | 'ring' | 'poi';

export interface MeetCandidate extends LatLng {
  id: string;
  kind: CandidateKind;
  /** POI name; '' for geometric points (named after the road they snap to, when known). */
  name: string;
  category?: string;
}

/** Where a candidate snapped on the road network (Matrix `destinations[]`). */
export interface MeetSnap {
  location: LatLng;
  name: string;
  distanceM: number;
}

export interface MeetEta {
  id: string;
  s: number;
  /** Straight-line estimate, or the person's position is approximate. */
  approx: boolean;
}

export interface MeetSuggestion extends LatLng {
  id: string;
  kind: CandidateKind;
  name: string;
  category?: string;
  /** Per person, in the order of `people`. */
  etas: MeetEta[];
  maxS: number;
  totalS: number;
}

// --- geometry (local metres around an origin) ---------------------------------------------------------------------

interface XY {
  x: number;
  y: number;
}

const RAD = Math.PI / 180;

function fromLocalXY(origin: LatLng, p: XY): LatLng {
  const lat = origin.lat + p.y / (EARTH_RADIUS_M * RAD);
  const lng = origin.lng + p.x / (EARTH_RADIUS_M * RAD * Math.cos(origin.lat * RAD));
  return { lat, lng };
}

const dist = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);

interface Circle {
  x: number;
  y: number;
  r: number;
}

function circle2(a: XY, b: XY): Circle {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: dist(a, b) / 2 };
}

function circle3(a: XY, b: XY, c: XY): Circle | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { x, y, r: dist({ x, y }, a) };
}

const inside = (c: Circle, p: XY) => dist(c, p) <= c.r + 1e-6;

/** Smallest enclosing circle (incremental, deterministic; n ≤ a dozen). Its centre minimises the max straight-line distance. */
export function enclosingCircle(pts: readonly XY[]): Circle {
  if (pts.length === 0) return { x: 0, y: 0, r: 0 };
  let c: Circle = { x: pts[0]!.x, y: pts[0]!.y, r: 0 };
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    if (inside(c, p)) continue;
    c = { x: p.x, y: p.y, r: 0 };
    for (let j = 0; j < i; j++) {
      const q = pts[j]!;
      if (inside(c, q)) continue;
      c = circle2(p, q);
      for (let k = 0; k < j; k++) {
        const s = pts[k]!;
        if (inside(c, s)) continue;
        // Colinear triples have no circumcircle: the widest pair's circle covers them.
        c = circle3(p, q, s) ?? [circle2(p, q), circle2(p, s), circle2(q, s)].reduce((m, x) => (x.r > m.r ? x : m));
      }
    }
  }
  return c;
}

/** Geometric median (Weiszfeld): minimises the total straight-line distance. */
function geometricMedian(pts: readonly XY[]): XY {
  let m: XY = { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
  for (let it = 0; it < 60; it++) {
    let nx = 0;
    let ny = 0;
    let w = 0;
    for (const p of pts) {
      const d = dist(p, m);
      if (d < 1e-3) return p;
      nx += p.x / d;
      ny += p.y / d;
      w += 1 / d;
    }
    const next = { x: nx / w, y: ny / w };
    if (dist(next, m) < 0.5) return next;
    m = next;
  }
  return m;
}

/** Convex hull (monotone chain), counter-clockwise; 1 or 2 points for degenerate (same spot / colinear) input. */
export function convexHull(pts: readonly XY[]): XY[] {
  const s = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const uniq = s.filter((p, i) => i === 0 || dist(p, s[i - 1]!) > 1e-6);
  if (uniq.length < 3) return uniq;
  const cross = (o: XY, a: XY, b: XY) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: XY[] = [];
  for (const p of uniq) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (let i = uniq.length - 1; i >= 0; i--) {
    const p = uniq[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function segDist(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** Distance (m) from a point to the hull: 0 inside. */
export function hullDistance(hull: readonly XY[], p: XY): number {
  if (hull.length === 0) return Infinity;
  if (hull.length === 1) return dist(hull[0]!, p);
  if (hull.length === 2) return segDist(p, hull[0]!, hull[1]!);
  let inPoly = true;
  let best = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) inPoly = false;
    best = Math.min(best, segDist(p, a, b));
  }
  return inPoly ? 0 : best;
}

// --- estimates --------------------------------------------------------------------------------------------------------

/** Straight-line drive estimate (s), the same model as the friend-ETA fallback (`DRIVE_EST`). */
export function estimateDriveS(a: LatLng, b: LatLng): number {
  return Math.round((haversineM(a, b) * DRIVE_EST.roadFactor) / DRIVE_EST.avgMps);
}

function straightKey(people: readonly LatLng[], c: LatLng): { max: number; total: number } {
  let max = 0;
  let total = 0;
  for (const p of people) {
    const d = haversineM(p, c);
    max = Math.max(max, d);
    total += d;
  }
  return { max, total };
}

// --- candidates -------------------------------------------------------------------------------------------------------

export interface FairCentre {
  /** Smallest-enclosing-circle centre: the straight-line minimax point. */
  centre: LatLng;
  /** Its radius (m): the slowest person's straight-line distance from `centre`. */
  radiusM: number;
}

/** The straight-line fair centre of a group (also where named places are searched). */
export function fairCentre(people: readonly LatLng[]): FairCentre {
  if (people.length === 0) return { centre: { lat: 0, lng: 0 }, radiusM: 0 };
  const origin = { lat: people.reduce((s, p) => s + p.lat, 0) / people.length, lng: people.reduce((s, p) => s + p.lng, 0) / people.length };
  const c = enclosingCircle(people.map((p) => toLocalXY(origin, p)));
  return { centre: fromLocalXY(origin, c), radiusM: c.r };
}

/** Search radius for named places around the fair centre. */
export function poiSearchRadiusM(radiusM: number): number {
  return Math.min(MEETUP.poiRadiusMaxM, Math.max(MEETUP.poiRadiusMinM, radiusM * MEETUP.poiRadiusFrac));
}

/**
 * Up to `max` candidates: the fair centre, centroid and median first, then named places (best straight-line minimax
 * first, up to `poiShare` of the slots) and ring points around the fair centre. Named places outside the people's
 * hull (plus a buffer) or far outside the fairness lens are skipped. Duplicates within `dedupeM` collapse.
 */
export function meetCandidates(people: readonly LatLng[], pois: readonly MeetPoi[], max: number): MeetCandidate[] {
  if (people.length < 2 || max <= 0) return [];
  const origin = { lat: people.reduce((s, p) => s + p.lat, 0) / people.length, lng: people.reduce((s, p) => s + p.lng, 0) / people.length };
  const xy = people.map((p) => toLocalXY(origin, p));
  const sec = enclosingCircle(xy);
  const hull = convexHull(xy);
  const r = sec.r;

  const centres: MeetCandidate[] = [
    { id: 'centre', kind: 'centre', name: '', ...fromLocalXY(origin, sec) },
    { id: 'centroid', kind: 'centre', name: '', ...origin },
    { id: 'median', kind: 'centre', name: '', ...fromLocalXY(origin, geometricMedian(xy)) },
  ];

  const rings: MeetCandidate[] = [];
  for (const [ri, ring] of MEETUP.rings.entries()) {
    const rad = Math.min(MEETUP.ringMaxM, Math.max(MEETUP.ringMinM, r * ring.frac));
    for (let k = 0; k < ring.n; k++) {
      const a = (2 * Math.PI * k) / ring.n + ri * 0.4;
      rings.push({ id: `ring${ri}-${k}`, kind: 'ring', name: '', ...fromLocalXY(origin, { x: sec.x + rad * Math.sin(a), y: sec.y + rad * Math.cos(a) }) });
    }
  }

  const buffer = Math.max(MEETUP.hullBufferM, r * MEETUP.hullBufferFrac);
  const lens = Math.max(r * MEETUP.poiLensFactor, r + MEETUP.ringMinM);
  const named: MeetCandidate[] = pois
    .filter((p) => hullDistance(hull, toLocalXY(origin, p)) <= buffer && straightKey(people, p).max <= lens)
    .map((p) => ({ id: `poi:${p.id}`, kind: 'poi' as const, name: p.name, lat: p.lat, lng: p.lng, ...(p.category ? { category: p.category } : {}) }));

  const byStraight = (a: MeetCandidate, b: MeetCandidate) => {
    const ka = straightKey(people, a);
    const kb = straightKey(people, b);
    return ka.max - kb.max || ka.total - kb.total;
  };
  named.sort(byStraight);
  rings.sort(byStraight);

  const out: MeetCandidate[] = [];
  const add = (c: MeetCandidate) => {
    if (out.length >= max || out.some((o) => haversineM(o, c) < MEETUP.dedupeM)) return false;
    out.push(c);
    return true;
  };
  for (const c of centres) add(c);
  const poiSlots = Math.floor((max - out.length) * MEETUP.poiShare);
  let used = 0;
  const rest: MeetCandidate[] = [];
  for (const c of named) {
    if (used < poiSlots && add(c)) used++;
    else rest.push(c);
  }
  // Rings fill the remaining slots; unused named places come after them.
  for (const c of [...rings, ...rest]) add(c);
  return out;
}

// --- scoring ----------------------------------------------------------------------------------------------------------

/** Matrix durations, people (rows) × candidates (columns); `null` = no route. */
export type DurationMatrix = readonly (readonly (number | null | undefined)[] | undefined)[];

const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/**
 * Score candidates and return the top suggestions.
 * - `durations` null (offline, budget out): straight-line estimates for everyone, all approximate.
 * - A person whose whole row is null (their origin did not snap, e.g. a coarse cell centre in a lake): estimates for
 *   that person only, flagged approximate; they do not drop every candidate.
 * - Otherwise a null cell drops that candidate (someone cannot drive there).
 * - A candidate that snapped farther than `maxSnapM` from a road is dropped; geometric spots take the snapped point
 *   and the road name.
 * - Nothing left: estimates for every candidate (better an approximate answer than none).
 */
export function rankMeetPoints(
  people: readonly MeetPerson[],
  candidates: readonly MeetCandidate[],
  durations: DurationMatrix | null,
  snaps: readonly (MeetSnap | null | undefined)[] = [],
  n: number = MEETUP.suggestions,
): MeetSuggestion[] {
  if (people.length < 2 || candidates.length === 0) return [];
  const deadRow = people.map((_, i) => !durations || !(durations[i] ?? []).some((v, j) => j < candidates.length && ok(v)));
  const score = (useMatrix: boolean): MeetSuggestion[] => {
    const out: MeetSuggestion[] = [];
    candidates.forEach((c, j) => {
      const snap = snaps[j];
      if (useMatrix && snap && snap.distanceM > MEETUP.maxSnapM) return;
      const at = useMatrix && snap && c.kind !== 'poi' ? snap.location : { lat: c.lat, lng: c.lng };
      const etas: MeetEta[] = [];
      for (const [i, p] of people.entries()) {
        const v = useMatrix && !deadRow[i] ? durations?.[i]?.[j] : undefined;
        if (useMatrix && !deadRow[i] && !ok(v)) return;
        etas.push(ok(v) ? { id: p.id, s: Math.round(v), approx: p.approx } : { id: p.id, s: estimateDriveS(p, at), approx: true });
      }
      const name = c.name || (useMatrix && snap ? snap.name : '');
      out.push({
        id: c.id,
        kind: c.kind,
        name,
        ...(c.category ? { category: c.category } : {}),
        lat: at.lat,
        lng: at.lng,
        etas,
        maxS: Math.max(...etas.map((e) => e.s)),
        totalS: etas.reduce((s, e) => s + e.s, 0),
      });
    });
    return out;
  };
  let scored = durations ? score(true) : [];
  if (scored.length === 0) scored = score(false);
  return pickSuggestions(scored, n);
}

/**
 * Greedy minimax-with-tolerance pick: each round, among the remaining spots whose slowest ETA is within `tieTolS` of
 * the remaining best, take the lowest total (named places get `poiBonusS`); spots within `minSepM` of a pick are skipped.
 */
export function pickSuggestions(scored: readonly MeetSuggestion[], n: number = MEETUP.suggestions): MeetSuggestion[] {
  let pool = [...scored];
  const picks: MeetSuggestion[] = [];
  const eff = (s: MeetSuggestion) => s.totalS - (s.kind === 'poi' ? MEETUP.poiBonusS : 0);
  while (picks.length < n && pool.length > 0) {
    const best = Math.min(...pool.map((s) => s.maxS));
    const band = pool.filter((s) => s.maxS <= best + MEETUP.tieTolS);
    band.sort((a, b) => eff(a) - eff(b) || a.maxS - b.maxS || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const pick = band[0]!;
    picks.push(pick);
    pool = pool.filter((s) => s !== pick && haversineM(s, pick) >= MEETUP.minSepM);
  }
  return picks;
}

// --- Matrix request ---------------------------------------------------------------------------------------------------

export type MeetBudget = 'ok' | 'lean' | 'off';

/** Candidates for one Matrix call with `people` sources; 0 = do not call (estimate offline). */
export function matrixCandidates(people: number, budget: MeetBudget, remainingElements = Infinity): number {
  if (budget === 'off' || people < 2) return 0;
  const cap = Math.min(budget === 'lean' ? MEETUP.leanElements : MEETUP.maxElements, remainingElements);
  const k = Math.min(MEETUP.matrixMaxCoords - people, Math.floor(cap / people));
  return k >= MEETUP.minCandidates ? k : 0;
}

/**
 * Matrix `driving` (25-coordinate profile) URL: people are the sources, candidates the destinations, so the billed
 * elements are people × candidates (never the full square).
 */
export function meetMatrixUrl(people: readonly LatLng[], candidates: readonly LatLng[], token: string): string {
  const coords = [...people, ...candidates].map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  const src = people.map((_, i) => i).join(';');
  const dst = candidates.map((_, j) => people.length + j).join(';');
  return `https://api.mapbox.com/directions-matrix/v1/mapbox/driving/${coords}?sources=${src}&destinations=${dst}&annotations=duration&access_token=${token}`;
}

export interface MbMatrixResponse {
  code?: string;
  durations?: (number | null)[][];
  destinations?: ({ location?: [number, number]; name?: string; distance?: number } | null)[];
}

/** Durations (people × candidates) and candidate snaps; null when the response is not usable. */
export function parseMeetMatrix(res: MbMatrixResponse | null | undefined, people: number, candidates: number): { durations: (number | null)[][]; snaps: (MeetSnap | null)[] } | null {
  if (!res || res.code !== 'Ok' || !Array.isArray(res.durations)) return null;
  const durations = Array.from({ length: people }, (_, i) => Array.from({ length: candidates }, (_, j) => {
    const v = res.durations?.[i]?.[j];
    return ok(v) ? v : null;
  }));
  const snaps = Array.from({ length: candidates }, (_, j) => {
    const d = res.destinations?.[j];
    if (!d || !Array.isArray(d.location) || !ok(d.distance ?? 0)) return null;
    return { location: { lat: d.location[1], lng: d.location[0] }, name: typeof d.name === 'string' ? d.name : '', distanceM: d.distance ?? 0 };
  });
  return { durations, snaps };
}

// --- named places (Search Box category) -------------------------------------------------------------------------------

/** Search Box `/category` around the fair centre (one billed search request). */
export function meetCategoryUrl(centre: LatLng, radiusM: number, token: string, lang: string): string {
  const dLat = radiusM / EARTH_RADIUS_M / RAD;
  const dLng = dLat / Math.cos(centre.lat * RAD);
  // minLon,minLat,maxLon,maxLat
  const box = [centre.lng - dLng, centre.lat - dLat, centre.lng + dLng, centre.lat + dLat];
  const p = new URLSearchParams({ access_token: token, language: lang, limit: '25', proximity: `${centre.lng},${centre.lat}`, bbox: box.map((v) => v.toFixed(5)).join(',') });
  return `https://api.mapbox.com/search/searchbox/v1/category/${MEETUP.searchCategory}?${p.toString()}`;
}

/** Named places from a Search Box category response; malformed features are skipped. */
export function parseMeetCategory(res: unknown): MeetPoi[] {
  const feats = (res as { features?: unknown[] } | null)?.features;
  if (!Array.isArray(feats)) return [];
  const out: MeetPoi[] = [];
  for (const f of feats) {
    if (!f || typeof f !== 'object') continue;
    const o = f as { properties?: { mapbox_id?: unknown; name?: unknown; poi_category?: unknown }; geometry?: { coordinates?: unknown } };
    const c = o.geometry?.coordinates;
    const name = o.properties?.name;
    const lng = Array.isArray(c) ? Number(c[0]) : NaN;
    const lat = Array.isArray(c) ? Number(c[1]) : NaN;
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180) || typeof name !== 'string' || !name) continue;
    const cat = Array.isArray(o.properties?.poi_category) && typeof o.properties.poi_category[0] === 'string' ? o.properties.poi_category[0] : undefined;
    out.push({ id: typeof o.properties?.mapbox_id === 'string' ? o.properties.mapbox_id : `${lat},${lng}`, name: name.slice(0, 60), lat, lng, ...(cat ? { category: cat } : {}) });
  }
  return out;
}
