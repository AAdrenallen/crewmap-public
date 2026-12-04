import { describe, expect, it } from 'vitest';
import { FOLLOW, decodeRouteLine, encodeRouteLine, followProgress, followStatus, lineLengthM, nextStillSince } from '../src/navigation/followDrive';
import { parseEtaShare } from '../src/companions/alerts';

// Straight line along the Champs-Élysées, ~2 km.
const line = Array.from({ length: 500 }, (_, i) => ({ lat: 48.8738 - i * 0.00001, lng: 2.295 + i * 0.00005 }));
const base = { now: 1_000_000, line, reroutedAt: null, pos: null, stillSince: null };

describe('follow a drive (D93)', () => {
  it('encodes a thinned line within the size cap and decodes it back', () => {
    const s = encodeRouteLine(line);
    expect(s.length).toBeLessThanOrEqual(FOLLOW.maxPolyChars);
    const back = decodeRouteLine(s);
    expect(back.length).toBeLessThanOrEqual(FOLLOW.maxPoints);
    expect(back[0]!.lat).toBeCloseTo(line[0]!.lat, 4);
    expect(back.at(-1)!.lng).toBeCloseTo(line.at(-1)!.lng, 4);
    expect(decodeRouteLine(42)).toEqual([]);
    expect(decodeRouteLine('')).toEqual([]);
  });

  it('progress comes from remaining distance, clamped', () => {
    const len = lineLengthM(line);
    expect(followProgress(len, len / 4)).toBeCloseTo(0.75, 5);
    expect(followProgress(len, len * 2)).toBe(0);
    expect(followProgress(0, 10)).toBe(0);
  });

  it('status order: ended, stopped, rerouted, off route, on route', () => {
    expect(followStatus({ ...base, end: 'arrived' }).kind).toBe('arrived');
    expect(followStatus({ ...base, end: 'cancelled' }).kind).toBe('ended');
    const pos = { lat: line[100]!.lat, lng: line[100]!.lng, t: base.now - 1000 };
    expect(followStatus({ ...base, pos, stillSince: base.now - 5 * 60_000 })).toEqual({ kind: 'stopped', min: 5 });
    expect(followStatus({ ...base, pos, stillSince: base.now - 60_000 }).kind).toBe('onRoute');
    expect(followStatus({ ...base, pos, reroutedAt: base.now - 10_000 }).kind).toBe('rerouted');
    expect(followStatus({ ...base, pos, reroutedAt: base.now - FOLLOW.reroutedForMs }).kind).toBe('onRoute');
    expect(followStatus({ ...base, pos: { ...pos, lat: pos.lat + 0.01 } }).kind).toBe('offRoute');
    // Stale position: no stop / off-route verdict.
    expect(followStatus({ ...base, pos: { ...pos, lat: pos.lat + 0.01, t: base.now - FOLLOW.staleMs - 1 } }).kind).toBe('onRoute');
  });

  it('tracks since when the driver has been still', () => {
    expect(nextStillSince(null, 0.5, 10)).toBe(10);
    expect(nextStillSince(10, 0.2, 20)).toBe(10);
    expect(nextStillSince(10, 12, 30)).toBeNull();
    expect(nextStillSince(10, null, 40)).toBe(10);
  });

  it('eta-share carries the line and revision; older shares parse without them', () => {
    const e = parseEtaShare({ v: 1, sid: 's', dest: 'Louvre', eta: 5, remainingM: 100, t: 1, poly: 'abc', rr: 2 });
    expect(e?.poly).toBe('abc');
    expect(e?.rr).toBe(2);
    const old = parseEtaShare({ v: 1, sid: 's', dest: 'Louvre', eta: 5, remainingM: 100, t: 1 });
    expect(old?.poly).toBeUndefined();
  });
});

import { planCardTargets, reroutePushDue, REROUTE_PUSH_MS } from '../src/navigation/followDrive';

describe('crew card targets and reroute push (D93)', () => {
  it('crew thread only when everyone may see location; hidden members get nothing', () => {
    expect(planCardTargets(['a', 'b'], () => true)).toEqual({ crew: true, direct: [] });
    expect(planCardTargets(['a', 'b', 'c'], (id) => id !== 'b')).toEqual({ crew: false, direct: ['a', 'c'] });
    expect(planCardTargets(['a'], () => false)).toEqual({ crew: false, direct: [] });
  });
  it('debounces reroute pushes', () => {
    expect(reroutePushDue(null, 5)).toBe(true);
    expect(reroutePushDue(0, REROUTE_PUSH_MS - 1)).toBe(false);
    expect(reroutePushDue(0, REROUTE_PUSH_MS)).toBe(true);
  });
});
