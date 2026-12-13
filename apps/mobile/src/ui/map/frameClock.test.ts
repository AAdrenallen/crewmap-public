import { describe, expect, it } from 'vitest';
import { FrameClock, markerTickMs, SLOT_MS } from './frameClock';

function fakeTimers() {
  let now = 1_000_003;
  const q: { at: number; fn: () => void; id: number }[] = [];
  let id = 0;
  return {
    t: {
      set: (fn: () => void, ms: number) => {
        q.push({ at: now + ms, fn, id: ++id });
        return id;
      },
      clear: (h: unknown) => {
        const i = q.findIndex((e) => e.id === h);
        if (i >= 0) q.splice(i, 1);
      },
      now: () => now,
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at);
        const e = q[0];
        if (!e || e.at > end) break;
        q.shift();
        now = e.at;
        e.fn();
      }
      now = end;
    },
    pending: () => q.length,
  };
}

describe('FrameClock', () => {
  it('runs jobs on shared wall-clock slots, at their own rates, and stops when idle', () => {
    const f = fakeTimers();
    const c = new FrameClock(f.t);
    const a: number[] = [];
    const b: number[] = [];
    c.start((n) => (a.push(n), 125));
    let left = 3;
    c.start((n) => (b.push(n), --left > 0 ? 250 : null));
    f.advance(1000);
    expect(a.every((n) => n % SLOT_MS === 0)).toBe(true);
    expect(b.every((n) => n % SLOT_MS === 0)).toBe(true);
    expect(b[0]).toBe(a[0]); // same pass
    expect(b).toHaveLength(3);
    expect(a.length).toBeGreaterThanOrEqual(7);
    expect(a.length).toBeLessThanOrEqual(9);
  });

  it('pauses with no timer and stops on unsubscribe', () => {
    const f = fakeTimers();
    const c = new FrameClock(f.t);
    let n = 0;
    const stop = c.start(() => (n++, 50));
    c.setPaused(true);
    expect(f.pending()).toBe(0);
    f.advance(500);
    expect(n).toBe(0);
    c.setPaused(false);
    f.advance(260);
    expect(n).toBeGreaterThan(0);
    stop();
    expect(f.pending()).toBe(0);
  });

  it('stays paused until every reason clears', () => {
    const f = fakeTimers();
    const c = new FrameClock(f.t);
    let n = 0;
    c.start(() => (n++, 125));
    c.pause('map', true);
    c.setPaused(true);
    c.setPaused(false);
    f.advance(500);
    expect(n).toBe(0);
    c.pause('map', false);
    f.advance(300);
    expect(n).toBeGreaterThan(0);
  });
});

describe('markerTickMs', () => {
  it('fast car up close ticks fast, walker or zoomed out ticks slowly', () => {
    expect(markerTickMs(30, 16, 45)).toBe(SLOT_MS);
    expect(markerTickMs(1.4, 15, 45)).toBe(1000);
    expect(markerTickMs(30, 11, 45)).toBeGreaterThan(500);
    expect(markerTickMs(0, 16, 45)).toBe(1000);
  });
});
