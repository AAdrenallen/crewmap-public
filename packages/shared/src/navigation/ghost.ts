import { bearingDeg, haversineM, type LatLng } from '../geo';

/**
 * Ghost rider (D111): on a repeated route, your personal best replays as a translucent car on the map and a
 * time-ahead/behind pill. Pure and on-device: signatures come from the existing trips store, nothing is sent anywhere.
 */
export const GHOST = {
  /** Start and destination must each be this close to a past drive's ends. */
  matchRadiusM: 250,
  /** A past drive needs at least this many recorded points to be replayable. */
  minSamples: 10,
  /** Signature index size (LRU: the least recently used or newest drives stay). */
  maxSignatures: 50,
  /** The ghost's replay is thinned to about this many points. */
  maxPoints: 240,
  /** Route-key grid (about 250 m) for the per-route opt-in. */
  keyGridDeg: 0.0025,
  /** Per-route opt-ins kept. */
  maxOptIns: 50,
} as const;

/** What the index remembers about one completed drive (no points). */
export interface RouteSignature {
  tripId: string;
  start: LatLng;
  end: LatLng;
  durationS: number;
  distanceM: number;
  /** Recorded point count. */
  n: number;
  /** No risky events and not a passenger trip. */
  clean: boolean;
  endedAt: number;
  /** Last time this drive was offered as a ghost (LRU order); endedAt until then. */
  usedAt: number;
}

export interface GhostPoint {
  /** Seconds since the drive started. */
  t: number;
  lat: number;
  lng: number;
  /** Metres driven since the start. */
  d: number;
}

export interface GhostRun {
  tripId: string;
  durationS: number;
  distanceM: number;
  points: GhostPoint[];
}

export interface GhostState {
  /** [lat, lng, bearing]. */
  pos: [number, number, number];
  /** Seconds: positive = you are ahead of the ghost. */
  deltaS: number;
}

interface TripLike {
  id: string;
  startedAt: number;
  endedAt: number;
  durationS: number;
  distanceM: number;
  passenger: boolean;
  events: readonly unknown[];
  points: readonly { t: number; lat: number; lng: number }[];
}

export function signatureOf(trip: TripLike): RouteSignature | null {
  const first = trip.points[0];
  const last = trip.points[trip.points.length - 1];
  if (!first || !last) return null;
  return {
    tripId: trip.id,
    start: { lat: first.lat, lng: first.lng },
    end: { lat: last.lat, lng: last.lng },
    durationS: trip.durationS,
    distanceM: trip.distanceM,
    n: trip.points.length,
    clean: !trip.passenger && trip.events.length === 0,
    endedAt: trip.endedAt,
    usedAt: trip.endedAt,
  };
}

/** Keeps the `max` most recently used signatures (one per trip id), newest first. */
export function indexSignatures(sigs: readonly RouteSignature[], max: number = GHOST.maxSignatures): RouteSignature[] {
  const byId = new Map<string, RouteSignature>();
  for (const s of sigs) byId.set(s.tripId, s);
  return [...byId.values()].sort((a, b) => b.usedAt - a.usedAt).slice(0, max);
}

/**
 * The personal best for this start and destination: the fastest clean matching drive, else the only matching drive.
 * Drives with fewer than `minSamples` points never match.
 */
export function matchRepeatRoute(start: LatLng, dest: LatLng, history: readonly RouteSignature[]): RouteSignature | null {
  const hits = history.filter(
    (s) =>
      s.n >= GHOST.minSamples &&
      s.durationS > 0 &&
      haversineM(start, s.start) <= GHOST.matchRadiusM &&
      haversineM(dest, s.end) <= GHOST.matchRadiusM,
  );
  if (hits.length === 0) return null;
  const clean = hits.filter((s) => s.clean);
  const pool = clean.length > 0 ? clean : hits;
  let best: RouteSignature | null = null;
  for (const s of pool) if (!best || s.durationS < best.durationS) best = s;
  return best;
}

/** Stable key of a route's ends on a ~250 m grid, for the remembered opt-in. */
export function ghostRouteKey(start: LatLng, dest: LatLng): string {
  const g = (v: number) => Math.round(v / GHOST.keyGridDeg);
  return `${g(start.lat)},${g(start.lng)}>${g(dest.lat)},${g(dest.lng)}`;
}

/** Adds a key to the opt-in list (newest last, capped). */
export function addOptIn(keys: readonly string[], key: string): string[] {
  return [...keys.filter((k) => k !== key), key].slice(-GHOST.maxOptIns);
}

/** Builds the replay from a stored trip: thinned, times relative to the first point (epoch ms in), distance accumulated. */
export function buildGhostRun(trip: TripLike): GhostRun | null {
  const pts = trip.points;
  if (pts.length < GHOST.minSamples) return null;
  const step = Math.max(1, Math.ceil(pts.length / GHOST.maxPoints));
  const picked: { t: number; lat: number; lng: number }[] = [];
  for (let i = 0; i < pts.length; i += step) picked.push(pts[i]!);
  const lastP = pts[pts.length - 1]!;
  if (picked[picked.length - 1] !== lastP) picked.push(lastP);
  const t0 = picked[0]!.t;
  const out: GhostPoint[] = [];
  let d = 0;
  for (let i = 0; i < picked.length; i++) {
    const p = picked[i]!;
    if (i > 0) d += haversineM(picked[i - 1]!, p);
    out.push({ t: (p.t - t0) / 1000, lat: p.lat, lng: p.lng, d });
  }
  const dur = out[out.length - 1]!.t;
  if (dur <= 0) return null;
  return { tripId: trip.id, durationS: dur, distanceM: d, points: out };
}

/** Index of the last point with key(point) <= v (binary search); keys are non-decreasing. */
function lowerIdx(points: readonly GhostPoint[], v: number, key: (p: GhostPoint) => number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (key(points[mid]!) <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Seconds into the ghost's drive when it was `distM` metres along (clamped to the drive). */
export function ghostTimeAtDist(run: GhostRun, distM: number): number {
  const pts = run.points;
  const last = pts[pts.length - 1]!;
  if (distM <= 0) return 0;
  if (distM >= last.d) return last.t;
  const i = lowerIdx(pts, distM, (p) => p.d);
  const a = pts[i]!;
  const b = pts[i + 1] ?? a;
  const span = b.d - a.d;
  return span > 0 ? a.t + ((distM - a.d) / span) * (b.t - a.t) : a.t;
}

/** Where the ghost is `elapsedS` seconds into the drive (clamped), with its travel bearing. */
export function ghostPosAt(run: GhostRun, elapsedS: number): [number, number, number] {
  const pts = run.points;
  const last = pts[pts.length - 1]!;
  const t = Math.min(Math.max(elapsedS, 0), last.t);
  const i = Math.max(0, Math.min(lowerIdx(pts, t, (p) => p.t), pts.length - 2));
  const a = pts[i]!;
  const b = pts[i + 1] ?? a;
  const span = b.t - a.t;
  const f = span > 0 ? (t - a.t) / span : 0;
  const bearing = a === b ? 0 : bearingDeg(a, b);
  return [a.lat + (b.lat - a.lat) * f, a.lng + (b.lng - a.lng) * f, bearing];
}

/** Ghost marker position at `elapsedS`, and how far ahead (>0) or behind (<0) you are at `currentDistAlongM`. */
export function computeGhostState(run: GhostRun, elapsedS: number, currentDistAlongM: number): GhostState {
  return { pos: ghostPosAt(run, elapsedS), deltaS: ghostTimeAtDist(run, currentDistAlongM) - elapsedS };
}

/** "-2m 14s" (ahead), "+1m 05s" (behind), "-42s"; under half a second reads "0s". */
export function formatGhostDelta(deltaS: number): string {
  const s = Math.round(Math.abs(deltaS));
  if (s === 0) return '0s';
  const sign = deltaS > 0 ? '-' : '+';
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${sign}${m}m ${String(r).padStart(2, '0')}s` : `${sign}${r}s`;
}
