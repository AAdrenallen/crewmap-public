import { afterEach, describe, expect, it, vi } from 'vitest';
import { pace, paceDelay } from './replayClock';

describe('replay pacing', () => {
  afterEach(() => vi.useRealTimers());

  it('waits for the scaled replay offset and never goes negative', () => {
    expect(paceDelay(1000, 6000, 60, 1000)).toBe(100);
    expect(paceDelay(1000, 6000, 60, 1050)).toBe(50);
    expect(paceDelay(1000, 6000, 60, 5000)).toBe(0);
  });

  it('yields a macrotask even when the replay is behind schedule', async () => {
    vi.useFakeTimers();
    let done = false;
    void pace(0, 0, 60).then(() => {
      done = true;
    });
    // Microtasks alone must not resolve it: touches and renders get a turn first.
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});
