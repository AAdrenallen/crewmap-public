import { describe, expect, it } from 'vitest';
import { CRASH_ALERT, CrashAlert } from '../src/safety';

const T0 = 1_780_000_000_000;
const END = CRASH_ALERT.countdownS * 1000;

describe('CrashAlert', () => {
  it('tunables are sane', () => {
    expect(CRASH_ALERT.countdownS).toBeGreaterThanOrEqual(15);
    expect(CRASH_ALERT.cooldownS).toBeGreaterThan(CRASH_ALERT.countdownS);
  });

  it('opted out (the default): a spike never counts down', () => {
    const c = new CrashAlert();
    expect(c.spike(T0, { optedIn: false })).toBe(false);
    expect(c.tick(T0 + END)).toBe(false);
  });

  it('expiry sends the SOS exactly once', () => {
    const c = new CrashAlert();
    expect(c.spike(T0, { optedIn: true })).toBe(true);
    expect(c.endsAt).toBe(T0 + END);
    expect(c.tick(T0 + END - 1)).toBe(false);
    expect(c.tick(T0 + END)).toBe(true);
    expect(c.tick(T0 + END + 1000)).toBe(false);
    expect(c.phase).toBe('idle');
  });

  it("I'm OK cancels; no SOS", () => {
    const c = new CrashAlert();
    c.spike(T0, { optedIn: true });
    c.cancel(T0 + 5000);
    expect(c.tick(T0 + END)).toBe(false);
  });

  it('no double trigger: running countdown, cooldown, active SOS', () => {
    const c = new CrashAlert();
    c.spike(T0, { optedIn: true });
    expect(c.spike(T0 + 1000, { optedIn: true })).toBe(false);
    c.cancel(T0 + 2000);
    expect(c.spike(T0 + 3000, { optedIn: true })).toBe(false);
    expect(c.spike(T0 + 2000 + CRASH_ALERT.cooldownS * 1000, { optedIn: true, sosActive: true })).toBe(false);
    expect(c.spike(T0 + 2000 + CRASH_ALERT.cooldownS * 1000, { optedIn: true })).toBe(true);
  });

  it('passenger: no countdown', () => {
    expect(new CrashAlert().spike(T0, { optedIn: true, passenger: true })).toBe(false);
  });
});
