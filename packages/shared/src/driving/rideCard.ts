import { coarsen, decodePolyline, encodePolyline, type LatLng } from '../geo';
import type { Trip } from './types';

/** Tunables for the ride summary card (D88). */
export const RIDE_CARD = {
  /** Shortest drive (m) that gets a card. */
  minDistanceM: 2000,
  /** Max points of the thumbnail polyline. */
  maxPoints: 36,
  /** Text prefix that marks a chat message as a card. */
  prefix: 'crewmap-ride:',
} as const;

/** Which fields a recipient may see (derived from the stats visibility groups). */
export interface RideCardVis {
  distance: boolean;
  topSpeed: boolean;
  score: boolean;
  events: boolean;
  /** The route thumbnail (needs trips visibility and a location level other than hidden). */
  route: boolean;
  /**
   * Grid (m) the route is snapped to: the recipient's location precision (0 = exact, full route). The card never
   * shows the route finer than that recipient sees my live position.
   */
  cellM: number;
}

export interface RideCard {
  /** Trip end, epoch ms. */
  t: number;
  /** km */
  km?: number;
  min?: number;
  avgKph?: number;
  maxKph?: number;
  score?: number;
  brakes?: number;
  /** Polyline (precision 5) of the route, snapped to the recipient's precision and thinned. */
  line?: string;
}

/**
 * The route at a location precision: exact (cellM 0) keeps it; coarser snaps every point to that grid cell's centre
 * (the same grid as live presence) and collapses repeated cells, so endpoints and detail are at that precision.
 * Null when fewer than 2 distinct points remain.
 */
export function routeAtPrecision(pts: readonly LatLng[], cellM: number): LatLng[] | null {
  if (pts.length < 2) return null;
  if (cellM <= 0) return pts.map((p) => ({ lat: p.lat, lng: p.lng }));
  const out: LatLng[] = [];
  for (const p of pts) {
    const c = coarsen(p, cellM);
    const last = out[out.length - 1];
    if (!last || last.lat !== c.lat || last.lng !== c.lng) out.push(c);
  }
  return out.length >= 2 ? out : null;
}

/** Evenly thins a polyline to at most `max` points, keeping both ends. */
export function thin(pts: LatLng[], max: number = RIDE_CARD.maxPoints): LatLng[] {
  if (pts.length <= max) return pts;
  const out: LatLng[] = [];
  for (let i = 0; i < max; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (max - 1))]!);
  return out;
}

/** Null for short trips, passenger rides and trips without enough data. */
export function buildRideCard(trip: Trip, vis: RideCardVis, minDistanceM: number = RIDE_CARD.minDistanceM): RideCard | null {
  if (trip.passenger || trip.distanceM < minDistanceM) return null;
  const c: RideCard = { t: trip.endedAt };
  if (vis.distance) {
    c.km = Math.round(trip.distanceM / 100) / 10;
    c.min = Math.max(1, Math.round(trip.durationS / 60));
    c.avgKph = Math.round(trip.avgSpeedKph);
  }
  if (vis.topSpeed) c.maxKph = Math.round(trip.topSpeedKph);
  if (vis.score && trip.score !== null) c.score = Math.round(trip.score);
  if (vis.events) c.brakes = trip.events.filter((e) => e.kind === 'hardBrake').length;
  if (vis.route) {
    const r = routeAtPrecision(trip.points, vis.cellM);
    if (r) c.line = encodePolyline(thin(r), 5);
  }
  return c;
}

export const encodeRideCard = (c: RideCard): string => RIDE_CARD.prefix + JSON.stringify(c);

/** Strict parse: unknown or malformed input gives null. */
export function decodeRideCard(text: string): (RideCard & { points: LatLng[] }) | null {
  if (!text.startsWith(RIDE_CARD.prefix)) return null;
  try {
    const o = JSON.parse(text.slice(RIDE_CARD.prefix.length)) as Record<string, unknown>;
    if (typeof o.t !== 'number') return null;
    const num = (k: string): number | undefined => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : undefined);
    const c: RideCard = { t: o.t };
    for (const k of ['km', 'min', 'avgKph', 'maxKph', 'score', 'brakes'] as const) {
      const v = num(k);
      if (v !== undefined) c[k] = v;
    }
    let points: LatLng[] = [];
    if (typeof o.line === 'string' && o.line.length < 800) {
      points = decodePolyline(o.line, 5);
      c.line = o.line;
    }
    return { ...c, points };
  } catch {
    return null;
  }
}

/** Intersection of recipients' visibilities (one crew-thread card is seen by all of them). */
export const minVis = (list: readonly RideCardVis[]): RideCardVis => ({
  distance: list.every((v) => v.distance),
  topSpeed: list.every((v) => v.topSpeed),
  score: list.every((v) => v.score),
  events: list.every((v) => v.events),
  route: list.every((v) => v.route),
  cellM: Math.max(0, ...list.map((v) => v.cellM)),
});
