import { describe, expect, it } from 'vitest';
import { alertBurstMs, atHomePlace, carriedBy, IDLE_CADENCE as I, idleEveryMs, keepTrailPoint, markerState, MARKER_LOW_BAT_PCT, pickWakeFix, PRESENCE_STALE_MS, PRESENCE_CADENCE as C, presenceEveryMs, stationaryHold, staySince, togetherFreshAt } from '../src/location/presenceCadence';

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
    expect(alertBurstMs('offRoad')).toBe(C.swerveBurstMs);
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

describe('markerState (D146)', () => {
  const now = 50 * 3600_000;
  const base = { spd: 0, bat: 80, chg: false };
  it('is live while fresh, counting a later still check-in', () => {
    expect(markerState({ ...base, t: now - 60_000 }, now)).toEqual({ stale: false, since: null, old: false, lowBat: false });
    expect(markerState({ ...base, t: now - 3600_000, seen: now - 60_000, receivedAt: now }, now).stale).toBe(false);
  });
  it('fades a quiet friend after the stale time and says since when', () => {
    const t = now - PRESENCE_STALE_MS - 1;
    expect(markerState({ ...base, spd: 4, t }, now)).toEqual({ stale: true, since: t, old: false, lowBat: false });
    expect(markerState({ ...base, spd: 4, t: now - 13 * 3600_000 }, now).old).toBe(true);
  });
  it('does not fade a friend in a stay (idle phones check in rarely)', () => {
    const s = markerState({ ...base, t: now - 40 * 60_000, stayFrom: now - 2 * 3600_000 }, now);
    expect(s).toEqual({ stale: false, since: now - 2 * 3600_000, old: false, lowBat: false });
  });
  it('flags low battery below the threshold, never while charging or unknown', () => {
    expect(markerState({ ...base, t: now, bat: MARKER_LOW_BAT_PCT - 1 }, now).lowBat).toBe(true);
    expect(markerState({ ...base, t: now, bat: MARKER_LOW_BAT_PCT }, now).lowBat).toBe(false);
    expect(markerState({ ...base, t: now, bat: 4, chg: true }, now).lowBat).toBe(false);
    expect(markerState({ ...base, t: now, bat: null }, now).lowBat).toBe(false);
  });
});

describe('idle cadence (D128)', () => {
  it('charging often, carried rarely, home rarely, away by battery', () => {
    const at = (o: Partial<Parameters<typeof idleEveryMs>[0]>) => idleEveryMs({ charging: false, batteryPct: 80, atHome: false, carried: false, ...o });
    expect(at({ charging: true, atHome: true })).toBe(I.chargingMs);
    expect(at({ carried: true })).toBe(I.carriedMs);
    expect(at({ atHome: true })).toBe(I.homeMs);
    expect(at({})).toBe(I.awayHighMs);
    expect(at({ batteryPct: 30 })).toBe(I.awayMidMs);
    expect(at({ batteryPct: 20 })).toBe(I.awayLowMs);
    expect(at({ batteryPct: null })).toBe(I.awayMidMs);
    expect(I.awayHighMs).toBeLessThan(I.homeMs);
  });
  it('home places: own or a crewmate\'s home / home2 within radius + margin, never other types', () => {
    const home = { ...base, type: 'home', radiusM: 80 };
    expect(atHomePlace({ lat: north(150), lng: base.lng }, [home])).toBe(true);
    expect(atHomePlace({ lat: north(250), lng: base.lng }, [home])).toBe(false);
    expect(atHomePlace(base, [{ ...home, type: 'home2' }])).toBe(true);
    expect(atHomePlace(base, [{ ...home, type: 'work' }])).toBe(false);
  });
});

describe('carriedBy (still together)', () => {
  const now = 10_000_000;
  const me: { id: string; lat: number; lng: number; acc: number; bat: number | null; chg: boolean } = { id: 'b', lat: base.lat, lng: base.lng, acc: 15, bat: 40, chg: false };
  const peer = (o: Partial<typeof me & { freshAt: number; still: boolean }>) => ({ ...me, id: 'a', bat: 80, freshAt: now - 60_000, still: true, ...o });
  it('the phone with more battery (or a charger) carries; both agree', () => {
    expect(carriedBy(me, [peer({})], now)).toBe('a');
    const a = peer({});
    expect(carriedBy(a, [{ ...me, freshAt: now, still: true }], now)).toBeNull();
    expect(carriedBy({ ...me, bat: 90 }, [peer({ bat: 10, chg: true })], now)).toBe('a');
  });
  it('a near tie goes to the lower device id, the same answer on both phones', () => {
    expect(carriedBy(me, [peer({ bat: 42 })], now)).toBe('a');
    expect(carriedBy({ ...me, id: 'a', bat: 42 }, [{ ...me, id: 'b', freshAt: now, still: true }], now)).toBeNull();
  });
  it('never when apart, moving, stale, vague or with battery hidden', () => {
    expect(carriedBy(me, [peer({ lat: north(80) })], now)).toBeNull();
    expect(carriedBy(me, [peer({ still: false })], now)).toBeNull();
    expect(carriedBy(me, [peer({ freshAt: now - I.togetherFreshMs - 1 })], now)).toBeNull();
    expect(carriedBy(me, [peer({ acc: 120 })], now)).toBeNull();
    expect(carriedBy(me, [peer({ bat: null })], now)).toBeNull();
    expect(carriedBy({ ...me, bat: null }, [peer({})], now)).toBeNull();
  });
});

describe('togetherFreshAt (receiver)', () => {
  const p = { lat: base.lat, lng: base.lng, acc: 15, spd: 0, freshAt: 1000 };
  it('takes the newer check-in of a still crewmate beside them', () => {
    expect(togetherFreshAt(p, [{ ...p, id: 'x', freshAt: 9000 }], 10_000)).toEqual({ freshAt: 9000, by: 'x' });
  });
  it('ignores crewmates apart, moving, vague, or older; and a moving friend', () => {
    expect(togetherFreshAt(p, [{ ...p, id: 'x', lat: north(80), freshAt: 9000 }], 10_000).by).toBeNull();
    expect(togetherFreshAt(p, [{ ...p, id: 'x', spd: 5, freshAt: 9000 }], 10_000).by).toBeNull();
    expect(togetherFreshAt(p, [{ ...p, id: 'x', acc: 200, freshAt: 9000 }], 10_000).by).toBeNull();
    expect(togetherFreshAt(p, [{ ...p, id: 'x', freshAt: 500 }], 10_000).by).toBeNull();
    expect(togetherFreshAt({ ...p, spd: 8 }, [{ ...p, id: 'x', freshAt: 9000 }], 10_000).by).toBeNull();
    expect(togetherFreshAt({ ...p, freshAt: 0 }, [{ ...p, id: 'x', freshAt: 3 * 3600_000 }], 3 * 3600_000).by).toBeNull();
  });
});
