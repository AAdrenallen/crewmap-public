import { describe, expect, it } from 'vitest';
import { DrivingPipeline, type Trip } from '@crewmap/shared/driving';
import { hardBrakeDrive, speedingDrive } from '@crewmap/replay/fixtures';
import type { SynthDrive } from '@crewmap/replay/synth';
import { ReplayTimeline } from './replayClock';

/**
 * Mirrors the app's dev replay path (devReplay → Tracking): fixes re-timed onto the replay timeline, paced on the wall
 * clock at `speedup`, closed with Tracking.finishReplay (still activity + tick in replay time).
 */
function harness() {
  const trips: Trip[] = [];
  let n = 0;
  const pipe = new DrivingPipeline({ newId: () => `trip-${++n}`, localHour: () => 14 });
  const tl = new ReplayTimeline();
  const finish = (atT: number) => {
    pipe.activity({ t: atT, activity: 'still', confidence: 100 });
    trips.push(...pipe.tick(atT));
  };
  /** Plays `d` starting at wall time `wall`; stops after `wallS` wall seconds when given (interrupted, like a Maestro flow moving on). */
  const play = (d: SynthDrive, wall: number, speedup: number, wallS = Infinity) => {
    const { now, closeAt } = tl.begin(wall);
    if (closeAt !== null) finish(closeAt);
    const t0 = d.locations[0]!.t;
    const acts = [...d.activities];
    for (let i = 0; i < d.locations.length; i++) {
      const l = d.locations[i]!;
      if ((l.t - t0) / speedup > wallS * 1000) return;
      while (acts.length && acts[0]!.t <= l.t) {
        const a = acts.shift()!;
        pipe.activity({ ...a, t: a.t - t0 + now });
      }
      const t = l.t - t0 + now;
      tl.fix(t);
      trips.push(...pipe.location({ ...l, t }, d.limits[i] ?? null));
    }
    finish(tl.end(d.locations[d.locations.length - 1]!.t - t0 + now));
  };
  return { trips, play };
}

describe('dev replay timeline', () => {
  it('a hard-brake replay started while a speeding replay is still running records its own trip with one hard brake', () => {
    const { trips, play } = harness();
    const wall = Date.UTC(2026, 10, 30, 15, 0, 0);
    // Flow 02 starts the speeding replay at 10× and moves on after ~25 s; flow 03 then starts hardBrake at 15×.
    play(speedingDrive(), wall, 10, 25);
    play(hardBrakeDrive(), wall + 25_000, 15);
    const last = trips.at(-1)!;
    const kinds = last.events.map((e) => e.kind);
    expect(kinds.filter((k) => k === 'hardBrake')).toHaveLength(1);
    // Flow 03 finds the row by testID `trip-event-${id}` matching /hardBrake/; the device run's trip row showed score 89.
    expect(last.events.find((e) => e.kind === 'hardBrake')!.id).toMatch(/hardBrake/);
    expect(last.score).toBe(89);
    expect(kinds).not.toContain('cornering');
    expect(kinds).not.toContain('speeding');
    // The interrupted speeding drive is closed as its own trip, not spliced onto the hard-brake one.
    expect(trips).toHaveLength(2);
  });

  it('back-to-back complete replays never overlap in replay time', () => {
    const tl = new ReplayTimeline();
    const a = tl.begin(1000);
    expect(a.closeAt).toBeNull();
    const closed = tl.end(a.now + 500_000);
    const b = tl.begin(2000);
    expect(b.closeAt).toBeNull();
    expect(b.now).toBeGreaterThan(closed);
  });
});
