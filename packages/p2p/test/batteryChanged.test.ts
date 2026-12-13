import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LowBatLastKnownLatch, batteryChanged, type Presence } from '../src/presence';
import { DEFAULT_SHARING, coarsenForPolicy, mergePresence, stripPresence } from '../src/sharing';

const off = (level: number | null) => ({ level, charging: false });
const on = (level: number | null) => ({ level, charging: true });

describe('batteryChanged', () => {
  it('nothing to compare against yet', () => {
    expect(batteryChanged(null, off(70))).toBe(false);
  });
  it('ordinary drain rides the normal cadence (no early publish)', () => {
    expect(batteryChanged(off(68), off(66))).toBe(false);
    expect(batteryChanged(off(68), off(41))).toBe(false);
    expect(batteryChanged(off(22), off(21))).toBe(false);
  });
  it('charger plugged or unplugged publishes', () => {
    expect(batteryChanged(off(68), on(68))).toBe(true);
    expect(batteryChanged(on(90), off(90))).toBe(true);
  });
  it('a charging phone climbing never publishes on its own', () => {
    expect(batteryChanged(on(40), on(60))).toBe(false);
    expect(batteryChanged(on(4), on(30))).toBe(false);
  });
  it('falling through 20 / 10 / 5 % publishes once per line', () => {
    expect(batteryChanged(off(21), off(20))).toBe(true);
    expect(batteryChanged(off(20), off(19))).toBe(false);
    expect(batteryChanged(off(12), off(9))).toBe(true);
    expect(batteryChanged(off(6), off(5))).toBe(true);
    expect(batteryChanged(off(30), off(4))).toBe(true);
  });
  it('a level appearing after an unknown one publishes; disappearing does not', () => {
    expect(batteryChanged(off(null), off(68))).toBe(true);
    expect(batteryChanged(off(68), off(null))).toBe(false);
  });
});

describe('D134 LowBatLastKnownLatch & policy/merge invariants', () => {
  it('fires once when dropping < 5% unplugged, never while charging, re-arms on charging or >= 10%', () => {
    const l = new LowBatLastKnownLatch();
    expect(l.update(off(10))).toBe(false);
    expect(l.update(off(5))).toBe(false);
    expect(l.update(off(4))).toBe(true);
    expect(l.update(off(3))).toBe(false);
    expect(l.update(off(8))).toBe(false);
    expect(l.update(off(4))).toBe(false); // still below 10% rearm
    expect(l.update(on(4))).toBe(false); // charging re-arms
    expect(l.update(off(4))).toBe(true);
  });

  it('property (seed 20261212): never fires while charging, >= 5%, or null/NaN; never double-fires without re-arm', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            level: fc.option(fc.double({ min: -5, max: 100, noNaN: false }), { nil: null }),
            charging: fc.boolean(),
          }),
          { minLength: 1, maxLength: 40 },
        ),
        (steps) => {
          const l = new LowBatLastKnownLatch();
          let armed = true;
          for (const s of steps) {
            const fired = l.update(s);
            if (fired) {
              expect(s.charging).toBe(false);
              expect(s.level !== null && Number.isFinite(s.level) && s.level < 5).toBe(true);
              expect(armed).toBe(true);
              armed = false;
            }
            if (s.charging || (s.level !== null && Number.isFinite(s.level) && s.level >= 10)) armed = true;
          }
        },
      ),
      { seed: 20261212, numRuns: 400 },
    );
  });

  it('stripPresence, coarsenForPolicy, and mergePresence enforce lowBatLastKnown policy & clearing rules', () => {
    const base: Presence = {
      lat: 45.5,
      lng: -73.56,
      acc: 8,
      spd: 0,
      hdg: 0,
      act: 'still',
      bat: 3,
      chg: false,
      t: 1000,
      prec: 'p',
      lowBatLastKnown: true,
    };
    expect(stripPresence(base, { ...DEFAULT_SHARING, battery: false }).lowBatLastKnown).toBeUndefined();
    expect(coarsenForPolicy(base, { ...DEFAULT_SHARING, location: 'approx' })?.lowBatLastKnown).toBeUndefined();
    // Newer charging update clears lowBatLastKnown on merge.
    const chargingUpdate: Presence = { ...base, t: 2000, bat: 4, chg: true, lowBatLastKnown: undefined };
    expect(mergePresence(base, chargingUpdate)?.lowBatLastKnown).toBeUndefined();
    // Newer precise < 5% lowBatLastKnown stays set.
    expect(mergePresence({ ...base, t: 500, bat: 12, lowBatLastKnown: undefined }, base)?.lowBatLastKnown).toBe(true);
  });
});
