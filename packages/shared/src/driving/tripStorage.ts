import type { TripPoint } from './types';

const r = (v: number, d: number): number => {
  const k = 10 ** d;
  return Math.round(v * k) / k;
};

/**
 * D160: trip points as stored on the phone. The OS hands over doubles with 15 digits ("13.890000343322754"); a fix is good
 * to metres, so 6 decimals of a degree (0.1 m), cm/s and 0.1° lose nothing. Still plain JSON: old rows, backups and
 * older builds read it unchanged.
 */
export function compactPoints(points: readonly TripPoint[]): TripPoint[] {
  return points.map((p) => ({
    t: Math.round(p.t),
    lat: r(p.lat, 6),
    lng: r(p.lng, 6),
    speed: r(p.speed, 2),
    heading: p.heading === null ? null : r(p.heading, 1),
    limitKph: p.limitKph,
  }));
}
