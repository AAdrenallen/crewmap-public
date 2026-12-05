import { describe, expect, it } from 'vitest';
import {
  GHOST, addOptIn, buildGhostRun, computeGhostState, formatGhostDelta, ghostRouteKey, ghostTimeAtDist, indexSignatures,
  matchRepeatRoute, signatureOf, type GhostRun, type RouteSignature,
} from './ghost';

const A = { lat: 45.5017, lng: -73.5673 };
const B = { lat: 45.5088, lng: -73.554 };
const sig = (o: Partial<RouteSignature>): RouteSignature => ({
  tripId: 't', start: A, end: B, durationS: 600, distanceM: 2000, n: 50, clean: true, endedAt: 1, usedAt: 1, ...o,
});
// 0.001 deg lat is about 111 m
const near = (p: { lat: number; lng: number }, dLat: number) => ({ lat: p.lat + dLat, lng: p.lng });

describe('matchRepeatRoute', () => {
  it('matches within 250 m at both ends, not beyond', () => {
    const h = [sig({})];
    expect(matchRepeatRoute(near(A, 0.002), near(B, -0.002), h)?.tripId).toBe('t');
    expect(matchRepeatRoute(near(A, 0.003), B, h)).toBeNull();
    expect(matchRepeatRoute(A, near(B, 0.003), h)).toBeNull();
  });
  it('needs at least 10 samples', () => {
    expect(matchRepeatRoute(A, B, [sig({ n: 9 })])).toBeNull();
    expect(matchRepeatRoute(A, B, [sig({ n: GHOST.minSamples })])).not.toBeNull();
  });
  it('picks the fastest clean drive; falls back to fastest unclean drive when none are clean', () => {
    const h = [sig({ tripId: 'slow', durationS: 700 }), sig({ tripId: 'fast', durationS: 580 }), sig({ tripId: 'risky', durationS: 500, clean: false })];
    expect(matchRepeatRoute(A, B, h)?.tripId).toBe('fast');
    expect(matchRepeatRoute(A, B, [sig({ tripId: 'only', clean: false })])?.tripId).toBe('only');
    expect(matchRepeatRoute(A, B, [sig({ tripId: 'u1', durationS: 600, clean: false }), sig({ tripId: 'u2', durationS: 550, clean: false })])?.tripId).toBe('u2');
  });
});

describe('index', () => {
  it('keeps the 50 most recently used, one per trip', () => {
    const all = Array.from({ length: 60 }, (_, i) => sig({ tripId: `t${i}`, usedAt: i }));
    const idx = indexSignatures([...all, sig({ tripId: 't59', usedAt: 59 })]);
    expect(idx).toHaveLength(GHOST.maxSignatures);
    expect(idx[0]!.tripId).toBe('t59');
    expect(idx.some((s) => s.tripId === 't9')).toBe(false);
  });
  it('signatureOf marks passenger and eventful trips unclean', () => {
    const pts = Array.from({ length: 12 }, (_, i) => ({ t: i, lat: A.lat, lng: A.lng }));
    const base = { id: 'x', startedAt: 0, endedAt: 9, durationS: 11, distanceM: 100, passenger: false, events: [], points: pts };
    expect(signatureOf(base)?.clean).toBe(true);
    expect(signatureOf({ ...base, passenger: true })?.clean).toBe(false);
    expect(signatureOf({ ...base, events: [{}] })?.clean).toBe(false);
    expect(signatureOf({ ...base, points: [] })).toBeNull();
  });
  it('route key is stable inside a grid cell and opt-ins are capped', () => {
    expect(ghostRouteKey(A, B)).toBe(ghostRouteKey(near(A, 0.0003), B));
    let keys: string[] = [];
    for (let i = 0; i < 60; i++) keys = addOptIn(keys, `k${i}`);
    expect(keys).toHaveLength(GHOST.maxOptIns);
    expect(addOptIn(['a', 'b'], 'a')).toEqual(['b', 'a']);
  });
});

// A straight drive north at 10 m/s for 100 s, then a stop for 20 s.
function run(): GhostRun {
  const pts = Array.from({ length: 121 }, (_, i) => ({ t: 1_000_000 + i * 1000, lat: A.lat + (Math.min(i, 100) * 10) / 111_195, lng: A.lng }));
  const r = buildGhostRun({ id: 'g', startedAt: 0, endedAt: 0, durationS: 120, distanceM: 1000, passenger: false, events: [], points: pts });
  if (!r) throw new Error('no run');
  return r;
}

describe('ghost state', () => {
  it('builds a replay in seconds and metres', () => {
    const r = run();
    expect(r.durationS).toBeCloseTo(120, 5);
    expect(r.distanceM).toBeCloseTo(1000, -1);
    expect(r.points[0]).toMatchObject({ t: 0, d: 0 });
    expect(buildGhostRun({ id: 'x', startedAt: 0, endedAt: 0, durationS: 1, distanceM: 1, passenger: false, events: [], points: [] })).toBeNull();
  });
  it('interpolates the position and bearing at elapsed time', () => {
    const [lat, lng, brg] = computeGhostState(run(), 50.5, 0).pos;
    expect(lat).toBeCloseTo(A.lat + 505 / 111_195, 5);
    expect(lng).toBeCloseTo(A.lng, 6);
    expect(brg).toBeCloseTo(0, 0);
    expect(computeGhostState(run(), 999, 0).pos[0]).toBeCloseTo(A.lat + 1000 / 111_195, 5);
    expect(computeGhostState(run(), -5, 0).pos[0]).toBeCloseTo(A.lat, 6);
  });
  it('delta is positive when ahead of the ghost', () => {
    const r = run();
    expect(ghostTimeAtDist(r, 500)).toBeCloseTo(50, 0);
    expect(computeGhostState(r, 40, 500).deltaS).toBeCloseTo(10, 0);
    expect(computeGhostState(r, 60, 500).deltaS).toBeCloseTo(-10, 0);
    expect(ghostTimeAtDist(r, 99_999)).toBeCloseTo(120, 5);
  });
});

describe('formatGhostDelta', () => {
  it('formats ahead as minus, behind as plus', () => {
    expect(formatGhostDelta(134)).toBe('-2m 14s');
    expect(formatGhostDelta(-65)).toBe('+1m 05s');
    expect(formatGhostDelta(42)).toBe('-42s');
    expect(formatGhostDelta(-7)).toBe('+7s');
    expect(formatGhostDelta(0.2)).toBe('0s');
  });
});
