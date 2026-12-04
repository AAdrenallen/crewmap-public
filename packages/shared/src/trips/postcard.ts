import { angleDiffDeg, bboxOf, bearingDeg, haversineM, normalizeDeg, type LatLng } from '../geo';
import { simplifyPolyline } from '../navigation/candidates';

/**
 * 3D postcard trip replay (D112): a finished drive (or convoy) squeezed into a 10 s tilted-map diorama where every
 * participant's ride glides along their own track while the camera slowly orbits. Pure and deterministic: the same
 * input always gives the same scene (no clock, no randomness), so the app only samples it per frame.
 */

export const POSTCARD = {
  durationMs: 10_000,
  /** Douglas-Peucker cap for the drawn route (my drive). */
  routePts: 120,
  /** Cap per crewmate track. */
  crewPts: 60,
  /** A crewmate counts as "there" when this many of their fixes sit within `nearM` of me at the same moment. */
  nearM: 500,
  minNearFixes: 3,
  /** Fixes this far outside my drive window are ignored. */
  slackMs: 5 * 60_000,
  /** Camera: starts looking along the drive, turns this far over the scene. */
  orbitDeg: 90,
  /** Trail length behind each car, as a fraction of the scene. */
  trail: 0.12,
  /** Most participants drawn (me included). */
  maxCars: 8,
  /** A song queued this long before the start still counts (the queue starts at the kerb). */
  songSlackMs: 10 * 60_000,
} as const;

export interface PostcardFix extends LatLng {
  t: number;
}

export interface PostcardPerson {
  id: string;
  name: string;
  rideId: string;
  avatarId: string;
}

export interface PostcardSong {
  title: string;
  artist?: string;
  /** When it was queued or started (ms epoch). */
  at: number;
}

export interface PostcardInput {
  /** My finished drive (or my side of a convoy). */
  trip: { startedAt: number; endedAt: number; distanceM: number; durationS: number; points: readonly PostcardFix[] };
  me: PostcardPerson;
  /**
   * Crewmates' fixes as this phone received them, at the precision they chose to share (never refined or snapped).
   * Only crewmates who were actually near me make it into the scene.
   */
  crew: readonly (PostcardPerson & { fixes: readonly PostcardFix[] })[];
  /** Crew music queue log (D92), queued text only. */
  songs?: readonly PostcardSong[];
  title: string;
}

/** [tNorm 0..1, lat, lng, bearing°] */
export type PostcardSample = [number, number, number, number];

export interface PostcardTrack extends PostcardPerson {
  me: boolean;
  samples: PostcardSample[];
}

export interface PostcardScene {
  durationMs: number;
  bounds: { north: number; south: number; east: number; west: number };
  /** My route, simplified (≤ routePts), as [lng, lat] for the map. */
  route: [number, number][];
  tracks: PostcardTrack[];
  title: string;
  stats: { distM: number; durS: number; topTrack?: string };
  /** Camera bearing at p = 0 (the drive's overall direction). */
  orbitStart: number;
}

export interface PostcardCar {
  id: string;
  lat: number;
  lng: number;
  bearing: number;
  /** False before the car's first sample (a crewmate who joined later); a finished car parks at its last one. */
  visible: boolean;
}

/** Douglas-Peucker down to at most `n` points, keeping the original objects (and so their times). */
export function simplifyKeep<T extends LatLng>(pts: readonly T[], n: number): T[] {
  if (pts.length <= n) return pts.slice();
  let lo = 0;
  let hi = 50_000;
  let best = simplifyPolyline(pts as T[], hi) as T[];
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    const s = simplifyPolyline(pts as T[], mid) as T[];
    if (s.length <= n) {
      best = s;
      hi = mid;
    } else lo = mid;
  }
  return best;
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

function toSamples(pts: readonly PostcardFix[], t0: number, span: number): PostcardSample[] {
  const out: PostcardSample[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const nxt = pts[i + 1];
    const prv = pts[i - 1];
    const b = nxt && haversineM(p, nxt) > 1 ? bearingDeg(p, nxt) : prv ? (out[out.length - 1]?.[3] ?? 0) : 0;
    out.push([round(Math.min(1, Math.max(0, (p.t - t0) / span)), 5), p.lat, p.lng, round(b, 1)]);
  }
  // A first point with no movement ahead takes the next real bearing.
  if (out.length > 1 && out[0]![3] === 0) out[0]![3] = out.find((s) => s[3] !== 0)?.[3] ?? 0;
  return out;
}

/** My position at time t (linear between fixes), or null outside my drive. */
function myPosAt(pts: readonly PostcardFix[], t: number): LatLng | null {
  if (pts.length === 0 || t < pts[0]!.t || t > pts[pts.length - 1]!.t) return null;
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const a = pts[lo]!;
  const b = pts[hi]!;
  const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}

const songKey = (s: PostcardSong) => `${s.title.trim().toLowerCase()}|${(s.artist ?? '').trim().toLowerCase()}`;

/** Most-queued song inside the drive (ties: the earliest). */
export function topSong(songs: readonly PostcardSong[], from: number, to: number): string | undefined {
  const tally = new Map<string, { n: number; first: number; s: PostcardSong }>();
  for (const s of songs) {
    if (!s.title.trim() || s.at < from - POSTCARD.songSlackMs || s.at > to) continue;
    const k = songKey(s);
    const cur = tally.get(k);
    if (cur) {
      cur.n++;
      if (s.at < cur.first) cur.first = s.at;
    } else tally.set(k, { n: 1, first: s.at, s });
  }
  const best = [...tally.values()].sort((a, b) => b.n - a.n || a.first - b.first)[0];
  if (!best) return undefined;
  return best.s.artist?.trim() ? `${best.s.title.trim()} · ${best.s.artist.trim()}` : best.s.title.trim();
}

/** Builds the scene; null when my drive has fewer than 2 points. */
export function buildPostcard(input: PostcardInput): PostcardScene | null {
  const mine = [...input.trip.points].sort((a, b) => a.t - b.t);
  if (mine.length < 2) return null;
  const t0 = Math.min(input.trip.startedAt, mine[0]!.t);
  const t1 = Math.max(input.trip.endedAt, mine[mine.length - 1]!.t);
  const span = Math.max(1, t1 - t0);

  const myRoute = simplifyKeep(mine, POSTCARD.routePts);
  const tracks: PostcardTrack[] = [{ ...pick(input.me), me: true, samples: toSamples(myRoute, t0, span) }];

  const crew = [...input.crew].filter((c) => c.id !== input.me.id).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const c of crew) {
    if (tracks.length >= POSTCARD.maxCars) break;
    const fixes = c.fixes.filter((f) => f.t >= t0 - POSTCARD.slackMs && f.t <= t1 + POSTCARD.slackMs).sort((a, b) => a.t - b.t);
    if (fixes.length < 2) continue;
    let near = 0;
    for (const f of fixes) {
      const m = myPosAt(mine, f.t);
      if (m && haversineM(m, f) <= POSTCARD.nearM) near++;
    }
    if (near < POSTCARD.minNearFixes) continue;
    tracks.push({ ...pick(c), me: false, samples: toSamples(simplifyKeep(fixes, POSTCARD.crewPts), t0, span) });
  }

  const all = tracks.flatMap((tr) => tr.samples.map((s) => ({ lat: s[1], lng: s[2] })));
  // Orbit-safe bounds: the square around the circle that holds every point, so no heading crops the drive.
  const bb = bboxOf(all, 0);
  const c = { lat: (bb.north + bb.south) / 2, lng: (bb.east + bb.west) / 2 };
  const r = Math.max(...all.map((x) => haversineM(c, x))) + 200;
  const dLat = r / 111_320;
  const dLng = r / (111_320 * Math.max(0.01, Math.cos((c.lat * Math.PI) / 180)));
  const b = { north: c.lat + dLat, south: c.lat - dLat, east: c.lng + dLng, west: c.lng - dLng };
  const top = input.songs ? topSong(input.songs, t0, t1) : undefined;
  return {
    durationMs: POSTCARD.durationMs,
    bounds: { north: b.north, south: b.south, east: b.east, west: b.west },
    route: myRoute.map((p) => [p.lng, p.lat]),
    tracks,
    title: input.title,
    stats: { distM: Math.round(input.trip.distanceM), durS: Math.round(input.trip.durationS), ...(top ? { topTrack: top } : {}) },
    orbitStart: round(bearingDeg(mine[0]!, mine[mine.length - 1]!), 1),
  };
}

const pick = (p: PostcardPerson): PostcardPerson => ({ id: p.id, name: p.name, rideId: p.rideId, avatarId: p.avatarId });

/** One track's pose at scene progress p (0..1). */
export function trackAt(samples: readonly PostcardSample[], p: number): PostcardCar & { i: number } {
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (p <= first[0]) return { id: '', lat: first[1], lng: first[2], bearing: first[3], visible: p === first[0], i: 0 };
  if (p >= last[0]) return { id: '', lat: last[1], lng: last[2], bearing: last[3], visible: true, i: samples.length - 1 };
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]![0] <= p) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const f = b[0] > a[0] ? (p - a[0]) / (b[0] - a[0]) : 0;
  return {
    id: '',
    lat: a[1] + (b[1] - a[1]) * f,
    lng: a[2] + (b[2] - a[2]) * f,
    bearing: normalizeDeg(a[3] + angleDiffDeg(a[3], b[3]) * f),
    visible: true,
    i: lo,
  };
}

/** Every car's pose and the camera bearing at progress p01 (clamped to 0..1). */
export function samplePostcardAt(scene: PostcardScene, p01: number): { cars: PostcardCar[]; cameraBearing: number } {
  const p = Math.min(1, Math.max(0, Number.isFinite(p01) ? p01 : 0));
  const cars = scene.tracks.map((tr) => {
    const { i: _i, ...pose } = trackAt(tr.samples, p);
    return { ...pose, id: tr.id, visible: pose.visible || tr.me };
  });
  return { cars, cameraBearing: normalizeDeg(scene.orbitStart + POSTCARD.orbitDeg * p) };
}

/** The short glowing trail behind a car: its samples in (p − trail, p] plus the car itself, as [lng, lat]. */
export function trailAt(samples: readonly PostcardSample[], p: number, len: number = POSTCARD.trail): [number, number][] {
  const pose = trackAt(samples, p);
  if (!pose.visible) return [];
  const out: [number, number][] = [];
  const from = Math.max(0, p - len);
  const tail = trackAt(samples, from);
  if (tail.visible) out.push([tail.lng, tail.lat]);
  for (const s of samples) if (s[0] > from && s[0] < p) out.push([s[2], s[1]]);
  out.push([pose.lng, pose.lat]);
  const dedup = out.filter((c, i) => i === 0 || c[0] !== out[i - 1]![0] || c[1] !== out[i - 1]![1]);
  return dedup.length >= 2 ? dedup : [];
}
