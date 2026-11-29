import { describe, expect, it } from 'vitest';
import { bearingDeg, cumulativeDistances, destination, pointAlong } from '@crewmap/shared/geo';
import { NAV_THRESHOLDS, parseMapboxRoute, RouteProgress, type NavRoute, type ProgressState } from '@crewmap/shared/navigation';
import { highwayRampRoute, twoTurnsRoute } from '../src/mapboxFixture';
import { PLACES, T0 } from '../src/fixtures';

function drive(route: ReturnType<typeof parseMapboxRoute>, kph: number, opts: { offsetAt?: [number, number, number] } = {}) {
  const prog = new RouteProgress(route);
  const v = kph / 3.6;
  const states: ProgressState[] = [];
  const total = route.cum[route.cum.length - 1]!;
  let t = T0;
  for (let s = 0; s <= total + 10; s += v) {
    let p = pointAlong(route.geometry, route.cum, s);
    if (opts.offsetAt && s >= opts.offsetAt[0] && s <= opts.offsetAt[1]) p = destination(p, 0, opts.offsetAt[2]);
    const st = prog.update({ t, lat: p.lat, lng: p.lng, speed: v, heading: null, accuracy: 5 });
    if (st.shouldReroute) prog.markRerouted(t);
    states.push(st);
    t += 1000;
  }
  return { states, prog };
}

describe('F11 dual-turn guidance (replay, two turns 150 m apart)', () => {
  const route = parseMapboxRoute(twoTurnsRoute(PLACES.valClair).routes[0]!, 'r1');

  it('shows next + following maneuver and emphasises the close one', () => {
    const { states } = drive(route, 50);
    const early = states[5]!;
    expect(early.next?.step.name).toBe('Rue Érable');
    expect(early.next?.step.maneuver.modifier).toBe('right');
    expect(early.following?.step.name).toBe('Avenue Cedar');
    expect(early.following?.gapM).toBeCloseTo(150, -1);
    expect(early.following?.emphasized).toBe(true);
    expect(early.following!.distanceM - early.next!.distanceM).toBeCloseTo(150, -1);
    // Lanes come with the banner.
    expect(early.next?.lanes?.find((l) => l.active)?.directions).toEqual(['right']);
    // After the first turn, the next maneuver is the left onto Cedar.
    const after = states.find((s) => s.stepIndex === 1)!;
    expect(after.next?.step.name).toBe('Avenue Cedar');
  });

  it('voice says "then…" for the close following turn, each announcement once', () => {
    const { states } = drive(route, 50);
    const spoken = states.flatMap((s) => s.speak);
    const closest = spoken.filter((s) => s.startsWith('Turn right onto Rue Érable'));
    expect(closest).toHaveLength(1);
    expect(closest[0]).toMatch(/then Avenue Cedar/);
    expect(spoken.filter((s) => s.startsWith('In 400 metres, Turn right'))).toHaveLength(1);
    expect(new Set(spoken).size).toBe(spoken.length);
  });

  it('arrives and reports speed limit + ETA', () => {
    const { states } = drive(route, 50);
    expect(states[3]!.limitKph).toBe(50);
    expect(states.find((s) => s.stepIndex === 1)!.limitKph).toBe(40);
    expect(states[0]!.remainingS).toBeGreaterThan(100);
    expect(states[states.length - 1]!.arrived).toBe(true);
  });
});

describe('F4a reroute', () => {
  const route = parseMapboxRoute(twoTurnsRoute(PLACES.valClair).routes[0]!, 'r1');
  it('flags off-route within 3 fixes (~2 s), immediate request, retry backoff, single episode', () => {
    const prog = new RouteProgress(route);
    const v = 50 / 3.6;
    let t = T0;
    const at = (s: number, off: number) => {
      const p = destination(pointAlong(route.geometry, route.cum, s), 0, off);
      const st = prog.update({ t, lat: p.lat, lng: p.lng, speed: v, heading: null, accuracy: 5 });
      t += 1000;
      return st;
    };
    for (let s = 0; s < 200; s += v) expect(at(s, 0).offRoute).toBe(false);
    const a = at(210, 100);
    const b = at(220, 100);
    const c = at(230, 100);
    expect([a.offRoute, b.offRoute, c.offRoute]).toEqual([false, false, true]);
    expect(c.shouldReroute).toBe(true);
    prog.markRerouted(t - 1000);
    prog.markRerouteFailed(t - 1000); // 2 s retry after the first failure
    expect(at(240, 100).shouldReroute).toBe(false);
    expect(at(250, 100).shouldReroute).toBe(true);
    prog.markRerouteFailed(t - 1000); // second failure → 4 s
    const next = [at(260, 100), at(270, 100), at(280, 100), at(290, 100)].map((s) => s.shouldReroute);
    expect(next).toEqual([false, false, false, true]);
  });

  it('ignores a parallel road with the same heading, and a single noisy fix', () => {
    const prog = new RouteProgress(route);
    const v = 50 / 3.6;
    let t = T0;
    const p0 = route.geometry[0]!;
    const p1 = route.geometry[1]!;
    const heading = bearingDeg(p0, p1);
    for (let s = 0; s < 150; s += v) {
      const p = destination(pointAlong(route.geometry, route.cum, s), heading + 90, 45);
      expect(prog.update({ t, lat: p.lat, lng: p.lng, speed: v, heading, accuracy: 5 }).offRoute).toBe(false);
      t += 1000;
    }
    const prog2 = new RouteProgress(route);
    const states = [0, 15, 30, 45, 60].map((s, i) => {
      const p = destination(pointAlong(route.geometry, route.cum, s), 0, i === 2 ? 150 : 0);
      return prog2.update({ t: T0 + i * 1000, lat: p.lat, lng: p.lng, speed: v, heading: null, accuracy: 5 });
    });
    expect(states.some((s) => s.offRoute)).toBe(false);
  });

  it('flags off-route with backoff, and never on route', () => {
    const { states } = drive(route, 50);
    expect(states.some((s) => s.offRoute)).toBe(false);
    const off = drive(route, 50, { offsetAt: [300, 700, 120] }).states;
    const firstOff = off.findIndex((s) => s.offRoute);
    expect(firstOff).toBeGreaterThan(0);
    const reqs = off.map((s, i) => (s.shouldReroute ? i : -1)).filter((i) => i >= 0);
    expect(reqs[0]).toBe(firstOff);
    for (let i = 1; i < reqs.length; i++) expect(reqs[i]! - reqs[i - 1]!).toBeGreaterThanOrEqual(10);
    expect(reqs.length).toBeGreaterThanOrEqual(2);
    // Back on route → clears.
    expect(off[off.length - 1]!.offRoute).toBe(false);
  });
});

describe('arrival', () => {
  const route = parseMapboxRoute(twoTurnsRoute(PLACES.valClair).routes[0]!, 'r1');
  const dest = route.geometry[route.geometry.length - 1]!;
  const fixAt = (t: number, p: { lat: number; lng: number }, kph: number) => ({ t, lat: p.lat, lng: p.lng, speed: kph / 3.6, heading: null, accuracy: 5 });

  it('signals arrival exactly once, and finishes when stopped at the destination', () => {
    const { states } = drive(route, 50);
    expect(states.filter((s) => s.arrivedNow)).toHaveLength(1);
    const prog = new RouteProgress(route);
    const total = route.cum[route.cum.length - 1]!;
    let t = T0;
    const out: ProgressState[] = [];
    for (let s = total - 200; s < total - 25; s += 10) out.push(prog.update(fixAt((t += 1000), pointAlong(route.geometry, route.cum, s), 36)));
    expect(out.some((s) => s.finished)).toBe(false);
    // Rolling past the destination at 30 km/h: arrived, not finished.
    const rolling = prog.update(fixAt((t += 1000), dest, 30));
    expect(rolling.finished).toBe(false);
    const stopped = prog.update(fixAt((t += 1000), destination(dest, 90, 10), 2));
    expect(stopped.finished).toBe(true);
    expect([...out, rolling, stopped].filter((s) => s.arrivedNow)).toHaveLength(1);
    expect(new RouteProgress(route).update(fixAt(t, dest, 0)).arrivedNow).toBe(true);
  });

  it('finishes after 2 min continuously within 50 m below driving speed, resetting on a fast fix', () => {
    const prog = new RouteProgress(route);
    const near = destination(dest, 0, 40);
    let t = T0;
    let last = prog.update(fixAt(t, near, 10));
    for (let i = 0; i < 100; i++) last = prog.update(fixAt((t += 1000), near, 10));
    expect(last.finished).toBe(false);
    prog.update(fixAt((t += 1000), near, 30)); // driving speed breaks the dwell
    for (let i = 0; i < 119; i++) last = prog.update(fixAt((t += 1000), near, 10));
    expect(last.finished).toBe(false);
    prog.update(fixAt((t += 1000), near, 10));
    expect(prog.update(fixAt(t + 1000, near, 10)).finished).toBe(true);
    // Arrived, then drove on and parked out of range: navigation must still end.
    const away = new RouteProgress(route);
    let u = T0;
    expect(away.update(fixAt(u, dest, 30)).arrivedNow).toBe(true);
    expect(away.update(fixAt((u += 5000), destination(dest, 0, 100), 30)).finished).toBe(false);
    expect(away.update(fixAt(u + 5000, destination(dest, 0, NAV_THRESHOLDS.arriveLeaveM + 20), 30)).finished).toBe(true);
    // Circling slowly just out of the dwell radius ends after arriveMaxS.
    const circle = new RouteProgress(route);
    circle.update(fixAt(T0, dest, 30));
    expect(circle.update(fixAt(T0 + NAV_THRESHOLDS.arriveMaxS * 1000 - 1000, destination(dest, 0, 80), 20)).finished).toBe(false);
    expect(circle.update(fixAt(T0 + NAV_THRESHOLDS.arriveMaxS * 1000, destination(dest, 0, 80), 20)).finished).toBe(true);
    expect(NAV_THRESHOLDS.arriveDwellS).toBe(120);
  });

  it('a U-shaped route passing close to its destination early neither arrives nor ends mid-trip', () => {
    const a = PLACES.valClair;
    const geometry = [a, destination(a, 90, 1000), destination(destination(a, 90, 1000), 0, 25), destination(a, 0, 25)];
    const cum = cumulativeDistances(geometry);
    const total = cum[cum.length - 1]!;
    const step = { index: 0, maneuver: { type: 'depart', location: a, bearingAfter: 90, instruction: '' }, name: '', distanceM: total, durationS: total / 14, startAlongM: 0, endAlongM: total, banners: [], voice: [], isRamp: false, structures: [] };
    const u = { id: 'u', geometry, cum, distanceM: total, durationS: total / 14, steps: [step], maxspeedKph: [], congestion: [], incidents: [], summary: '' } as NavRoute;
    const prog = new RouteProgress(u);
    const states: ProgressState[] = [];
    let t = T0;
    states.push(prog.update(fixAt(t, a, 0))); // stopped at the start, 25 m from the destination
    for (let s = 10; s < total; s += 14) states.push(prog.update(fixAt((t += 1000), pointAlong(geometry, cum, s), 50)));
    const early = states.slice(0, -10);
    expect(early.some((s) => s.arrivedNow || s.finished)).toBe(false);
    expect(states.filter((s) => s.arrivedNow)).toHaveLength(1);
    expect(NAV_THRESHOLDS.arriveNearM).toBe(50);
  });
});

describe('F10 upcoming ramp highlight', () => {
  it('exposes the off-ramp geometry within 2 km, then clears after it', () => {
    const route = parseMapboxRoute(highwayRampRoute(PLACES.a15OnRamp).routes[0]!, 'r2');
    expect(route.steps[1]!.isRamp).toBe(true);
    expect(route.steps[0]!.isRamp).toBe(false);
    const { states } = drive(route, 100);
    expect(states[0]!.upcomingRamp).toBeNull(); // 3 km away
    const near = states.find((s) => s.upcomingRamp !== null)!;
    expect(near.upcomingRamp!.distanceM).toBeLessThanOrEqual(2000);
    expect(near.upcomingRamp!.line.length).toBeGreaterThan(2);
    const onA640 = states.find((s) => s.stepIndex === 2)!;
    expect(onA640.upcomingRamp).toBeNull();
  });
});
