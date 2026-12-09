import { describe, expect, it } from 'vitest';
import { alertBurstMs, keepTrailPoint, pickWakeFix, PRESENCE_CADENCE as C, presenceEveryMs, stationaryHold, staySince } from '../src/location/presenceCadence';

// Public landmark: Place des Arts, Montréal. 0.0001° latitude ≈ 11 m.
const base = { lat: 45.5081, lng: -73.5664, t: 1_000_000 };
const north = (m: number) => base.lat + m / 111_195;

describe('keepTrailPoint', () => {
  it('keeps the first point', () => {
    expect(keepTrailPoint(null, base)).toBe(true);
  });
  it('drops 1 Hz fixes that are close in time and space', () => {
    expect(keepTrailPoint(base, { ...base, lat: north(10), t: base.t + 1000 })).toBe(false);
  });
  it('keeps a point after the time gap or the distance', () => {
    expect(keepTrailPoint(base, { ...base, t: base.t + C.trailGapMs })).toBe(true);
    expect(keepTrailPoint(base, { ...base, lat: north(C.trailMoveM + 1), t: base.t + 1000 })).toBe(true);
  });
  it('a 10-minute 1 Hz drive keeps a bounded, spread-out trail', () => {
    let last: typeof base | null = null;
    const kept: (typeof base)[] = [];
    for (let s = 0; s < 600; s++) {
      const f = { lat: north(s * 14), lng: base.lng, t: base.t + s * 1000 };
      if (keepTrailPoint(last, f)) {
        kept.push(f);
        last = f;
      }
    }
    expect(kept.length).toBeGreaterThan(100);
    expect(kept.length).toBeLessThan(200);
    expect(kept[kept.length - 1]!.t - kept[0]!.t).toBeGreaterThan(590_000);
  });
});

describe('stationaryHold', () => {
  const last = { lat: base.lat, lng: base.lng };
  it('holds while stopped at a light, until the heartbeat is due', () => {
    expect(stationaryHold(last, { ...last, speed: 0.2 }, 5_000)).toBe(true);
    expect(stationaryHold(last, { ...last, speed: 0.2 }, C.holdEveryMs)).toBe(false);
  });
  it('never holds when moving, moved, or the speed is unknown', () => {
    expect(stationaryHold(last, { ...last, speed: 3 }, 5_000)).toBe(false);
    expect(stationaryHold(last, { lat: north(C.holdMoveM + 1), lng: base.lng, speed: 0.2 }, 5_000)).toBe(false);
    expect(stationaryHold(last, { ...last, speed: null }, 5_000)).toBe(false);
    expect(stationaryHold(null, { ...last, speed: 0 }, 5_000)).toBe(false);
  });
});

describe('alert burst', () => {
  it('crash bursts for minutes, a hard brake or swerve briefly, routine events not at all', () => {
    expect(alertBurstMs('crash')).toBe(C.crashBurstMs);
    expect(alertBurstMs('hardBrake')).toBe(C.swerveBurstMs);
    expect(alertBurstMs('cornering')).toBe(C.swerveBurstMs);
    expect(alertBurstMs('speeding')).toBe(0);
    expect(alertBurstMs('rapidAccel')).toBe(0);
  });
  it('uses the fast interval only while the burst runs', () => {
    expect(presenceEveryMs(15_000, 1000, 5000)).toBe(C.burstEveryMs);
    expect(presenceEveryMs(15_000, 5000, 5000)).toBe(15_000);
    expect(presenceEveryMs(2_000, 1000, 5000)).toBe(2_000);
  });
});

describe('pickWakeFix', () => {
  const now = base.t + 10 * 3600_000;
  const at = (agoMs: number, accuracy = 20) => ({ ...base, t: now - agoMs, accuracy });
  it('ignores a newer but km-wide cached fix (cell fix from another app)', () => {
    expect(pickWakeFix(at(20 * 60_000), at(60_000, 1500), now)).toEqual({ fix: at(20 * 60_000), active: false });
    expect(pickWakeFix(at(20 * 60_000, 400), at(60_000, 350), now).fix).toEqual(at(60_000, 350));
    expect(pickWakeFix(null, at(60_000, 1500), now)).toEqual({ fix: null, active: true });
  });
  it('prefers the newer of the stored and the free last-known fix', () => {
    expect(pickWakeFix(at(3 * 3600_000), at(5 * 60_000), now)).toEqual({ fix: at(5 * 60_000), active: false });
    expect(pickWakeFix(at(60_000), at(3 * 3600_000), now)).toEqual({ fix: at(60_000), active: false });
  });
  it('pays for an active coarse fix only when everything is over an hour old', () => {
    expect(pickWakeFix(at(2 * 3600_000), at(90 * 60_000), now).active).toBe(true);
    expect(pickWakeFix(at(2 * 3600_000), at(59 * 60_000), now).active).toBe(false);
    expect(pickWakeFix(null, null, now)).toEqual({ fix: null, active: true });
  });
});

describe('staySince', () => {
  const now = 50 * 3600_000;
  it('shows a stay of 10 min or more while updates are under 12 h old', () => {
    expect(staySince({ t: now - 3 * 3600_000, spd: 0, stayFrom: now - 5 * 3600_000 }, now)).toBe(now - 5 * 3600_000);
    expect(staySince({ t: now - 60_000, spd: null, stayFrom: now - 11 * 60_000 }, now)).toBe(now - 11 * 60_000);
  });
  it('hides it when moving, short, unknown or too old to be honest', () => {
    expect(staySince({ t: now, spd: 3, stayFrom: now - 3600_000 }, now)).toBeNull();
    expect(staySince({ t: now, spd: 0, stayFrom: now - 5 * 60_000 }, now)).toBeNull();
    expect(staySince({ t: now, spd: 0 }, now)).toBeNull();
    expect(staySince({ t: now - 13 * 3600_000, spd: 0, stayFrom: now - 20 * 3600_000 }, now)).toBeNull();
  });
});
