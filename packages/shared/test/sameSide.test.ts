import { describe, expect, it } from 'vitest';
import { cumulativeDistances, destination } from '../src/geo';
import { pickBestRouteStop, type StopPoiLike } from '../src/navigation/sameSide';

// Straight route heading due east, 30 km.
const start = { lat: 45.5, lng: -73.6 };
const line = [start, destination(start, 90, 15_000), destination(start, 90, 30_000)];
const route = { geometry: line, cum: cumulativeDistances(line) };
/** POI `east` m along the route, `right` m to the right (south when heading east). */
const poi = (id: string, east: number, right: number, c10: number | null, kind = 'fuel'): StopPoiLike => {
  const p = destination(destination(start, 90, east), 180, right);
  return { id, kind, name: id, ...p, prices: c10 ? { regular: { c10 } } : undefined };
};

describe('pickBestRouteStop', () => {
  it('right side beats a cheaper left side (cross-traffic penalty)', () => {
    const r = poi('right', 2000, 50, 1500);
    const l = poi('left', 2000, -50, 1400);
    const best = pickBestRouteStop(route, 0, [l, r], 'regular');
    expect(best?.poi.id).toBe('right');
    expect(best?.side).toBe('right');
  });
  it('a left stop is still returned when it is the only one', () => {
    const best = pickBestRouteStop(route, 0, [poi('l', 1000, -80, 1500)], 'regular');
    expect(best?.side).toBe('left');
    expect(best!.offsetM).toBeLessThan(-70);
  });
  it('excludes stops beyond 15 km, behind the car, and over the detour cap', () => {
    expect(pickBestRouteStop(route, 0, [poi('far', 16_000, 20, 1400)], 'regular')).toBeNull();
    expect(pickBestRouteStop(route, 5000, [poi('behind', 1000, 20, 1400)], 'regular')).toBeNull();
    expect(pickBestRouteStop(route, 0, [poi('wide', 2000, 400, 1400)], 'regular')).toBeNull();
    expect(pickBestRouteStop(route, 0, [poi('wide', 2000, 400, 1400)], 'regular', { maxDetourM: 500 })?.poi.id).toBe('wide');
  });
  it('ranks by price and reports distance ahead', () => {
    const best = pickBestRouteStop(route, 1000, [poi('a', 4000, 30, 1600), poi('b', 9000, 30, 1490), poi('c', 3000, 30, null)], 'regular');
    expect(best?.poi.id).toBe('b');
    expect(best?.c10).toBe(1490);
    expect(best!.aheadM).toBeGreaterThan(7990);
    expect(best!.aheadM).toBeLessThan(8010);
  });
  it('picks chargers by power when kind is charging', () => {
    const slow = { ...poi('slow', 3000, 30, null, 'charging'), maxKw: 22 };
    const fast = { ...poi('fast', 6000, 30, null, 'charging'), maxKw: 150 };
    expect(pickBestRouteStop(route, 0, [slow, fast, poi('gas', 1000, 10, 1300)], 'regular', { kind: 'charging' })?.poi.id).toBe('fast');
  });
  it('empty or non-matching input gives null', () => {
    expect(pickBestRouteStop(route, 0, [], 'regular')).toBeNull();
    expect(pickBestRouteStop(route, 0, [poi('ev', 1000, 10, null, 'charging')], 'regular')).toBeNull();
  });
});
