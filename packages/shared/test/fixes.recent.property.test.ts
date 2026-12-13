import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DASHCAM, PotholeDebouncer, mayRunDashcam, type ThermalState } from '../src/dashcam';
import { EMOTE_COMBO, comboPlan } from '../src/emoteCombo';
import { EMOTE_PRESETS, fromWire, intersects, placeOverlay, toWire, type Rect } from '../src/emotes';
import { coarsen, decodePolyline, destination, encodePolyline } from '../src/geo';
import { DeadReckonGate } from '../src/motion';
import { ArrivalDetector, type Place } from '../src/places/core';
import { StrideModel, WALK, WalkTracker } from '../src/stats/core';
import { thinTrack } from '../src/memories/outings';
import { LimitCache, limitKey } from '../src/speedLimits';
import { RoadDepartureDetector } from '../src/driving/roadDeparture';
import { formatDistance, formatKm, formatMinutes, formatNavDistance, formatSpeed } from '../src/units';
import { Footprint, resample, selectCandidates, type FoundRoute } from '../src/navigation/candidates';
import { curveAdvisories } from '../src/navigation/advisory';
import { SosInbox } from '../src/safety/sos';
import { CrashAlert } from '../src/safety/crashAlert';
import { CheckInMonitor } from '../src/safety/checkIn';
import { PickupWatcher } from '../src/companions/pickup';
import { BatteryWatch } from '../src/companions/alerts';
import { ConvoyTracker } from '../src/companions/convoy';
import { etaDestKey } from '../src/insight/etaTargets';
import { fairCentre } from '../src/meetup/fair';
import { cumulativeDistances } from '../src/geo';

const SEED = 20261212;
const O = { lat: 45.5017, lng: -73.5673 };

describe('recent bug fixes as fast-check properties (seed 20261212)', () => {
  it('DeadReckonGate (a2dac15/d60258e): never triggers on heading noise below 5 m/s and respects minGapMs', () => {
    const cfg = { minGapMs: 1000, errM: 5, errDeg: 15, headingMinMps: 5, heartbeatMovingMs: 3000, heartbeatStillMs: 5000 };
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 4.99, noNaN: true }),
        fc.double({ min: 0, max: 359, noNaN: true }),
        fc.double({ min: 0, max: 359, noNaN: true }),
        fc.integer({ min: 1000, max: 2900 }),
        (speed, hdg1, hdg2, dt) => {
          const g = new DeadReckonGate(cfg);
          const f0 = { t: 0, lat: O.lat, lng: O.lng, speed, heading: hdg1 };
          expect(g.due(f0, 0)).toBe(true);
          g.sent(f0, 0);
          // Within minGapMs: never due.
          expect(g.due({ ...f0, t: 500, heading: hdg2 }, 500)).toBe(false);
          // At the exact same position with speed < 5 m/s and dt < heartbeatMovingMs: heading change alone never fires.
          const moved = destination(O, hdg1, speed * (dt / 1000));
          expect(g.due({ t: dt, lat: moved.lat, lng: moved.lng, speed, heading: hdg2 }, dt)).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 500 },
    );
  });

  it('ArrivalDetector.tick (a2dac15/d60258e): single coarse fix (> 30 m) never completes dwell arrival on the clock', () => {
    const place: Place = {
      id: 'p1', owner: 'o', name: 'Home', type: 'home' as Place['type'], color: '#fff', lat: O.lat, lng: O.lng, radiusM: 150,
      sharedWith: [], icon: 'home' as Place['icon'], visibility: 'private' as Place['visibility'],
    } as unknown as Place;
    fc.assert(
      fc.property(
        fc.integer({ min: 31, max: 200 }),
        fc.integer({ min: 60_000, max: 600_000 }),
        (acc, waitMs) => {
          const det = new ArrivalDetector([place]);
          const ev1 = det.onFix({ lat: O.lat, lng: O.lng, t: 1000, accuracy: acc, speed: 0 });
          const ev2 = det.tick(1000 + waitMs);
          expect(ev1).toEqual([]);
          expect(ev2).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('StrideModel & WalkTracker (4e065ad/e3d1079): stride stays in bounds and inaccurate-only walks never yield NaN', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ cad: fc.double({ min: 0.1, max: 5, noNaN: true }), stride: fc.double({ min: 0.1, max: 3, noNaN: true }) }), { maxLength: 20 }),
        fc.double({ min: 0.5, max: 4.5, noNaN: true }),
        (samples, queryCad) => {
          const m = new StrideModel();
          for (const s of samples) m.learn(s.cad, s.stride);
          const r = m.stride(queryCad);
          expect(Number.isFinite(r.m)).toBe(true);
          expect(r.m).toBeGreaterThanOrEqual(WALK.strideMinM);
          expect(r.m).toBeLessThanOrEqual(WALK.strideMaxM);
          expect(m.f.every(Number.isFinite)).toBe(true);
          expect(m.w.every((w) => Number.isFinite(w) && w >= 0 && w <= 10)).toBe(true);
        },
      ),
      { seed: SEED, numRuns: 400 },
    );

    fc.assert(
      fc.property(
        fc.array(fc.record({ dt: fc.integer({ min: 5, max: 30 }), acc: fc.integer({ min: 80, max: 500 }), dSteps: fc.integer({ min: 0, max: 60 }) }), { minLength: 10, maxLength: 25 }),
        (pts) => {
          const wt = new WalkTracker(new StrideModel());
          let t = 1_000_000;
          let steps = 0;
          let pos = O;
          for (const p of pts) {
            t += p.dt * 1000;
            steps += p.dSteps;
            pos = destination(pos, 90, p.dt * 1.4);
            const done = wt.onFix({ t, lat: pos.lat, lng: pos.lng, speed: 1.4, accuracy: p.acc }, true, steps);
            if (done) {
              expect(Number.isFinite(done.distanceM)).toBe(true);
              expect(done.distanceM).toBeGreaterThanOrEqual(0);
            }
          }
          const final = wt.onFix({ t: t + 180_000, lat: pos.lat, lng: pos.lng, speed: 0, accuracy: 10 }, false, steps);
          if (final) {
            expect(Number.isFinite(final.distanceM)).toBe(true);
            expect(final.distanceM).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });

  it('geo.ts (b0a88f8): destination, coarsen, and polyline codec never emit NaN or out-of-range coords', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -90, max: 90, noNaN: true }),
        fc.double({ min: -540, max: 540, noNaN: true }),
        fc.double({ min: 0, max: 360, noNaN: true }),
        fc.double({ min: 0, max: 20_000_000, noNaN: true }),
        fc.double({ min: 10, max: 50_000, noNaN: true }),
        (lat, lng, brg, dist, cellM) => {
          const d = destination({ lat, lng }, brg, dist);
          expect(Number.isFinite(d.lat) && d.lat >= -90 && d.lat <= 90).toBe(true);
          expect(Number.isFinite(d.lng) && d.lng >= -180 && d.lng < 180).toBe(true);
          const c = coarsen({ lat, lng }, cellM);
          expect(Number.isFinite(c.lat) && c.lat >= -90 && c.lat <= 90).toBe(true);
          expect(Number.isFinite(c.lng) && c.lng >= -180 && c.lng < 180).toBe(true);
        },
      ),
      { seed: SEED, numRuns: 500 },
    );

    fc.assert(
      fc.property(
        fc.array(fc.record({ lat: fc.double({ min: -85, max: 85, noNaN: true }), lng: fc.double({ min: -179, max: 179, noNaN: true }) }), { maxLength: 20 }),
        (pts) => {
          const enc = encodePolyline(pts);
          const dec = decodePolyline(enc);
          expect(dec.length).toBe(pts.length);
          for (let i = 0; i < pts.length; i++) {
            expect(Math.abs(dec[i]!.lat - pts[i]!.lat)).toBeLessThan(2e-5);
            expect(Math.abs(dec[i]!.lng - pts[i]!.lng)).toBeLessThan(2e-5);
          }
          if (enc.length > 1) {
            const trunc = decodePolyline(enc.slice(0, -1));
            expect(trunc.length).toBeLessThanOrEqual(pts.length);
            expect(trunc.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))).toBe(true);
          }
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('placeOverlay, comboPlan & emote wire: placed rect never overlaps occupied/route and wire round-trips', () => {
    const rectArb = fc.record({ x: fc.integer({ min: 0, max: 350 }), y: fc.integer({ min: 0, max: 750 }), w: fc.integer({ min: 10, max: 120 }), h: fc.integer({ min: 10, max: 120 }) });
    const ptArb = fc.record({ x: fc.integer({ min: 0, max: 400 }), y: fc.integer({ min: 0, max: 800 }) });
    fc.assert(
      fc.property(fc.array(rectArb, { maxLength: 6 }), fc.array(ptArb, { maxLength: 30 }), (occ: Rect[], rpts) => {
        const margin = 12;
        const placed = placeOverlay({ w: 400, h: 800 }, { w: 140, h: 40 }, occ, rpts, margin);
        if (!placed) return;
        expect(placed.x).toBeGreaterThanOrEqual(margin);
        expect(placed.y).toBeGreaterThanOrEqual(margin);
        expect(placed.x + placed.w).toBeLessThanOrEqual(400 - margin);
        expect(placed.y + placed.h).toBeLessThanOrEqual(800 - margin);
        const padded = { x: placed.x - margin, y: placed.y - margin, w: placed.w + 2 * margin, h: placed.h + 2 * margin };
        expect(occ.some((o) => intersects(padded, o))).toBe(false);
        expect(rpts.some((p) => p.x >= padded.x && p.x <= padded.x + padded.w && p.y >= padded.y && p.y <= padded.y + padded.h)).toBe(false);
      }),
      { seed: SEED, numRuns: 300 },
    );

    fc.assert(
      fc.property(fc.constantFrom(...EMOTE_PRESETS), fc.integer({ min: 1, max: 100 }), (preset, count) => {
        expect(fromWire(toWire({ preset, k: 'id' }))?.preset).toBe(preset);
        const plan = comboPlan(count);
        expect(plan.bursts).toBeGreaterThanOrEqual(1);
        expect(plan.bursts).toBeLessThanOrEqual(EMOTE_COMBO.maxBursts);
        expect(plan.intensity).toBeGreaterThanOrEqual(0);
        expect(plan.intensity).toBeLessThanOrEqual(1);
        for (let i = 1; i < plan.offsetsMs.length; i++) expect(plan.offsetsMs[i]!).toBeGreaterThanOrEqual(plan.offsetsMs[i - 1]!);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('dashcam gates (18e3446): never runs when battery/thermal/charging/foreground/driving gate fails and debounces >=2 frames', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.double({ min: 0, max: 120, noNaN: true }),
        fc.integer({ min: 0, max: 100 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom<ThermalState>(null, 'nominal', 'fair', 'serious', 'critical'),
        (optIn, foreground, driving, speedKmh, batteryPct, charging, chargingOnly, powerSave, thermal) => {
          const res = mayRunDashcam({ optIn, foreground, driving, speedKmh, batteryPct, charging, chargingOnly, powerSave, thermal });
          const mustStop =
            !optIn ||
            !foreground ||
            !driving ||
            speedKmh < DASHCAM.minSpeedKmh ||
            powerSave ||
            (chargingOnly && !charging) ||
            batteryPct < DASHCAM.minBatteryPct ||
            thermal === 'serious' ||
            thermal === 'critical';
          expect(res.ok).toBe(!mustStop);
        },
      ),
      { seed: SEED, numRuns: 500 },
    );

    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (n) => {
        const d = new PotholeDebouncer();
        const box = { classId: 0 as const, score: 0.9, x1: 100, y1: 250, x2: 180, y2: 310 };
        let fires = 0;
        for (let i = 0; i < n; i++) if (d.push([box], O, 1000 + i * 250)) fires++;
        expect(fires).toBe(n >= DASHCAM.confirmFrames ? 1 : 0);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it('U1 units formatting: never emits NaN, Infinity, or negative "-0.0" for any float', () => {
    fc.assert(
      fc.property(fc.double({ min: -1e6, max: 1e9, noNaN: false }), fc.constantFrom<'en' | 'fr' | 'ru'>('en', 'fr', 'ru'), (v, l) => {
        for (const s of [formatDistance(v, l), formatKm(v, l), formatNavDistance(v, l), formatSpeed(v, l), formatMinutes(v)]) {
          expect(s.includes('NaN')).toBe(false);
          expect(s.includes('Infinity')).toBe(false);
          expect(s.startsWith('-')).toBe(false);
        }
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it('T1 thinTrack: handles n=0, n=1, negative n without undefined entries and preserves endpoints for n>=2', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ lat: fc.double({ min: -85, max: 85, noNaN: true }), lng: fc.double({ min: -179, max: 179, noNaN: true }), t: fc.integer({ min: 0, max: 1e9 }) }), { maxLength: 30 }),
        fc.integer({ min: -5, max: 20 }),
        (pts, cap) => {
          const out = thinTrack(pts, cap);
          expect(out.every((p) => p !== undefined && Number.isFinite(p.lat) && Number.isFinite(p.lng))).toBe(true);
          expect(out.length).toBeLessThanOrEqual(Math.max(0, cap));
          expect(out.length).toBeLessThanOrEqual(pts.length);
          if (pts.length >= 2 && cap >= 2) {
            expect(out[0]!.t).toBe(pts[0]!.t);
            expect(out[out.length - 1]!.t).toBe(pts[pts.length - 1]!.t);
          }
        },
      ),
      { seed: SEED, numRuns: 400 },
    );
  });

  it('L1 LimitCache & limitKey: rejects corrupt stored limits, bounds misses on clock step-back, never emits NaN keys', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -90, max: 90, noNaN: false }),
        fc.double({ min: -180, max: 180, noNaN: false }),
        fc.double({ min: -10, max: 100, noNaN: false }),
        (lat, lng, cellM) => {
          const k = limitKey({ lat, lng }, null, cellM);
          expect(k.includes('NaN') || k.includes('Infinity')).toBe(false);
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
    const cache = new LimitCache([
      { k: 'bad1', kph: Number.NaN, at: 1000 },
      { k: 'bad2', kph: -50, at: 1000 },
      { k: 'bad3', kph: 999, at: 1000 },
    ]);
    expect(cache.size).toBe(0);
    cache.noteMiss(O, 10_000);
    expect(cache.recentMiss(O, 5000)).toBe(false); // clock step-back does not lock out lookups
    expect(cache.recentMiss(O, 15_000)).toBe(true);
  });

  it('R1 RoadDepartureDetector.fix: never throws or emits NaN coords on arbitrary/out-of-order fixes', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({
          t: fc.integer({ min: 0, max: 1_000_000 }),
          lat: fc.double({ min: 45.4, max: 45.6, noNaN: true }),
          lng: fc.double({ min: -73.6, max: -73.4, noNaN: true }),
          speed: fc.option(fc.double({ min: -20, max: 100, noNaN: true }), { nil: null }),
          heading: fc.option(fc.double({ min: -360, max: 720, noNaN: true }), { nil: null }),
          accuracy: fc.double({ min: 0, max: 200, noNaN: true }),
        }), { maxLength: 30 }),
        (fixes) => {
          const det = new RoadDepartureDetector();
          for (const f of fixes) {
            const r = det.fix(f);
            if (r) expect(Number.isFinite(r.at.lat) && Number.isFinite(r.at.lng)).toBe(true);
          }
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('K1 Footprint.covers & resample: covers every point on a route at any global lat/lng (incl. Vancouver) and terminates on stepM <= 0', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -70, max: 70, noNaN: true }),
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: 0, max: 359, noNaN: true }),
        fc.double({ min: 30, max: 500, noNaN: true }),
        (lat, lng, brg, lenM) => {
          const a = { lat, lng };
          const b = destination(a, brg, lenM);
          const mid = destination(a, brg, lenM / 2);
          const fp = new Footprint([a, b], 25);
          expect(fp.covers(a)).toBe(true);
          expect(fp.covers(mid)).toBe(true);
          expect(fp.covers(b)).toBe(true);
          expect(resample([a, b], 0).length).toBe(2);
          expect(resample([a, b], -10).length).toBe(2);
          expect(resample([a, b], Number.NaN).length).toBe(2);
        },
      ),
      { seed: SEED, numRuns: 400 },
    );
  });

  it('K2 selectCandidates: never throws when fastest and shortest disagree or contain NaN, and fastest valid route survives', () => {
    const mk = (id: string, durationS: number, distanceM: number): FoundRoute => {
      const a = O;
      const b = destination(O, 90, 500);
      return {
        source: 'base',
        route: {
          id,
          durationS,
          distanceM,
          geometry: [a, b],
          cum: cumulativeDistances([a, b]),
          steps: [],
          maxspeedKph: [],
          congestion: [],
          incidents: [],
          summary: '',
        },
      };
    };
    const dest = destination(O, 90, 500);
    // Exact counterexample: fastest is > 1.35× shortest AND shortest is > 1.45× fastest.
    const out = selectCandidates([mk('fast', 100, 10_000), mk('short', 1000, 1_000)], dest);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out[0]!.route.id).toBe('fast');
    // NaN duration/distance never throws.
    expect(() => selectCandidates([mk('bad', Number.NaN, 1000), mk('good', 200, 1000)], dest)).not.toThrow();
  });

  it('K3 curveAdvisories: emitted zones are strictly non-overlapping and ascending', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: -120, max: 120, noNaN: true }), { minLength: 5, maxLength: 20 }),
        (turns) => {
          const geom = [O];
          let brg = 0;
          for (const d of turns) {
            brg = (brg + d + 360) % 360;
            geom.push(destination(geom[geom.length - 1]!, brg, 40));
          }
          const cum = cumulativeDistances(geom);
          const adv = curveAdvisories({ geometry: geom, cum, steps: [], maxspeedKph: geom.map(() => 90) });
          for (let i = 1; i < adv.length; i++) {
            expect(adv[i]!.startAlongM).toBeGreaterThanOrEqual(adv[i - 1]!.endAlongM);
          }
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('K4 SosInbox: stopped session never resurrects on delayed/replayed start or update; NaN clock is a safe no-op', () => {
    const inbox = new SosInbox();
    const start = { v: 1 as const, id: 's1', s: 'start' as const, t: 1000, until: 600_000, lat: O.lat, lng: O.lng, acc: 10, bat: 80 };
    const upd = { ...start, s: 'update' as const, t: 2000 };
    const stop = { ...start, s: 'stop' as const, t: 3000 };
    expect(inbox.apply('alice', start, 1000)).toBe('new');
    expect(inbox.apply('alice', stop, 3000)).toBe('stop');
    expect(inbox.apply('alice', upd, 4000)).toBeNull();
    expect(inbox.apply('alice', start, 5000)).toBeNull();
    expect(inbox.apply('alice', start, Number.NaN)).toBeNull();
  });

  it('K5 NaN safety guards: CrashAlert, CheckInMonitor, ArrivalDetector, comboPlan, ConvoyTracker, PickupWatcher never fire/corrupt on NaN', () => {
    const ca = new CrashAlert();
    expect(ca.spike(Number.NaN, { optedIn: true })).toBe(false);
    expect(ca.spike(1000, { optedIn: true })).toBe(true);
    expect(ca.tick(Number.NaN)).toBe(false);
    expect(ca.endsAt).not.toBeNull();

    const ci = new CheckInMonitor();
    expect(ci.tick(Number.NaN, () => ({ ask: true, reason: 'unknown' }))).toEqual([]);

    const ad = new ArrivalDetector([
      { id: 'home', owner: 'me', name: 'Home', ...O, radiusM: 100, type: 'home', color: '#000', icon: 'home', visibility: 'private', sharedWith: [] } as unknown as Place,
    ]);
    expect(ad.onFix({ ...O, t: 1000, accuracy: Number.NaN })).toEqual([]);
    expect(ad.onFix({ ...O, t: Number.NaN, accuracy: 10 })).toEqual([]);

    const cp = comboPlan(Number.NaN);
    expect(Number.isFinite(cp.bursts) && Number.isFinite(cp.durationMs) && Number.isFinite(cp.intensity)).toBe(true);

    const ct = new ConvoyTracker();
    ct.setLine([O, destination(O, 90, 500)], 'lead');
    ct.update('lead', { ...O, t: 1000, spd: Number.NaN });
    const st = ct.standings(['lead'], new Set());
    expect(st.every((r) => (r.gapS === null || Number.isFinite(r.gapS)) && (r.gapM === null || Number.isFinite(r.gapM)))).toBe(true);

    const pw = new PickupWatcher();
    pw.noteRequest('alex', 1000);
    expect(pw.evaluate({ fix: { ...O, accuracy: 8, t: 1000 }, driving: true, passenger: false, dest: null, friends: [{ id: 'alex', ...O, t: 1000 }], now: Number.NaN }).notify).toEqual([]);
  });

  it('K6 PickupWatcher: leaving >= rearmM preserves a newer needRide request sent after arrival', () => {
    const pw = new PickupWatcher();
    pw.noteRequest('alex', 1000);
    const f = { id: 'alex', ...O, t: 1000 };
    expect(pw.evaluate({ fix: { ...O, accuracy: 8, t: 1000 }, driving: true, passenger: false, dest: null, friends: [f], now: 1000 }).notify.length).toBe(1);
    // Newer request arrives while still nearby.
    pw.noteRequest('alex', 2000);
    // Driver moves >= 400 m away: newer request must stay alive (not wiped).
    pw.evaluate({ fix: { ...destination(O, 90, 500), accuracy: 8, t: 3000 }, driving: true, passenger: false, dest: null, friends: [{ ...f, t: 3000 }], now: 3000 });
    expect(pw.hasRequests()).toBe(true);
  });

  it('E3 & K7 etaDestKey negative-zero fixed point & fairCentre([]) finite', () => {
    fc.assert(
      fc.property(fc.double({ min: -89, max: 89, noNaN: true }), fc.double({ min: -179, max: 179, noNaN: true }), (lat, lng) => {
        const k = etaDestKey({ lat, lng });
        expect(k.includes('-0.000')).toBe(false);
        const [a, b] = k.split(',').map(Number);
        expect(etaDestKey({ lat: a!, lng: b! })).toBe(k);
      }),
      { seed: SEED, numRuns: 500 },
    );
    const fc0 = fairCentre([]);
    expect(Number.isFinite(fc0.centre.lat) && Number.isFinite(fc0.centre.lng) && fc0.radiusM === 0).toBe(true);
  });

  it('D134 BatteryWatch.updateAlert: fires normal (<15%) and critical (<5% or lowBatLastKnown) independently once per discharge', () => {
    const bw = new BatteryWatch();
    expect(bw.updateAlert(14, false)).toBe('normal');
    expect(bw.updateAlert(10, false)).toBeNull();
    expect(bw.updateAlert(4, false, true)).toBe('critical');
    expect(bw.updateAlert(3, false, true)).toBeNull();
    expect(bw.updateAlert(3, true, false)).toBeNull();
    expect(bw.updateAlert(4, false, true)).toBe('critical');
  });
});
