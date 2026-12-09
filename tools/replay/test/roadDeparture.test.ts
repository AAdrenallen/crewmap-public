import { describe, expect, it } from 'vitest';
import { RoadDepartureDetector, type RoadDeparture } from '@crewmap/shared/driving';
import type { LocationSample } from '@crewmap/shared/driving';
import { hardBrakeDrive, highwayDrive, PLACES, sharpTurnDrive, speedingDrive, straight, T0, walk } from '../src/fixtures';
import { synthesize, type Phase } from '../src/synth';

/** D128: GPS-only road departure. Everyday driving must never fire; a swerve and an abrupt stop at speed must. */
function run(locations: LocationSample[]): RoadDeparture[] {
  const d = new RoadDepartureDetector();
  const out: RoadDeparture[] = [];
  for (const l of locations) {
    const e = d.fix(l);
    if (e) out.push(e);
  }
  return out;
}

/** Straight eastbound at `cruiseKph` to the 2 km mark, a `bendDeg` bend there, and `after` starting at the bend. */
function bend(cruiseKph: number, bendDeg: number, after: Phase[], opts: { jitterM?: number; slowToKph?: number; everyS?: number } = {}): LocationSample[] {
  const all = bend1(cruiseKph, bendDeg, after, opts);
  // Phone fix spacing (Android / iOS driving request: one fix every 2 s).
  const every = opts.everyS ?? 1;
  return every === 1 ? all : all.filter((_, i) => i % every === 0);
}

function bend1(cruiseKph: number, bendDeg: number, after: Phase[], opts: { jitterM?: number; slowToKph?: number } = {}): LocationSample[] {
  const leg1 = straight(PLACES.valClair, 90, 2000, 25);
  const corner = leg1[leg1.length - 1]!;
  const leg2 = straight(corner, 90 + bendDeg, 1500, 25).slice(1);
  const path = [...leg1, ...leg2];
  const ramp: Phase = { kind: 'ramp', toKph: cruiseKph, mps2: 2 };
  // First pass: when does the car reach the bend at a steady cruise?
  const probe = synthesize({ path, startAt: T0, phases: [ramp, { kind: 'cruise', seconds: 400, kph: cruiseKph }] });
  const atBend = probe.along.findIndex((m) => m >= 2000 - 5);
  const rampS = probe.locations.findIndex((l) => (l.speed ?? 0) >= cruiseKph / 3.6 - 1e-6);
  let cruiseS = atBend - rampS;
  const slow: Phase[] = opts.slowToKph !== undefined ? [{ kind: 'ramp', toKph: opts.slowToKph, mps2: 3 }, { kind: 'cruise', seconds: 120, kph: opts.slowToKph }] : [];
  // Slowing down first: end the cruise early enough that the car is at the slow speed when it reaches the bend.
  if (slow.length) {
    for (; cruiseS > 0; cruiseS--) {
      const p = synthesize({ path, startAt: T0, phases: [ramp, { kind: 'cruise', seconds: cruiseS, kph: cruiseKph }, ...slow] });
      const i = p.along.findIndex((m) => m >= 2000 - 5);
      if (i >= 0 && (p.locations[i]!.speed ?? 0) <= opts.slowToKph! / 3.6 + 1e-6) {
        const tail = synthesize({ path, startAt: T0, phases: [ramp, { kind: 'cruise', seconds: cruiseS, kph: cruiseKph }, slow[0]!] });
        const slowS = i - (tail.locations.length - 1);
        return synthesize({
          path,
          startAt: T0,
          phases: [ramp, { kind: 'cruise', seconds: cruiseS, kph: cruiseKph }, slow[0]!, { kind: 'cruise', seconds: Math.max(0, slowS), kph: opts.slowToKph! }, ...after],
          jitterM: opts.jitterM,
        }).locations;
      }
    }
  }
  return synthesize({
    path,
    startAt: T0,
    phases: [ramp, { kind: 'cruise', seconds: cruiseS, kph: cruiseKph }, ...after],
    jitterM: opts.jitterM,
  }).locations;
}

describe('road departure: never on ordinary driving', () => {
  it('existing replay drives (highway with exits, hard brake, speeding, sharp turn, walk)', () => {
    for (const d of [highwayDrive(), hardBrakeDrive(), speedingDrive(), sharpTurnDrive(), walk()]) expect(run(d.locations)).toEqual([]);
  });
  it('exit ramp at 90 km/h braking normally to a stop sign', () => {
    expect(run(bend(90, 25, [{ kind: 'ramp', toKph: 0, mps2: 2.5 }, { kind: 'stop', seconds: 60 }]))).toEqual([]);
  });
  it('turn into a parking lot after slowing down (60 → 20 km/h, 90°, parks)', () => {
    expect(run(bend(60, 90, [{ kind: 'ramp', toKph: 0, mps2: 3 }, { kind: 'stop', seconds: 120 }], { slowToKph: 20 }))).toEqual([]);
  });
  it('a brisk turn-in at 30 km/h from a 70 km/h road, then parking', () => {
    expect(run(bend(70, 60, [{ kind: 'ramp', toKph: 0, mps2: 4 }, { kind: 'stop', seconds: 120 }], { slowToKph: 30 }))).toEqual([]);
  });
  it('swerving round an obstacle at 70 km/h and driving on', () => {
    expect(run(bend(70, 25, [{ kind: 'cruise', seconds: 60, kph: 70 }]))).toEqual([]);
  });
  it('firm braking for a light or a queue just past a bend (review cases), at 1 s and 2 s fix spacing', () => {
    for (const everyS of [1, 2]) {
      expect(run(bend(70, 25, [{ kind: 'ramp', toKph: 0, mps2: 4 }, { kind: 'stop', seconds: 40 }], { everyS }))).toEqual([]);
      expect(run(bend(60, 30, [{ kind: 'ramp', toKph: 0, mps2: 4 }, { kind: 'stop', seconds: 40 }], { everyS }))).toEqual([]);
      expect(run(bend(60, 30, [{ kind: 'ramp', toKph: 0, mps2: 3.5 }, { kind: 'stop', seconds: 40 }], { everyS }))).toEqual([]);
      expect(run(bend(90, 25, [{ kind: 'ramp', toKph: 0, mps2: 4.5 }, { kind: 'stop', seconds: 40 }], { everyS }))).toEqual([]);
    }
  });
  it('a hard stop at a light with no swerve', () => {
    expect(run(bend(80, 0, [{ kind: 'ramp', toKph: 0, mps2: 6 }, { kind: 'stop', seconds: 90 }]))).toEqual([]);
  });
  it('poor fixes (urban canyon) never count', () => {
    const loc = bend(80, 30, [{ kind: 'ramp', toKph: 0, mps2: 6 }, { kind: 'stop', seconds: 60 }]).map((l) => ({ ...l, accuracy: 35 }));
    expect(run(loc)).toEqual([]);
  });
});

describe('road departure: one or two bad fixes after a real bend never fire (D129 review)', () => {
  /** Index of the first fix whose course is off the eastbound cruise by ≥ 20° (where the swerve starts). */
  const swerveAt = (l: LocationSample[]) => l.findIndex((f) => f.heading !== null && Math.abs(f.heading - 90) >= 20);
  const back = (f: LocationSample, m: number): LocationSample => ({ ...f, lng: f.lng - m / (111_320 * Math.cos((f.lat * Math.PI) / 180)) });
  it('speed 0 at the true position, or a few metres short, with 3 m jitter, at 55-100 km/h, 1 s and 2 s', () => {
    for (const kph of [55, 60, 80, 100])
      for (const everyS of [1, 2])
        for (const shortM of [0, 3, 6]) {
          const l = bend(kph, 25, [{ kind: 'cruise', seconds: 60, kph }], { jitterM: 3, everyS });
          const i = swerveAt(l) + 1;
          expect(run(l.map((f, k) => (k === i ? { ...back(f, shortM), speed: 0 } : f)))).toEqual([]);
          expect(run(l.map((f, k) => (k === i ? { ...f, speed: kph / 7.2 } : k === i + 1 ? { ...back(f, shortM), speed: 0 } : f)))).toEqual([]);
        }
  });
  it('a held position with a fresh timestamp and speed 0', () => {
    for (const kph of [55, 80, 100])
      for (const everyS of [1, 2]) {
        const l = bend(kph, 25, [{ kind: 'cruise', seconds: 60, kph }], { everyS });
        const i = swerveAt(l) + 1;
        expect(run(l.map((f, k) => (k === i ? { ...l[i - 1]!, t: f.t, speed: 0 } : f)))).toEqual([]);
      }
  });
  it('out-of-order and repeated fixes are ignored', () => {
    const l = bend(80, 25, [{ kind: 'cruise', seconds: 60, kph: 80 }]);
    const i = swerveAt(l) + 1;
    const stale = { ...l[i - 3]!, speed: 0 };
    expect(run([...l.slice(0, i), stale, { ...l[i - 1]!, speed: 0 }, ...l.slice(i)])).toEqual([]);
  });
});

describe('road departure: fires on leaving the road', () => {
  it('veers 30° off at 80 km/h into the ditch and stays', () => {
    const out = run(bend(80, 30, [{ kind: 'ramp', toKph: 0, mps2: 6 }, { kind: 'stop', seconds: 60 }]));
    expect(out).toHaveLength(1);
  });
  it('drifts off at 100 km/h with 2 m GPS jitter', () => {
    const out = run(bend(100, 22, [{ kind: 'ramp', toKph: 0, mps2: 7 }, { kind: 'stop', seconds: 60 }], { jitterM: 2 }));
    expect(out).toHaveLength(1);
  });
  it('at the 2 s fix spacing of the driving request', () => {
    expect(run(bend(80, 30, [{ kind: 'ramp', toKph: 0, mps2: 7 }, { kind: 'stop', seconds: 20 }], { everyS: 2 }))).toHaveLength(1);
  });
  it('fires at the stop itself: a car at rest sends no more fixes, and the check-in judges whether it stays', () => {
    expect(run(bend(80, 30, [{ kind: 'ramp', toKph: 0, mps2: 6 }, { kind: 'stop', seconds: 1 }]))).toHaveLength(1);
  });
});
