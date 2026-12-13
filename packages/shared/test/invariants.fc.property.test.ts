import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { tripScore } from '../src/driving/score';
import type { RiskyEvent, RiskyEventKind, Severity } from '../src/driving/types';
import { cumulativeDistances, destination, haversineM, pointAlong, type LatLng } from '../src/geo';
import { etaDestKey, etaTargetsFor, rememberEtaTarget, type EtaTargetMap } from '../src/insight/etaTargets';
import { RouteProgress } from '../src/navigation/progress';
import type { NavRoute } from '../src/navigation/route';
import { ARRIVAL_THRESHOLDS, ArrivalDetector, type Place } from '../src/places/core';

// Deterministic: fixed seed. Public landmark origin (Montréal, Place Ville Marie); synthetic geometry only.
const SEED = 0x51ed;
const O: LatLng = { lat: 45.5017, lng: -73.5673 };
const KINDS: RiskyEventKind[] = ['hardBrake', 'rapidAccel', 'cornering', 'speeding', 'phoneHandling', 'lateNight', 'crash'];

const eventArb = (wellFormed: boolean) =>
  fc
    .record({
      kind: fc.constantFrom(...KINDS),
      severity: fc.constantFrom<Severity>(0, 1, 2),
      t: fc.integer({ min: 0, max: 3_600_000 }),
      dur: wellFormed ? fc.integer({ min: 0, max: 600_000 }) : fc.integer({ min: -600_000, max: 600_000 }),
      value: wellFormed ? fc.double({ min: 0, max: 600, noNaN: true }) : fc.double({ min: -600, max: 600, noNaN: true }),
    })
    .map(
      (r): RiskyEvent => ({ id: 'e', kind: r.kind, severity: r.severity, t: r.t, tEnd: r.t + r.dur, lat: O.lat, lng: O.lng, value: r.value, speedKph: 50 }),
    );

describe('driving score invariants', () => {
  it('S1 tripScore is an integer in [0,100] for well-formed events (tEnd >= t, value >= 0)', () => {
    fc.assert(
      fc.property(fc.array(eventArb(true), { maxLength: 30 }), fc.double({ min: 0, max: 1e6, noNaN: true }), (evs, d) => {
        const s = tripScore(evs, d, false)!;
        expect(Number.isInteger(s)).toBe(true);
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(100);
      }),
      { seed: SEED, numRuns: 2000 },
    );
  });

  it('S2 adding an event never raises tripScore (well-formed events)', () => {
    fc.assert(
      fc.property(fc.array(eventArb(true), { maxLength: 20 }), eventArb(true), fc.integer({ min: 0, max: 200_000 }), (evs, e, d) => {
        expect(tripScore([...evs, e], d, false)!).toBeLessThanOrEqual(tripScore(evs, d, false)!);
      }),
      { seed: SEED, numRuns: 2000 },
    );
  });

  it('S4 tripScore <= 100 for any event, including tEnd < t', () => {
    const e: RiskyEvent = { id: 'e', kind: 'speeding', severity: 0, t: 600_000, tEnd: 0, lat: O.lat, lng: O.lng, value: 20, speedKph: 70 };
    expect(tripScore([e], 1000, false)!).toBeLessThanOrEqual(100);
  });
});

describe('geofence (ArrivalDetector) hysteresis invariants', () => {
  const place: Place = {
    id: 'p', owner: 'o', name: 'Square', type: 'other' as Place['type'], color: '#fff', lat: O.lat, lng: O.lng, radiusM: 150,
    sharedWith: [], icon: 'pin' as Place['icon'], visibility: 'private' as Place['visibility'],
  } as unknown as Place;
  const fixesArb = fc.array(
    fc.record({ dt: fc.integer({ min: 1, max: 40 }), dist: fc.integer({ min: 0, max: 600 }), bearing: fc.integer({ min: 0, max: 359 }), acc: fc.integer({ min: 3, max: 120 }) }),
    { maxLength: 120 },
  );

  it('G1 events alternate arrive/leave, arrive after >= enterDwell, leave >= exitDwell after arrive (monotone time)', () => {
    fc.assert(
      fc.property(fixesArb, (fs) => {
        const det = new ArrivalDetector([place]);
        let t = 0;
        const evs: { kind: string; t: number }[] = [];
        for (const f of fs) {
          t += f.dt * 1000;
          evs.push(...det.onFix({ ...destination(O, f.bearing, f.dist), t, accuracy: f.acc }));
        }
        for (let i = 0; i < evs.length; i++) {
          expect(evs[i]!.kind).toBe(i % 2 === 0 ? 'arrive' : 'leave');
          if (i > 0) {
            const gap = (evs[i]!.t - evs[i - 1]!.t) / 1000;
            expect(gap).toBeGreaterThanOrEqual(evs[i]!.kind === 'leave' ? ARRIVAL_THRESHOLDS.exitDwellS : ARRIVAL_THRESHOLDS.enterDwellS);
          }
        }
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });

  it('G2 no flap: once inside, jitter anywhere within radius + exitMargin never emits leave', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ dist: fc.integer({ min: 0, max: 150 + ARRIVAL_THRESHOLDS.exitMarginM }), bearing: fc.integer({ min: 0, max: 359 }), acc: fc.integer({ min: 3, max: 100 }) }), { maxLength: 200 }),
        (fs) => {
          const det = new ArrivalDetector([place]);
          det.seed('p', true);
          let t = 0;
          for (const f of fs) {
            t += 5000;
            expect(det.onFix({ ...destination(O, f.bearing, f.dist), t, accuracy: f.acc })).toEqual([]);
          }
          expect(det.isInside('p')).toBe(true);
        },
      ),
      { seed: SEED, numRuns: 1000 },
    );
  });
});

describe('ETA-target memory (D132) invariants', () => {
  const destArb = fc.record({ lat: fc.integer({ min: -800, max: 800 }), lng: fc.integer({ min: -800, max: 800 }) }).map((d) => ({ lat: 45 + d.lat / 100, lng: -73 + d.lng / 100 }));
  const opsArb = fc.array(fc.record({ dest: destArb, id: fc.constantFrom('a', 'b', 'c'), dt: fc.integer({ min: 1, max: 1000 }) }), { maxLength: 80 });

  it('E1 cap: never more than 20 destinations; ids per destination are unique; with strictly increasing time the just-remembered id is retrievable', () => {
    fc.assert(
      fc.property(opsArb, (ops) => {
        let m: EtaTargetMap = {};
        let t = 0;
        for (const o of ops) {
          t += o.dt;
          m = rememberEtaTarget(m, o.dest, o.id, t);
          expect(Object.keys(m).length).toBeLessThanOrEqual(20);
          for (const v of Object.values(m)) expect(new Set(v.ids).size).toBe(v.ids.length);
          expect(etaTargetsFor(m, o.dest, () => true)).toContain(o.id);
        }
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });

  it('E2 the just-remembered id is retrievable even when timestamps tie', () => {
    let m: EtaTargetMap = {};
    const dests = Array.from({ length: 21 }, (_, i) => ({ lat: 45 + i / 100, lng: -73 }));
    for (const d of dests) m = rememberEtaTarget(m, d, 'a', 1000);
    expect(etaTargetsFor(m, dests[20]!, () => true)).toEqual(['a']);
  });

  it('E3 etaDestKey is stable under re-keying (the key of a key cell centre is itself)', () => {
    fc.assert(
      fc.property(destArb, (d) => {
        const k = etaDestKey(d);
        const [la, ln] = k.split(',').map(Number);
        expect(etaDestKey({ lat: la!, lng: ln! })).toBe(k);
      }),
      { seed: SEED, numRuns: 2000 },
    );
  });
});

describe('RouteProgress invariants', () => {
  function makeRoute(lengthM: number): NavRoute {
    const geometry: LatLng[] = [];
    for (let m = 0; m <= lengthM; m += 100) geometry.push(destination(O, 90, m));
    const cum = cumulativeDistances(geometry);
    const total = cum[cum.length - 1]!;
    const step = (i: number, s: number, e: number) => ({
      index: i,
      maneuver: { type: i === 0 ? 'depart' : 'arrive', location: pointAlong(geometry, cum, s), bearingAfter: 90, instruction: `s${i}` },
      name: '', distanceM: e - s, durationS: (e - s) / 20, startAlongM: s, endAlongM: e, banners: [], voice: [], isRamp: false, structures: [],
    });
    return {
      id: 'r', geometry, cum, distanceM: total, durationS: total / 20, steps: [step(0, 0, total), step(1, total, total)],
      maxspeedKph: Array.from({ length: geometry.length - 1 }, () => null), congestion: [], incidents: [], summary: '',
    } as unknown as NavRoute;
  }

  it('N1 remainingM in [0, route length], alongM non-decreasing on forward GPS, arrived is sticky and arrivedNow fires at most once', () => {
    const r = makeRoute(2000);
    fc.assert(
      fc.property(
        fc.array(fc.record({ adv: fc.integer({ min: 0, max: 40 }), lateral: fc.integer({ min: -8, max: 8 }), acc: fc.integer({ min: 3, max: 15 }) }), { minLength: 1, maxLength: 120 }),
        (steps) => {
          const rp = new RouteProgress(r);
          let along = 0;
          let t = 0;
          let prevAlong = -Infinity;
          let arrived = false;
          let arrivedNow = 0;
          for (const s of steps) {
            along = Math.min(r.distanceM, along + s.adv);
            t += 1000;
            const p = destination(pointAlong(r.geometry, r.cum, along), 0, s.lateral);
            const st = rp.update({ t, lat: p.lat, lng: p.lng, speed: s.adv, heading: 90, accuracy: s.acc });
            expect(st.remainingM).toBeGreaterThanOrEqual(0);
            expect(st.remainingM).toBeLessThanOrEqual(r.distanceM + 1e-6);
            expect(st.alongM).toBeGreaterThanOrEqual(prevAlong - 1e-3); // 1 mm projection float noise
            expect(haversineM(st.snapped, p)).toBeLessThanOrEqual(Math.abs(s.lateral) + 1);
            prevAlong = st.alongM;
            if (arrived) expect(st.arrived).toBe(true);
            arrived = st.arrived;
            if (st.arrivedNow) arrivedNow++;
          }
          expect(arrivedNow).toBeLessThanOrEqual(1);
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });
});
