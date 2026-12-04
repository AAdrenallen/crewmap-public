import { describe, expect, it } from 'vitest';
import { cumulativeDistances, destination, pointAlong, projectOnPolyline, type LatLng } from '../src/geo';
import { GPS_LOSS, GpsLossEstimator, tunnelSpans } from '../src/navigation/gpsLoss';
import { OfflineNav } from '../src/navigation/offlineNav';
import { RouteProgress, type Fix } from '../src/navigation/progress';
import { MotionSmoother, SELF_MOTION } from '../src/motion';
import { haversineM } from '../src/geo';
import type { NavRoute } from '../src/navigation/route';

// Public landmark origin (Montréal, Ville-Marie tunnel area); every route is synthetic.
const O: LatLng = { lat: 45.5017, lng: -73.5673 };

function makeRoute(geometry: LatLng[], opts: { tunnels?: [number, number][]; maxKph?: number; liveKph?: number } = {}): NavRoute {
  const cum = cumulativeDistances(geometry);
  const total = cum[cum.length - 1]!;
  const segs = geometry.length - 1;
  const step = (i: number, s: number, e: number) => ({
    index: i,
    maneuver: { type: i === 0 ? 'depart' : 'arrive', location: pointAlong(geometry, cum, s), bearingAfter: 90, instruction: `s${i}` },
    name: '', distanceM: e - s, durationS: (e - s) / 20, startAlongM: s, endAlongM: e, banners: [], voice: [], isRamp: false, structures: [],
  });
  const r = {
    id: 'r', geometry, cum, distanceM: total, durationS: total / 20,
    steps: [step(0, 0, total), step(1, total, total)],
    maxspeedKph: Array.from({ length: segs }, () => opts.maxKph ?? null),
    congestion: [], incidents: [], summary: '',
  } as unknown as NavRoute;
  if (opts.tunnels) r.tunnelsAlongM = opts.tunnels;
  if (opts.liveKph !== undefined) r.segSpeedKph = Array.from({ length: segs }, () => opts.liveKph!);
  return r;
}

/** Straight eastbound road, one vertex every 100 m. */
function straight(lengthM: number): LatLng[] {
  const g: LatLng[] = [];
  for (let m = 0; m <= lengthM; m += 100) g.push(destination(O, 90, m));
  return g;
}

/** A road that bends: 1 km east, a 90° right-hand arc (r = 400 m), then south. */
function curved(): LatLng[] {
  const g = straight(1000);
  const c = destination(g[g.length - 1]!, 180, 400);
  for (let deg = 5; deg <= 90; deg += 5) g.push(destination(c, -deg, 400));
  const end = g[g.length - 1]!;
  for (let m = 100; m <= 2000; m += 100) g.push(destination(end, 180, m));
  return g;
}

function fixAt(r: NavRoute, t: number, along: number, speed: number, accuracy = 5): Fix {
  const p = pointAlong(r.geometry, r.cum, along);
  const q = pointAlong(r.geometry, r.cum, along + 5);
  const heading = (Math.atan2((q.lng - p.lng) * Math.cos((p.lat * Math.PI) / 180), q.lat - p.lat) * 180) / Math.PI;
  return { t, lat: p.lat, lng: p.lng, speed, heading: (heading + 360) % 360, accuracy };
}

/** Drive on GPS at a constant speed from `fromM` to `toM`, 1 Hz; returns the time of the last fix. */
function drive(e: GpsLossEstimator, r: NavRoute, t0: number, fromM: number, toM: number, v: number, imu?: number): number {
  let t = t0;
  for (let a = fromM; a <= toM; a += v) {
    if (imu !== undefined) for (let k = 0; k < 20; k++) e.onImu(t - 1000 + k * 50, imu);
    e.onFix(fixAt(r, t, a, v), t);
    t += 1000;
  }
  return t - 1000;
}

describe('GpsLossEstimator', () => {
  it('straight tunnel: follows the route at the last speed and recovers without a jump', () => {
    const r = makeRoute(straight(5000), { tunnels: [[1000, 2600]] });
    const e = new GpsLossEstimator(r);
    const tLast = drive(e, r, 0, 0, 900, 20);
    expect(e.sample(tLast + 1000)).toBeNull(); // 1 s: not lost yet
    const p = e.sample(tLast + 2000)!; // armed by the tunnel ahead: 2 s
    expect(p.source).toBe('estimated');
    expect(p.fix.estimated).toBe(true);
    expect(p.alongM).toBeCloseTo(940, 0);
    let last = p;
    for (let s = 3; s <= 80; s++) last = e.sample(tLast + s * 1000)!;
    expect(last.alongM).toBeCloseTo(900 + 80 * 20, 0);
    expect(last.frozen).toBe(false);
    expect(last.confidence).toBeGreaterThan(0.5);
    // Exit portal: GPS back where the car really is.
    const back = e.onFix(fixAt(r, tLast + 81_000, 2520, 20, 8), tLast + 81_000)!;
    expect(back.recovered).toBe(true);
    expect(back.source).toBe('gps');
    expect(back.alongM).toBeCloseTo(2520, 0);
    expect(e.estimating).toBe(false);
  });

  it('curved tunnel: estimated points stay on the route geometry and turn with it', () => {
    const g = curved();
    const r = makeRoute(g, { tunnels: [[800, 2200]] });
    const e = new GpsLossEstimator(r);
    const tLast = drive(e, r, 0, 0, 700, 15);
    const headings: number[] = [];
    for (let s = 2; s <= 90; s++) {
      const p = e.sample(tLast + s * 1000)!;
      expect(projectOnPolyline(p.fix, g, r.cum).distanceM).toBeLessThan(0.5);
      headings.push(p.fix.heading!);
    }
    expect(headings[0]).toBeCloseTo(90, 0);
    expect(headings[headings.length - 1]).toBeCloseTo(180, 0);
  });

  it('stop-and-go inside a tunnel: a quiet IMU stops the estimate, vibration restarts it', () => {
    const r = makeRoute(straight(6000), { tunnels: [[500, 5000]] });
    const e = new GpsLossEstimator(r);
    // Learn the phone's levels: moving vibration while on GPS.
    const tLast = drive(e, r, 0, 0, 400, 20, 0.6);
    const t = tLast;
    const imu =(from: number, to: number, mag: number) => {
      for (let x = from; x < to; x += 50) e.onImu(x, mag);
    };
    // 10 s cruising, 5 s braking (loud), then 30 s standing (quiet, engine idle).
    imu(t, t + 15_000, 0.6);
    imu(t + 15_000, t + 45_000, 0.03);
    const truthStop = 400 + 10 * 20 + 50;
    const plateau: number[] = [];
    for (let s = 2; s <= 45; s++) {
      const p = e.sample(t + s * 1000)!;
      if (s >= 20) plateau.push(p.alongM!);
    }
    expect(Math.max(...plateau) - Math.min(...plateau)).toBeLessThan(0.01);
    expect(plateau[0]! - truthStop).toBeLessThan(130);
    // Traffic moves again.
    imu(t + 45_000, t + 75_000, 0.6);
    const a45 = plateau[plateau.length - 1]!;
    let p = e.sample(t + 47_000)!;
    expect(p.alongM!).toBeGreaterThan(a45);
    for (let s = 48; s <= 75; s++) p = e.sample(t + s * 1000)!;
    expect(p.fix.speed!).toBeLessThanOrEqual(GPS_LOSS.stopGoMps + 1e-9); // stop-and-go pace after a stop
    expect(p.alongM! - a45).toBeGreaterThan(100);
  });

  it('GPS jitter and short gaps never start an estimate', () => {
    const r = makeRoute(straight(5000), { tunnels: [[2000, 3000]] });
    const e = new GpsLossEstimator(r);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let t = 0;
    for (let a = 0; a < 4000; a += 20) {
      const f = fixAt(r, t, a, 20, 5 + rnd() * 40);
      const off = (rnd() - 0.5) * 20;
      e.onFix({ ...f, lat: f.lat + off / 111_000, accuracy: rnd() < 0.1 ? 80 : f.accuracy }, t);
      expect(e.sample(t + 900)).toBeNull();
      t += rnd() < 0.1 ? 1800 : 1000; // late fixes, still under the 2 s tunnel arming
    }
    expect(e.estimating).toBe(false);
  });

  it('pre-arms in a tunnel; the same gap on open road waits longer and is less confident', () => {
    const tun = makeRoute(straight(5000), { tunnels: [[1100, 2000]] });
    const open = makeRoute(straight(5000));
    const a = new GpsLossEstimator(tun);
    const b = new GpsLossEstimator(open);
    const ta = drive(a, tun, 0, 0, 900, 20);
    const tb = drive(b, open, 0, 0, 900, 20);
    expect(a.sample(ta + 3000)).not.toBeNull();
    expect(b.sample(tb + 3000)).toBeNull();
    const pa = a.sample(ta + 10_000)!;
    const pb = b.sample(tb + 10_000)!;
    expect(pb.alongM).toBeCloseTo(pa.alongM!, 0);
    expect(pb.confidence).toBeLessThan(pa.confidence);
  });

  it('ignores cell-grade fixes while estimating; recovers on a good one or on two usable ones', () => {
    const r = makeRoute(straight(5000), { tunnels: [[1000, 3000]] });
    const e = new GpsLossEstimator(r);
    const tLast = drive(e, r, 0, 0, 900, 20);
    e.sample(tLast + 3000);
    const junk = fixAt(r, tLast + 4000, 300, 0, 150);
    expect(e.onFix({ ...junk, lat: junk.lat + 0.003 }, tLast + 4000)).toBeNull();
    expect(e.sample(tLast + 5000)!.alongM).toBeCloseTo(1000, 0);
    expect(e.onFix(fixAt(r, tLast + 6000, 1020, 20, 45), tLast + 6000)).toBeNull();
    const ok = e.onFix(fixAt(r, tLast + 7000, 1040, 20, 45), tLast + 7000)!;
    expect(ok.recovered).toBe(true);
  });

  it('a car leaving the route: stops after the open-road cap, fades, and the off-route GPS fix reroutes', () => {
    const r = makeRoute(straight(8000));
    const nav = new OfflineNav(r);
    let t = 0;
    for (let a = 0; a <= 1000; a += 25) {
      nav.update({ fix: fixAt(r, t, a, 25), now: t, online: true });
      t += 1000;
    }
    const lost = t - 1000;
    let st = nav.update({ fix: null, now: lost + 5000, online: true })!;
    expect(st.quality).toBe('dead-reckoned');
    for (let s = 6; s <= 300; s += 1) st = nav.update({ fix: null, now: lost + s * 1000, online: true })!;
    expect(st.quality).toBe('lost');
    expect(st.estimate!.frozen).toBe(true);
    expect(st.estimate!.confidence).toBeLessThanOrEqual(GPS_LOSS.frozenConf);
    expect(st.alongM - 1000).toBeLessThanOrEqual(GPS_LOSS.maxM + 1);
    expect(st.offRoute).toBe(false);
    // GPS returns 2 km north of the route: the car took another road.
    const off = destination(pointAlong(r.geometry, r.cum, 3000), 0, 2000);
    let rr = false;
    for (let k = 1; k <= 4; k++) {
      const f: Fix = { t: lost + 300_000 + k * 1000, lat: off.lat, lng: off.lng + k * 0.0003, speed: 20, heading: 90, accuracy: 6 };
      const s = nav.update({ fix: f, now: f.t, online: true })!;
      if (k === 1) expect(s.recoveredT).toBe(f.t);
      rr ||= s.shouldReroute;
    }
    expect(rr).toBe(true);
  });

  it('a 6 km tunnel extends the caps to its far portal', () => {
    const r = makeRoute(straight(9000), { tunnels: [[1000, 7000]] });
    const e = new GpsLossEstimator(r);
    const tLast = drive(e, r, 0, 0, 900, 25);
    let p = e.sample(tLast + 2000)!;
    for (let s = 3; s <= 300; s++) p = e.sample(tLast + s * 1000)!;
    expect(p.alongM!).toBeGreaterThan(7000);
    expect(p.alongM!).toBeLessThanOrEqual(7000 + GPS_LOSS.tunnelMarginM + 1);
    expect(p.frozen).toBe(true);
  });

  it('never estimates when the last fix was stopped or off the route', () => {
    const r = makeRoute(straight(3000), { tunnels: [[0, 3000]] });
    const stopped = new GpsLossEstimator(r);
    stopped.onFix(fixAt(r, 0, 500, 0.5), 0);
    expect(stopped.sample(30_000)).toBeNull();
    const away = new GpsLossEstimator(r);
    const f = fixAt(r, 0, 500, 20);
    away.onFix({ ...f, lat: f.lat + 0.001 }, 0); // ~110 m off
    expect(away.sample(30_000)).toBeNull();
  });

  it('caps speed at the limit and eases toward a jam ahead', () => {
    const lim = makeRoute(straight(9000), { tunnels: [[0, 9000]], maxKph: 50 });
    const a = new GpsLossEstimator(lim);
    const ta = drive(a, lim, 0, 0, 500, 25);
    let p = a.sample(ta + 2000)!;
    expect(p.fix.speed!).toBeGreaterThan(24); // the measured speed first…
    for (let s = 3; s <= 90; s++) p = a.sample(ta + s * 1000)!;
    expect(p.fix.speed!).toBeLessThanOrEqual((50 / 3.6) * GPS_LOSS.limitFactor + 1); // …eased to the limit
    const jam = makeRoute(straight(9000), { tunnels: [[0, 9000]], liveKph: 18 });
    const b = new GpsLossEstimator(jam);
    const tb = drive(b, jam, 0, 0, 500, 20);
    let q = b.sample(tb + 2000)!;
    for (let s = 3; s <= 90; s++) q = b.sample(tb + s * 1000)!;
    expect(q.fix.speed!).toBeLessThan(8);
    expect(q.fix.speed!).toBeGreaterThan(5);
  });

  it('tunnel spans fall back to steps flagged tunnel', () => {
    const r = makeRoute(straight(3000));
    (r.steps[0] as { structures: string[] }).structures = ['tunnel'];
    expect(tunnelSpans(r)).toEqual([[0, r.cum[r.cum.length - 1]]]);
  });
});

describe('puck recovery blend', () => {
  it('glides to the first GPS fix after an estimate, even 300 m away and with an older timestamp', () => {
    const m = new MotionSmoother(SELF_MOTION);
    const a = destination(O, 90, 0);
    m.push({ t: 10_000, lat: a.lat, lng: a.lng, speed: 0, heading: 90 }, 10_000);
    const real = destination(O, 90, 300);
    // GPS fix measured at 9.8 s but delivered after the last estimate (10 s).
    m.push({ t: 9_800, lat: real.lat, lng: real.lng, speed: 0, heading: 90 }, 10_000, GPS_LOSS.recoverBlendMs);
    const mid = m.sample(10_000 + GPS_LOSS.recoverBlendMs / 2)!;
    expect(haversineM(mid, a)).toBeGreaterThan(50);
    expect(haversineM(mid, real)).toBeGreaterThan(5);
    expect(haversineM(m.sample(10_000 + GPS_LOSS.recoverBlendMs)!, real)).toBeLessThan(0.5);
    // A plain push of the same jump still snaps (teleport rule unchanged).
    const n = new MotionSmoother(SELF_MOTION);
    n.push({ t: 0, lat: a.lat, lng: a.lng, speed: 0, heading: 90 }, 0);
    n.push({ t: 1000, lat: real.lat, lng: real.lng, speed: 0, heading: 90 }, 1000);
    expect(haversineM(n.sample(1000)!, real)).toBeLessThan(0.5);
  });
});

describe('RouteProgress with estimated fixes', () => {
  it('never arrives or finishes from an estimate near the destination', () => {
    const r = makeRoute(straight(1500), { tunnels: [[1000, 1500]] });
    const nav = new OfflineNav(r);
    let t = 0;
    for (let a = 0; a <= 1100; a += 20) {
      nav.update({ fix: fixAt(r, t, a, 20), now: t, online: true });
      t += 1000;
    }
    for (let s = 1; s <= 120; s++) {
      const st = nav.update({ fix: null, now: t + s * 1000, online: true })!;
      expect(st.arrived).toBe(false);
      expect(st.finished).toBe(false);
      expect(st.alongM).toBeLessThanOrEqual(1500 - GPS_LOSS.destinationGuardM + 1);
    }
  });

  it('recovery after an overshoot or an undershoot is not read as off route', () => {
    for (const truth of [1300, 3400]) {
      const r = makeRoute(straight(6000), { tunnels: [[1000, 4000]] });
      const nav = new OfflineNav(r);
      let t = 0;
      for (let a = 0; a <= 900; a += 20) {
        nav.update({ fix: fixAt(r, t, a, 20), now: t, online: true });
        t += 1000;
      }
      // 60 s without GPS: the estimate reaches ~2100 m; the car really stopped at 1300 m, or sped to 3400 m.
      for (let s = 1; s <= 60; s++) nav.update({ fix: null, now: t + s * 1000, online: true });
      t += 61_000;
      let st = nav.update({ fix: fixAt(r, t, truth, 20, 8), now: t, online: true })!;
      expect(st.recoveredT).toBe(t);
      expect(st.alongM).toBeCloseTo(truth, 0);
      for (let k = 1; k <= 5; k++) {
        t += 1000;
        st = nav.update({ fix: fixAt(r, t, truth + k * 20, 20, 8), now: t, online: true })!;
        expect(st.offRoute).toBe(false);
        expect(st.shouldReroute).toBe(false);
      }
    }
  });

  it('GPS back behind an overshooting estimate: the passed exit lines are spoken again when really due', () => {
    const r = makeRoute(straight(4000), { tunnels: [[500, 3000]] });
    const end0 = 1000;
    const s0 = r.steps[0] as unknown as { endAlongM: number; voice: { distanceAlongGeometry: number; announcement: string }[] };
    const s1 = r.steps[1] as unknown as { startAlongM: number };
    s0.endAlongM = end0;
    s1.startAlongM = end0;
    s0.voice = [{ distanceAlongGeometry: 300, announcement: 'exit soon' }, { distanceAlongGeometry: 50, announcement: 'exit now' }];
    (r.steps as unknown[]).splice(1, 0, { ...r.steps[1]!, index: 1, startAlongM: end0, endAlongM: 4000 });
    (r.steps[2] as unknown as { index: number; startAlongM: number }).index = 2;
    (r.steps[2] as unknown as { startAlongM: number }).startAlongM = 4000;
    const nav = new OfflineNav(r);
    let t = 0;
    const said: string[] = [];
    for (let a = 0; a <= 500; a += 20) {
      said.push(...nav.update({ fix: fixAt(r, t, a, 20), now: t, online: true })!.speak);
      t += 1000;
    }
    // Car stops unseen (no IMU) at ~600 m; the estimate runs on past the exit and says both lines early.
    for (let s = 1; s <= 40; s++) said.push(...nav.update({ fix: null, now: t + s * 1000, online: true })!.speak);
    expect(said.map((x) => x.split(',')[0])).toContain('exit now');
    t += 41_000;
    said.length = 0;
    for (let a = 800; a <= 1000; a += 10) {
      said.push(...nav.update({ fix: fixAt(r, t, a, 10, 8), now: t, online: true })!.speak);
      t += 1000;
    }
    // 'exit soon' (300 m) was already due at 800 m: not repeated with a stale distance; 'exit now' comes at 950 m.
    expect(said.map((x) => x.split(',')[0])).toEqual(['exit now']);
  });

  it('estimated fixes give no lane guess and no off-route even when far from the last fix', () => {
    const r = makeRoute(straight(3000));
    const rp = new RouteProgress(r);
    rp.update(fixAt(r, 0, 100, 20));
    const p = pointAlong(r.geometry, r.cum, 140);
    const st = rp.update({ t: 2000, lat: p.lat + 0.002, lng: p.lng, speed: 20, heading: 90, accuracy: 60, estimated: true });
    expect(st.offRoute).toBe(false);
    expect(st.next?.currentLane ?? null).toBeNull();
  });
});
