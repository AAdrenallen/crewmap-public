import { cumulativeDistances, decodePolyline, encodePolyline, projectOnPolyline, type LatLng } from '../geo';
import { thinRoute } from '../companions/relation';

/**
 * Route / location chat cards and "Follow a drive" (D93). Pure logic: the compact route encoding carried in a chat
 * attachment or an eta-share update, the plain-text fallback older builds show, and the follower's status line.
 */

/** Tunables (one config for this domain). */
export const FOLLOW = {
  /** Most points kept in a shared route line before encoding. */
  maxPoints: 120,
  /** Polyline precision on the wire (5 = ~1 m, half the size of 6). */
  precision: 5,
  /** Hard cap on the encoded line, so a relay event stays small. */
  maxPolyChars: 2400,
  /** Below this speed (m/s) the driver counts as stopped. */
  stoppedSpeedMs: 1.5,
  /** "Stopped N min" shows after this long without moving. */
  stoppedAfterMs: 120_000,
  /** "Rerouted" shows this long after a new line arrived. */
  reroutedForMs: 90_000,
  /** Farther than this from the line = off route. */
  offRouteM: 150,
  /** Position older than this is stale: no stop / off-route verdict from it. */
  staleMs: 5 * 60_000,
} as const;

/** Thin and encode a route line; shortens further until it fits the size cap. */
export function encodeRouteLine(line: readonly LatLng[]): string {
  let max: number = FOLLOW.maxPoints;
  for (;;) {
    const s = encodePolyline(thinRoute([...line], max), FOLLOW.precision);
    if (s.length <= FOLLOW.maxPolyChars || max <= 8) return s.slice(0, FOLLOW.maxPolyChars);
    max = Math.floor(max / 2);
  }
}

/** Decode a wire route line; empty on anything malformed. */
export function decodeRouteLine(poly: unknown): LatLng[] {
  if (typeof poly !== 'string' || poly.length === 0 || poly.length > FOLLOW.maxPolyChars) return [];
  try {
    const pts = decodePolyline(poly, FOLLOW.precision);
    return pts.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180) ? pts : [];
  } catch {
    return [];
  }
}

/** Progress along the planned line, 0..1, from the sender's remaining distance (no projection: works on coarse presence). */
export function followProgress(lineLengthM: number, remainingM: number): number {
  if (!(lineLengthM > 0)) return 0;
  return Math.min(1, Math.max(0, 1 - remainingM / lineLengthM));
}

export const lineLengthM = (line: readonly LatLng[]): number => (line.length < 2 ? 0 : (cumulativeDistances([...line]).at(-1) ?? 0));

export type FollowStatus =
  | { kind: 'arrived' }
  | { kind: 'ended' }
  | { kind: 'stopped'; min: number }
  | { kind: 'rerouted' }
  | { kind: 'offRoute' }
  | { kind: 'onRoute' };

export interface FollowInput {
  now: number;
  end?: 'arrived' | 'cancelled' | undefined;
  line: readonly LatLng[];
  /** When the current line arrived (null = never rerouted). */
  reroutedAt: number | null;
  /** Sender's last position (as their sharing policy allows; null = none). */
  pos: { lat: number; lng: number; t: number; spd?: number | null } | null;
  /** Since when the sender has been slow (tracked by the caller from successive positions; null = moving). */
  stillSince: number | null;
}

/** Status line for a followed drive. Order: ended > stopped > rerouted > off route > on route. */
export function followStatus(i: FollowInput): FollowStatus {
  if (i.end === 'arrived') return { kind: 'arrived' };
  if (i.end === 'cancelled') return { kind: 'ended' };
  const fresh = i.pos !== null && i.now - i.pos.t <= FOLLOW.staleMs;
  if (fresh && i.stillSince !== null && i.now - i.stillSince >= FOLLOW.stoppedAfterMs)
    return { kind: 'stopped', min: Math.floor((i.now - i.stillSince) / 60_000) };
  if (i.reroutedAt !== null && i.now - i.reroutedAt < FOLLOW.reroutedForMs) return { kind: 'rerouted' };
  if (fresh && i.pos && i.line.length >= 2) {
    if (projectOnPolyline(i.pos, [...i.line]).distanceM > FOLLOW.offRouteM) return { kind: 'offRoute' };
  }
  return { kind: 'onRoute' };
}

/** Successive positions → since when the sender has been still (null = moving). */
export function nextStillSince(prev: number | null, spd: number | null | undefined, t: number): number | null {
  if (spd === null || spd === undefined) return prev;
  return spd < FOLLOW.stoppedSpeedMs ? (prev ?? t) : null;
}

/**
 * Where a crew route / location card goes (D93): the crew thread only when every member may see my location there;
 * otherwise one card sealed 1:1 to each member who may, and nothing to the ones I hide location from.
 */
export function planCardTargets(members: readonly string[], maySeeLocation: (id: string) => boolean): { crew: boolean; direct: string[] } {
  const ok = members.filter(maySeeLocation);
  return ok.length === members.length && members.length > 0 ? { crew: true, direct: [] } : { crew: false, direct: ok };
}

/** Reroute push debounce: send the new line now unless one went out less than `REROUTE_PUSH_MS` ago. */
export const REROUTE_PUSH_MS = 10_000;
export const reroutePushDue = (lastPushAt: number | null, now: number): boolean => lastPushAt === null || now - lastPushAt >= REROUTE_PUSH_MS;
