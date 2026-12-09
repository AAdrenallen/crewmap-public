import { describe, expect, it } from 'vitest';
import type { LocationSample } from '@crewmap/shared/driving';
import type { StopContext } from '@crewmap/shared/safety';
import { hardBrakeDrive, highwayDrive, sharpTurnDrive, speedingDrive, straight, T0 } from '../src/fixtures';
import { runCheckIn } from '../src/runCheckIn';
import { synthesize, type Phase, type SynthDrive } from '../src/synth';

/**
 * D129: road departure end to end — GPS detector → check-in monitor → crew alert, as tracking.ts wires them.
 * The guarantee: ordinary driving and GPS glitches never ask the driver or tell the crew anything the plain check-in
 * (D66) would not; a real departure where the car stays asks after 90 s and tells the crew only if unanswered.
 */

/** Route 117 through the La Vérendrye reserve: nothing around, so no stop exclusion hides a mistake. */
const PATH = straight({ lat: 47.05, lng: -76.95 }, 10, 15_000);
const nothingAround: StopContext = {
  places: [],
  navDest: null,
  knownStopS: null,
  okBefore: false,
  trafficNearby: false,
  poisNearby: 0,
  surroundings: { buildings: 0, residential: false, restStop: false },
};
const drive = (phases: Phase[], dt = 1): SynthDrive => synthesize({ path: PATH, phases, startAt: T0, dt });
const kinds = (r: { actions: { kind: string }[] }) => r.actions.map((a) => a.kind);

/** The same drive with fix `i` replaced (a glitch); later fixes untouched. */
function glitch(d: SynthDrive, at: number[], f: (l: LocationSample, k: number) => LocationSample): SynthDrive {
  const locations = d.locations.map((l, i) => (at.includes(i) ? f(l, at.indexOf(i)) : l));
  return { ...d, locations };
}
const sideways = (l: LocationSample, m: number): LocationSample => ({ ...l, lng: l.lng + m / (111_320 * Math.cos((l.lat * Math.PI) / 180)) });

/** Departure wiring changes nothing, and nothing fires: same actions as the plain check-in. */
function expectSilent(d: SynthDrive): void {
  const withDep = runCheckIn(d, nothingAround, { departure: true });
  const plain = runCheckIn(d, nothingAround);
  expect(withDep.departures).toEqual([]);
  expect(kinds(withDep)).toEqual(kinds(plain));
}

const cruise80: Phase[] = [{ kind: 'ramp', toKph: 80, mps2: 2 }, { kind: 'cruise', seconds: 240, kph: 80 }];

describe('road departure chain: ordinary driving and glitches stay silent', () => {
  it('the replay drives (highway exits, hard brake, speeding, sharp turn)', () => {
    for (const d of [highwayDrive(), hardBrakeDrive(), speedingDrive(), sharpTurnDrive()]) {
      expect(runCheckIn(d, nothingAround, { departure: true }).departures).toEqual([]);
    }
  });
  it('a lone speed-0 fix at 80 km/h on a straight road (no swerve)', () => {
    const d = drive(cruise80);
    expectSilent(glitch(d, [120], (l) => ({ ...l, speed: 0 })));
    expectSilent(glitch(d, [120, 121], (l) => ({ ...l, speed: 0 })));
  });
  it('a wild course on one fix, then speed 0 on the next ones while the car keeps going', () => {
    for (const dt of [1, 2]) {
      const d = drive(cruise80, dt);
      const i = Math.round(120 / dt);
      expectSilent(glitch(d, [i], (l) => ({ ...l, heading: (l.heading ?? 10) + 60 })));
      expectSilent(glitch(d, [i, i + 1], (l, k) => (k === 0 ? { ...l, heading: (l.heading ?? 10) + 60 } : { ...l, speed: 0 })));
      expectSilent(glitch(d, [i, i + 1, i + 2], (l, k) => (k === 0 ? { ...l, heading: (l.heading ?? 10) + 45 } : { ...l, speed: k === 1 ? 8 : 0 })));
    }
  });
  it('a sideways GPS jump with a turned course and no speed', () => {
    const d = drive(cruise80);
    expectSilent(glitch(d, [120], (l) => ({ ...sideways(l, 40), heading: (l.heading ?? 10) + 70, speed: 0, accuracy: 15 })));
    expectSilent(glitch(d, [120, 121], (l, k) => (k === 0 ? { ...sideways(l, 25), heading: (l.heading ?? 10) + 50 } : { ...sideways(l, 25), speed: 0 })));
  });
  it('a tunnel: fixes stop at speed and resume at a toll booth', () => {
    const d = drive([...cruise80, { kind: 'ramp', toKph: 0, mps2: 2.5 }, { kind: 'stop', seconds: 60 }]);
    expectSilent({ ...d, locations: d.locations.filter((_, i) => i < 150 || i > 200) });
  });
  it('a hard stop for a deer with a swerve, then driving on: no question', () => {
    const d = drive([...cruise80, { kind: 'ramp', toKph: 0, mps2: 7 }, { kind: 'stop', seconds: 20 }, { kind: 'ramp', toKph: 70, mps2: 2 }, { kind: 'cruise', seconds: 120, kph: 70 }]);
    const stopAt = d.locations.findIndex((l, i) => i > 200 && (l.speed ?? 9) < 13);
    // The swerve: course 30° off from just before the braking.
    const r = runCheckIn(glitch(d, [stopAt - 1, stopAt], (l) => ({ ...l, heading: (l.heading ?? 10) + 30 })), nothingAround, { departure: true });
    // The detector may fire (a real swerve and an abrupt stop); the check-in ends when the car drives on.
    expect(r.departures.length).toBeLessThanOrEqual(1);
    expect(r.actions).toEqual([]);
  });
});

describe('road departure chain: a real departure', () => {
  /** 80 km/h, veers 30° off (course turns, positions follow), stops abruptly in the ditch and stays. */
  function ditch(stayS: number): SynthDrive {
    const leg1 = straight({ lat: 47.05, lng: -76.95 }, 10, 3000, 25);
    const leg2 = straight(leg1[leg1.length - 1]!, 40, 500, 25).slice(1);
    const probe = synthesize({ path: [...leg1, ...leg2], startAt: T0, phases: [{ kind: 'ramp', toKph: 80, mps2: 2 }, { kind: 'cruise', seconds: 600, kph: 80 }] });
    const atBend = probe.along.findIndex((m) => m >= 3000 - 5);
    const rampS = probe.locations.findIndex((l) => (l.speed ?? 0) >= 80 / 3.6 - 1e-6);
    return synthesize({
      path: [...leg1, ...leg2],
      startAt: T0,
      phases: [{ kind: 'ramp', toKph: 80, mps2: 2 }, { kind: 'cruise', seconds: atBend - rampS, kph: 80 }, { kind: 'ramp', toKph: 0, mps2: 7 }, { kind: 'stop', seconds: stayS }],
    });
  }
  it('asks after 90 s, tells the crew only when unanswered, never as a crash', () => {
    const r = runCheckIn(ditch(10 * 60), nothingAround, { departure: true });
    expect(r.departures).toHaveLength(1);
    expect(kinds(r)).toEqual(['ask', 'alert']);
    const ask = r.actions[0]!;
    expect(ask.kind === 'ask' && ask.stop.departure && !ask.stop.crash).toBe(true);
    expect(ask.t - r.departures[0]!).toBeLessThanOrEqual(100_000);
  });
  it('answered: the crew hears nothing', () => {
    const d = ditch(10 * 60);
    const r = runCheckIn(d, nothingAround, { departure: true, answerAt: r0(d) + 120_000 });
    expect(kinds(r)).toEqual(['ask', 'dismiss']);
  });
  it('drives out of the ditch within a minute: nothing at all', () => {
    const d = ditch(45);
    const more = synthesize({ path: straight(d.locations[d.locations.length - 1]!, 40, 3000), startAt: d.locations[d.locations.length - 1]!.t + 1000, phases: [{ kind: 'ramp', toKph: 50, mps2: 2 }, { kind: 'cruise', seconds: 60, kph: 50 }] });
    const r = runCheckIn({ ...d, locations: [...d.locations, ...more.locations], activities: d.activities, limits: [] }, nothingAround, { departure: true });
    expect(r.departures).toHaveLength(1);
    expect(r.actions).toEqual([]);
  });
});

const r0 = (d: SynthDrive) => d.locations.find((l, i) => i > 10 && (l.speed ?? 1) === 0)!.t;
