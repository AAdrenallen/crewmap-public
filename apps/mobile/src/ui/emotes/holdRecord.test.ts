import { describe, expect, it, vi } from 'vitest';
import { createHold } from './holdRecord';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('hold-to-record', () => {
  it('stops on release', async () => {
    const stop = vi.fn();
    const h = createHold(stop, (f) => f());
    h.press();
    h.started();
    expect(stop).not.toHaveBeenCalled();
    h.release();
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('stops a recording that starts after the button was already released (permission dialog)', async () => {
    const stop = vi.fn();
    const deferred: (() => void)[] = [];
    const h = createHold(stop, (f) => deferred.push(f));
    h.press();
    h.release();
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    h.started();
    expect(deferred).toHaveLength(1);
    deferred[0]!();
    await flush();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('swallows a failing stop', async () => {
    const h = createHold(() => Promise.reject(new Error('busy')), (f) => f());
    h.release();
    h.started();
    await flush();
  });
});
