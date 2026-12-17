import { describe, expect, it } from 'vitest';
import { RING, parseRingOp, ringAccepted, ringSendOk } from './ask';

const op = (t: number) => ({ v: 1 as const, op: 'ring' as const, id: 'r1', t });

describe('ring my phone', () => {
  it('parses only well-formed ops', () => {
    expect(parseRingOp(op(5))).toEqual(op(5));
    expect(parseRingOp({ v: 1, op: 'ring', id: '', t: 1 })).toBeNull();
    expect(parseRingOp({ v: 2, op: 'ring', id: 'a', t: 1 })).toBeNull();
    expect(parseRingOp({ v: 1, op: 'ask', id: 'a', t: 1 })).toBeNull();
    expect(parseRingOp(null)).toBeNull();
  });
  it('plays a fresh ring, drops stale, future, muted, disallowed and spammed ones', () => {
    const now = 1_000_000;
    const ok = { muted: false, allowed: true };
    expect(ringAccepted(op(now - 1000), null, now, ok)).toBe(true);
    expect(ringAccepted(op(now - RING.maxAgeMs - 1), null, now, ok)).toBe(false);
    expect(ringAccepted(op(now + 10 * 60_000), null, now, ok)).toBe(false);
    expect(ringAccepted(op(now), null, now, { muted: true, allowed: true })).toBe(false);
    expect(ringAccepted(op(now), null, now, { muted: false, allowed: false })).toBe(false);
    expect(ringAccepted(op(now), now - 5000, now, ok)).toBe(false);
    expect(ringAccepted(op(now), now - RING.gapMs, now, ok)).toBe(true);
  });
  it('rate-limits the sender', () => {
    expect(ringSendOk(null, 100)).toBe(true);
    expect(ringSendOk(100, 100 + RING.gapMs - 1)).toBe(false);
    expect(ringSendOk(100, 100 + RING.gapMs)).toBe(true);
  });
});
