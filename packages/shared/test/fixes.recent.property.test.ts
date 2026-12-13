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
});
