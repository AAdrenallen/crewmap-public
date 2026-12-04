import { describe, expect, it } from 'vitest';
import { coarsen, destination } from '../geo';
import { buildRideCard, decodeRideCard, encodeRideCard, routeAtPrecision, thin, type RideCardVis } from './rideCard';
import type { Trip } from './types';

const all: RideCardVis = { distance: true, topSpeed: true, score: true, events: true, route: true, cellM: 0 };
const start = { lat: 48.8584, lng: 2.2945 };
const line = Array.from({ length: 101 }, (_, i) => destination(start, 90, i * 50));

function trip(over: Partial<Trip> = {}): Trip {
  return {
    id: 't', startedAt: 0, endedAt: 600_000,
    points: line.map((p, i) => ({ t: i * 1000, lat: p.lat, lng: p.lng, speed: 10, heading: 90, limitKph: null })),
    events: [{ id: 'e', kind: 'hardBrake', severity: 1, t: 1, lat: 0, lng: 0, value: 5, speedKph: 50 }],
    distanceM: 5000, durationS: 600, topSpeedKph: 92.4, avgSpeedKph: 30.2, score: 88.6, passenger: false, ...over,
  };
}

describe('routeAtPrecision', () => {
  it('exact keeps the full route, endpoints included', () => {
    const r = routeAtPrecision(line, 0)!;
    expect(r).toHaveLength(101);
    expect(r[0]).toEqual(line[0]);
  });
  it('approx snaps every point to the 2 km grid and collapses repeats', () => {
    const r = routeAtPrecision(line, 2000)!;
    expect(r.length).toBeGreaterThanOrEqual(2);
    expect(r.length).toBeLessThanOrEqual(5);
    expect(r[0]).toEqual(coarsen(start, 2000));
    for (let i = 1; i < r.length; i++) expect(r[i]).not.toEqual(r[i - 1]);
  });
  it('null when everything falls in one cell', () => expect(routeAtPrecision(line, 20_000)).toBeNull());
});

describe('thin', () => {
  it('caps points and keeps the ends', () => {
    const t = thin(line, 10);
    expect(t).toHaveLength(10);
    expect(t[0]).toBe(line[0]);
    expect(t[9]).toBe(line[100]);
  });
});

describe('buildRideCard', () => {
  it('builds all fields', () => {
    const c = buildRideCard(trip(), all)!;
    expect(c).toMatchObject({ km: 5, min: 10, avgKph: 30, maxKph: 92, score: 89, brakes: 1 });
    expect(c.line).toBeTruthy();
  });
  it('skips short trips and passenger rides', () => {
    expect(buildRideCard(trip({ distanceM: 1500 }), all)).toBeNull();
    expect(buildRideCard(trip({ passenger: true }), all)).toBeNull();
  });
  it('respects visibility', () => {
    const c = buildRideCard(trip(), { distance: true, topSpeed: false, score: false, events: false, route: false, cellM: 0 })!;
    expect(c.maxKph).toBeUndefined();
    expect(c.score).toBeUndefined();
    expect(c.brakes).toBeUndefined();
    expect(c.line).toBeUndefined();
  });
  it('a coarse recipient only gets grid-cell centres, never a real point', () => {
    const c = decodeRideCard(encodeRideCard(buildRideCard(trip(), { ...all, cellM: 2000 })!))!;
    expect(c.points.length).toBeGreaterThanOrEqual(2);
    for (const p of c.points) {
      const g = coarsen(p, 2000);
      expect(Math.abs(g.lat - p.lat)).toBeLessThan(1e-4);
      expect(Math.abs(g.lng - p.lng)).toBeLessThan(1e-4);
    }
    expect(c.points[0]).not.toEqual(start);
  });
});

describe('decodeRideCard', () => {
  it('round-trips and rejects junk', () => {
    const c = decodeRideCard(encodeRideCard(buildRideCard(trip(), all)!))!;
    expect(c.km).toBe(5);
    expect(c.points.length).toBeGreaterThan(2);
    expect(decodeRideCard('hello')).toBeNull();
    expect(decodeRideCard('crewmap-ride:{bad')).toBeNull();
    expect(decodeRideCard('crewmap-ride:{"t":"x"}')).toBeNull();
  });
});
