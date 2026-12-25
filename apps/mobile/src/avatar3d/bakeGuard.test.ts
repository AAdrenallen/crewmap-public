import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CARS, DEFAULT_CAR, type CarConfig } from '@crewmap/shared/avatar';
import { BakeBreaker, rideFallback, sheetFits, withLimit } from './bakeGuard';
import { cellFor, RIDE_COLS, SHEET_COLS } from './spriteFrame';

describe('rideFallback', () => {
  it('keeps a ride that has not failed', () => {
    const car: CarConfig = { model: 'rocket', color: '#E53935' };
    expect(rideFallback(car, new Set())).toBe(car);
  });
  it('falls back to the default model (keeping the colour) after a failure', () => {
    expect(rideFallback({ model: 'carpet', color: '#43A047' }, new Set(['carpet']))).toEqual({ model: DEFAULT_CAR.model, color: '#43A047' });
  });
  it('maps unknown ids to the default', () => {
    expect(rideFallback({ model: 'ufo' as CarConfig['model'], color: '#43A047' }, new Set()).model).toBe(DEFAULT_CAR.model);
  });
  it('never replaces the default itself', () => {
    expect(rideFallback(DEFAULT_CAR, new Set([DEFAULT_CAR.model]))).toBe(DEFAULT_CAR);
  });
  it('covers every ride id', () => {
    for (const m of CARS) expect(rideFallback({ model: m, color: '#E53935' }, new Set()).model).toBe(m);
  });
});

describe('sheetFits', () => {
  it('fits every sheet on a 4096 GPU at every density (walk 8x6, pose 8x16, ride 4x4, parked 8x2)', () => {
    for (const d of [1, 2, 2.625, 3, 3.5, 4]) {
      expect(sheetFits(SHEET_COLS, 6, cellFor('avatar', d), 2.25, 4096, 4096)).toBe(true);
      expect(sheetFits(SHEET_COLS, 16, cellFor('pose', d), 2.25, 4096, 4096)).toBe(true);
      expect(sheetFits(RIDE_COLS, 16 / RIDE_COLS, cellFor('ride', d), 2.25, 4096, 4096)).toBe(true);
      expect(sheetFits(SHEET_COLS, 2, cellFor('parked', d), 2.25, 4096, 4096)).toBe(true);
    }
  });
  it('rejects sheets exceeding a 2048 GPU limit', () => expect(sheetFits(8, 16, 224, 2, 2048, 8192)).toBe(false));
  it('rejects unknown limits', () => expect(sheetFits(1, 1, 224, 2, Number.NaN, 0)).toBe(false));
});

describe('withLimit', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  it('passes a result and an error through', async () => {
    await expect(withLimit(Promise.resolve(7), 'x')).resolves.toBe(7);
    await expect(withLimit(Promise.reject(new Error('boom')), 'x')).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('fails a step that never answers, so the next one in the queue runs', async () => {
    const first = withLimit(new Promise<number>(() => undefined), 'snapshot', undefined, 3);
    const next = first.then(() => 'ran', () => 'ran');
    await vi.advanceTimersByTimeAsync(3000);
    await expect(first).rejects.toThrow('snapshot timed out');
    await expect(next).resolves.toBe('ran');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('hands a late result over to be freed', async () => {
    let done: (v: string) => void = () => undefined;
    const late = vi.fn();
    const p = withLimit(new Promise<string>((r) => (done = r)), 'model', late, 2);
    const failed = expect(p).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(2000);
    await failed;
    done('model');
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveBeenCalledWith('model');
  });
});

describe('BakeBreaker', () => {
  it('opens after consecutive failures and resets on success', () => {
    const b = new BakeBreaker(2);
    b.fail();
    expect(b.open).toBe(false);
    b.ok();
    b.fail();
    b.fail();
    expect(b.open).toBe(true);
  });
});
