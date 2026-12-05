import { describe, expect, it } from 'vitest';
import { CrashAlert } from '@crewmap/shared/safety';
import { hardBrakeDrive, T0, walk } from '../src/fixtures';
import { runDrive } from '../src/runDrive';
import { imuWithSpike } from '../src/synth';

/** D77: everyday jolts must never open the opt-in crash countdown. A crash event is what starts it (sosCrashSpike). */
function countdowns(spikeAt: number, mps2: number, drive = hardBrakeDrive()): number {
  const r = runDrive(drive, { imu: imuWithSpike(T0, T0 + 400_000, spikeAt, mps2) });
  const alert = new CrashAlert();
  let started = 0;
  for (const e of r.trips.flatMap((t) => t.events).filter((x) => x.kind === 'crash')) {
    if (alert.spike(e.t, { optedIn: true })) started++;
  }
  return started;
}

describe('D77 crash countdown false positives', () => {
  const d = hardBrakeDrive();
  const lastMoving = d.locations.findLast((l) => (l.speed ?? 0) >= 5)!.t;

  it('pothole at cruising speed (car keeps going)', () => {
    expect(countdowns(T0 + 125_000, 45)).toBe(0);
  });
  it('speed bump below the minimum speed', () => {
    const slow = d.locations.find((l) => (l.speed ?? 0) > 1.5 && (l.speed ?? 0) < 5)!.t;
    expect(countdowns(slow, 45)).toBe(0);
  });
  it('phone dropped in the cup holder mid-drive', () => {
    expect(countdowns(T0 + 200_000, 60)).toBe(0);
  });
  it('door slam while parked and a walk', () => {
    expect(countdowns(T0 + 5_000, 60, walk())).toBe(0);
  });
  it('a jolt under the 4 g threshold right before a normal stop', () => {
    expect(countdowns(lastMoving, 30)).toBe(0);
  });
  it('a pothole followed by a normal stop at a light is not a crash', () => {
    expect(countdowns(lastMoving - 10_000, 45)).toBe(0);
  });
});
