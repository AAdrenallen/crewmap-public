import { describe, expect, it } from 'vitest';
import { WATCH_HOME, WatchHome } from './watchHome';

const home = { lat: 45.5, lng: -73.56 };
const at = (lat: number, lng: number, accuracy = 10) => ({ lat, lng, accuracy });
const MIN = 60_000;

describe('WatchHome', () => {
  it('asks at the deadline, then alerts after the grace period', () => {
    const w = new WatchHome();
    w.arm(0, 30);
    expect(w.tick(29 * MIN)).toEqual([]);
    expect(w.tick(30 * MIN)).toEqual([{ kind: 'ask', deadline: 30 * MIN }]);
    expect(w.tick(30 * MIN + 1000)).toEqual([]);
    const r = w.tick(30 * MIN + WATCH_HOME.graceS * 1000);
    expect(r).toEqual([{ kind: 'alert', deadline: 30 * MIN, askedAt: 30 * MIN }]);
    expect(w.dueAt()).toBeNull();
  });
  it('arriving home ends it quietly, or resolves after an alert', () => {
    const w = new WatchHome();
    w.arm(0, 15);
    expect(w.fix(at(45.6, -73.56), [home])).toEqual([]);
    expect(w.fix(at(45.5001, -73.56), [home])).toEqual([{ kind: 'end', why: 'arrived' }]);
    expect(w.snapshot().phase).toBe('none');
    w.arm(0, 15);
    w.tick(15 * MIN);
    w.tick(30 * MIN);
    expect(w.fix(at(45.5, -73.56), [home])).toEqual([{ kind: 'resolve', why: 'arrived' }]);
  });
  it('ignores poor fixes and idle state', () => {
    const w = new WatchHome();
    expect(w.fix(at(45.5, -73.56), [home])).toEqual([]);
    w.arm(0, 15);
    expect(w.fix(at(45.5, -73.56, 300), [home])).toEqual([]);
    expect(w.answer()).toEqual([{ kind: 'end', why: 'ok' }]);
    expect(w.cancel()).toEqual([]);
  });
  it('extends only while pending and clamps the deadline choice', () => {
    const w = new WatchHome();
    expect(w.extend(0)).toBe(false);
    w.arm(0, 5);
    expect(w.snapshot().deadline).toBe(15 * MIN);
    w.tick(15 * MIN);
    expect(w.extend(15 * MIN)).toBe(true);
    expect(w.snapshot()).toEqual({ phase: 'armed', deadline: 30 * MIN, askedAt: null });
    w.arm(0, 9999);
    expect(w.snapshot().deadline).toBe(180 * MIN);
    w.tick(180 * MIN);
    w.tick(200 * MIN);
    expect(w.extend(200 * MIN)).toBe(false);
  });
  it('restores each phase, keeping the ask time and resolving a restored alert', () => {
    const w = new WatchHome();
    w.restore(10 * MIN, null);
    expect(w.snapshot().phase).toBe('armed');
    w.restore(10 * MIN, 10 * MIN);
    expect(w.dueAt()).toBe(10 * MIN + WATCH_HOME.graceS * 1000);
    w.restore(10 * MIN, 10 * MIN, true);
    expect(w.snapshot().phase).toBe('alerted');
    expect(w.answer()).toEqual([{ kind: 'resolve', why: 'ok' }]);
  });
});
