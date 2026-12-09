import { describe, expect, it } from 'vitest';
import { batteryChanged } from '../src/presence';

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
