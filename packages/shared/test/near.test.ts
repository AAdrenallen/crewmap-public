import { describe, expect, it } from 'vitest';
import { NEAR_ALERT, NearWatch, nearCrewmate, parseEtaShare } from '../src/companions';

describe('nearCrewmate', () => {
  const dest = { lat: 48.8584, lng: 2.2945 };
  it('picks the nearest friend within the radius', () => {
    const f = { a: { lat: 48.8586, lng: 2.2945 }, b: { lat: 48.8585, lng: 2.2945 }, c: { lat: 48.9, lng: 2.3 } };
    expect(nearCrewmate(dest, f)).toBe('b');
  });
  it('none beyond the radius', () => {
    expect(nearCrewmate(dest, { c: { lat: 48.9, lng: 2.3 }, d: null })).toBeNull();
  });
});

describe('NearWatch', () => {
  const run = (w: NearWatch, samples: [number, number][]) => samples.map(([s, t]) => w.update(s, t));
  it('fires 10 then 5 once each, after the confirm time', () => {
    const w = new NearWatch();
    const c = NEAR_ALERT.confirmMs;
    const out = run(w, [[900, 0], [599, 1000], [590, 1000 + c], [585, 2000 + c], [299, 3000 + c], [290, 3000 + 2 * c], [280, 4000 + 2 * c]]);
    expect(out).toEqual([null, null, 10, null, null, 5, null]);
  });
  it('a jittery dip that recovers does not fire, and does not double-send', () => {
    const w = new NearWatch();
    const c = NEAR_ALERT.confirmMs;
    const out = run(w, [[700, 0], [590, 1000], [700, 5000], [590, 6000], [590, 6000 + c], [595, 7000 + c], [590, 8000 + c + c]]);
    expect(out).toEqual([null, null, null, null, 10, null, null]);
  });
  it('already inside a threshold when armed never fires it', () => {
    const w = new NearWatch();
    const c = NEAR_ALERT.confirmMs;
    expect(run(w, [[500, 0], [490, c + 1], [250, 2 * c], [240, 4 * c]])).toEqual([null, null, null, 5]);
  });
  it('crossing both at once announces only the smaller', () => {
    const w = new NearWatch();
    const c = NEAR_ALERT.confirmMs;
    expect(run(w, [[900, 0], [200, 1000], [190, 1000 + c], [180, 2000 + c]])).toEqual([null, null, 5, null]);
  });
});

describe('eta-share near field', () => {
  const base = { v: 1, sid: 's', dest: 'd', eta: 1, t: 1 };
  it('parses and stays optional', () => {
    expect(parseEtaShare({ ...base, near: 5 })?.near).toBe(5);
    expect(parseEtaShare(base)?.near).toBeUndefined();
    expect(parseEtaShare({ ...base, near: 'x' })?.near).toBeUndefined();
  });
});

import { ETA_SLIP, SlipWatch } from '../src/companions';
describe('SlipWatch', () => {
  const m = 60_000;
  const c = ETA_SLIP.confirmMs;
  it('fires after a sustained 10 min slip, then needs another full step', () => {
    const w = new SlipWatch();
    const t0 = 1_000_000;
    expect(w.update(t0, 0)).toBeNull();
    expect(w.update(t0 + 12 * m, 1000)).toBeNull();
    expect(w.update(t0 + 12 * m, 1000 + c)).toEqual({ lateMin: 12, eta: t0 + 12 * m });
    expect(w.update(t0 + 18 * m, 2000 + c)).toBeNull();
    expect(w.update(t0 + 23 * m, 3000 + c)).toBeNull();
    expect(w.update(t0 + 23 * m, 3000 + 2 * c)).toEqual({ lateMin: 11, eta: t0 + 23 * m });
  });
  it('a jittery slip that recovers never fires', () => {
    const w = new SlipWatch();
    w.update(0, 0);
    expect(w.update(11 * m, 1000)).toBeNull();
    expect(w.update(3 * m, 5000)).toBeNull();
    expect(w.update(11 * m, 6000)).toBeNull();
    expect(w.update(11 * m, 6000 + c - 1)).toBeNull();
  });
  it('at most 3 per trip', () => {
    const w = new SlipWatch();
    w.update(0, 0);
    let n = 0;
    for (let i = 1; i <= 6; i++) {
      w.update(i * 11 * m, i * 10 * c);
      if (w.update(i * 11 * m, i * 10 * c + c)) n++;
    }
    expect(n).toBe(3);
  });
  it('parses late', async () => {
    const { parseEtaShare } = await import('../src/companions');
    expect(parseEtaShare({ v: 1, sid: 's', dest: 'd', eta: 5, t: 1, late: 12.4 })?.late).toBe(12);
  });
});
