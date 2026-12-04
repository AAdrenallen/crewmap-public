import { describe, expect, it } from 'vitest';
import { OfflineNav, parseStoredRoute, serializeStoredRoute } from '../src/navigation/offlineNav';
import type { NavRoute } from '../src/navigation/route';
import type { Fix } from '../src/navigation/progress';

const M = 1 / 111_195;
const geometry = [0, 1000, 2000, 3000].map((m) => ({ lat: 0, lng: m * M }));
const cum = [0, 1000, 2000, 3000];
function step(i: number, s: number, e: number, voiceAt: number) {
  return {
    index: i,
    maneuver: { type: 'turn', modifier: 'left', location: geometry[Math.min(i + 1, 3)]!, bearingAfter: 90, instruction: `turn ${i}` },
    name: '', distanceM: e - s, durationS: (e - s) / 10, startAlongM: s, endAlongM: e, banners: [],
    voice: [{ distanceAlongGeometry: voiceAt, announcement: `say ${i}` }], isRamp: false, structures: [],
  };
}
const route = {
  id: 'r', geometry, cum, distanceM: 3000, durationS: 300, steps: [step(0, 0, 1000, 300), step(1, 1000, 2000, 300), step(2, 2000, 3000, 300)],
  maxspeedKph: [null, null, null], congestion: [], incidents: [], summary: '',
} as unknown as NavRoute;
const fx = (t: number, m: number, lat = 0): Fix => ({ t, lat, lng: m * M, speed: 10, heading: 90, accuracy: 5 });

describe('stored route', () => {
  it('round-trips and rejects stale or corrupt', () => {
    const j = serializeStoredRoute(route, geometry[3]!, 1000, 5);
    expect(parseStoredRoute(j, 2000)?.route.steps).toHaveLength(3);
    expect(parseStoredRoute(j, 1000 + 13 * 3_600_000)).toBeNull();
    expect(parseStoredRoute('{', 2000)).toBeNull();
    expect(parseStoredRoute(null, 2000)).toBeNull();
  });
});

describe('OfflineNav', () => {
  it('speaks and tracks progress with no network', () => {
    const n = new OfflineNav(route);
    n.update({ fix: fx(0, 0), now: 0, online: false });
    const s = n.update({ fix: fx(95_000, 950), now: 95_000, online: false })!;
    expect(s.speak).toEqual(['say 0']);
    expect(s.quality).toBe('gps');
  });

  it('offline off-route: no reroute, one notice; online: reroute', () => {
    const n = new OfflineNav(route);
    n.update({ fix: fx(0, 100), now: 0, online: false });
    let notices = 0;
    let rr = false;
    for (let i = 1; i <= 8; i++) {
      const s = n.update({ fix: fx(i * 1000, 100, 0.01), now: i * 1000, online: false })!;
      if (s.notice) notices++;
      rr ||= s.shouldReroute;
    }
    expect(notices).toBe(1);
    expect(rr).toBe(false);
    const s = n.update({ fix: fx(9000, 100, 0.01), now: 9000, online: true })!;
    expect(s.offRoute).toBe(true);
    expect(s.shouldReroute).toBe(true);
  });

  it('dead-reckons after GPS loss, announces, and stops at the cap', () => {
    const n = new OfflineNav(route);
    n.update({ fix: fx(0, 0), now: 0, online: true });
    expect(n.update({ fix: null, now: 2000, online: true })!.quality).toBe('gps');
    const s = n.update({ fix: null, now: 50_000, online: true })!; // 500 m
    expect(s.quality).toBe('dead-reckoned');
    expect(s.alongM).toBeGreaterThan(450);
    expect(s.alongM).toBeLessThan(550);
    expect(n.update({ fix: null, now: 91_000, online: true })!.quality).toBe('dead-reckoned');
    const t = n.update({ fix: null, now: 125_000, online: true })!; // past the 120 s open-road cap (D94)
    expect(t.quality).toBe('lost');
    expect(t.alongM).toBeCloseTo(1200, 0);
    expect(t.estimate?.frozen).toBe(true);
    expect(t.speak).toEqual([]);
  });

  it('DR within cap triggers the voice prompt; fix resumes gps', () => {
    const n = new OfflineNav(route);
    n.update({ fix: fx(0, 100), now: 0, online: true });
    const s = n.update({ fix: null, now: 59_000, online: true })!; // ~690 m, remaining in step 310 -> not yet
    expect(s.speak).toEqual([]);
    const u = n.update({ fix: null, now: 60_000, online: true })!; // 700 m
    expect(u.alongM).toBeGreaterThan(699);
    expect(u.speak).toEqual(['say 0']);
    expect(u.quality).toBe('dead-reckoned');
    const g = n.update({ fix: fx(62_000, 950), now: 62_000, online: true })!;
    expect(g.quality).toBe('gps');
    expect(g.speak).toEqual([]);
  });
});
