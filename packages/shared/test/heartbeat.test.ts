import { describe, expect, it } from 'vitest';
import { HEARTBEAT, HEARTBEAT_MIN_MS, HeartbeatPlan, isLowBattery, type HeartbeatInputs } from '../src/location/heartbeat';

const on: HeartbeatInputs = { enabled: true, batteryPct: 15, charging: false, powerSave: false };
const MIN = 60_000;

describe('HeartbeatPlan (D105)', () => {
  it('enters minimal at the threshold or in power-save; stays normal above it or when disabled', () => {
    const p = new HeartbeatPlan();
    expect(p.update({ ...on, batteryPct: 40 }, 0)).toBe('normal');
    expect(p.update({ ...on, batteryPct: 18 }, 0)).toBe('minimal');
    const q = new HeartbeatPlan();
    expect(q.update({ ...on, batteryPct: 60, powerSave: true }, 0)).toBe('minimal');
    expect(new HeartbeatPlan().update({ ...on, enabled: false }, 0)).toBe('normal');
  });

  it('enforces the 12 minute cadence', () => {
    const p = new HeartbeatPlan();
    p.update(on, 0);
    expect(HEARTBEAT_MIN_MS).toBe(12 * MIN);
    expect(p.due(11 * MIN)).toBe(false);
    expect(p.due(12 * MIN)).toBe(true);
    p.sent(12 * MIN);
    expect(p.due(23 * MIN)).toBe(false);
    expect(p.due(24 * MIN)).toBe(true);
  });

  it('a motion flip triggers one fix ping; repeats and rapid flaps do not', () => {
    const p = new HeartbeatPlan();
    p.update(on, 0);
    expect(p.trigger('motion', false, 2 * MIN)).toBe('none'); // first reading only seeds the state
    expect(p.trigger('motion', true, 3 * MIN)).toBe('fix');
    p.sent(3 * MIN);
    expect(p.trigger('motion', true, 4 * MIN)).toBe('none');
    expect(p.trigger('motion', false, 3 * MIN + 30_000)).toBe('none'); // inside the min gap
    expect(p.trigger('motion', true, 6 * MIN)).toBe('fix'); // a later real flip pings again
  });

  it('a Wi-Fi place match pings without a fix, once per new place', () => {
    const p = new HeartbeatPlan();
    p.update(on, 0);
    expect(p.trigger('wifi', 'home', 2 * MIN)).toBe('place');
    p.sent(2 * MIN);
    expect(p.trigger('wifi', 'home', 5 * MIN)).toBe('none');
    expect(p.trigger('wifi', null, 6 * MIN)).toBe('none');
    expect(p.trigger('wifi', 'home', 8 * MIN)).toBe('place');
  });

  it('does nothing in normal mode', () => {
    const p = new HeartbeatPlan();
    p.update({ ...on, batteryPct: 80 }, 0);
    expect(p.trigger('motion', true, 5 * MIN)).toBe('none');
    expect(p.due(60 * MIN)).toBe(false);
  });

  it('leaves minimal on charging, or above the hysteresis band, not between', () => {
    const p = new HeartbeatPlan();
    p.update(on, 0);
    expect(p.update({ ...on, batteryPct: HEARTBEAT.exitPct }, MIN)).toBe('minimal');
    expect(p.update({ ...on, batteryPct: HEARTBEAT.exitPct + 1 }, MIN)).toBe('normal');
    p.update(on, 2 * MIN);
    expect(p.update({ ...on, charging: true }, 3 * MIN)).toBe('normal');
    p.update(on, 4 * MIN);
    expect(p.update({ ...on, batteryPct: 90, powerSave: true }, 5 * MIN)).toBe('minimal');
  });

  it('receiver low-battery flag', () => {
    expect(isLowBattery(12, false)).toBe(true);
    expect(isLowBattery(12, true)).toBe(false);
    expect(isLowBattery(null, false)).toBe(false);
    expect(isLowBattery(60, false)).toBe(false);
  });
});
