import { describe, expect, it } from 'vitest';
import { CREW_PING, crewPingAccepted, crewPingOp, crewPingWaitMs, parseCrewPingOp, summarizeCrewPing } from './crewPing';
import { parseAskOp, parseRingOp } from './ask';

const ok = { muted: false, allowed: true };

describe('crew ping (D139)', () => {
  it('parses only well-formed ping ops', () => {
    const op = crewPingOp('p1', 'crewA', 1000);
    expect(parseCrewPingOp(JSON.parse(JSON.stringify(op)))).toEqual(op);
    expect(parseCrewPingOp({ ...op, id: '' })).toBeNull();
    expect(parseCrewPingOp({ ...op, c: '' })).toBeNull();
    expect(parseCrewPingOp({ ...op, v: 2 })).toBeNull();
    expect(parseCrewPingOp({ ...op, op: 'ring' })).toBeNull();
    expect(parseCrewPingOp({ ...op, t: Number.NaN })).toBeNull();
    expect(parseCrewPingOp(null)).toBeNull();
  });

  it('older builds read a ping as nothing (neither an ask nor a ring)', () => {
    const op = crewPingOp('p1', 'crewA', 1000);
    expect(parseAskOp(op)).toBeNull();
    expect(parseRingOp(op)).toBeNull();
  });

  it('alerts once per burst, drops stale, future, muted and disallowed pings', () => {
    const now = 10 * 60_000 + 5000;
    const op = crewPingOp('p1', 'c', now - 1000);
    expect(crewPingAccepted(op, null, now, ok)).toBe('alert');
    expect(crewPingAccepted(op, now - CREW_PING.recvGapMs + 1, now, ok)).toBe('drop');
    expect(crewPingAccepted(op, now - CREW_PING.recvGapMs, now, ok)).toBe('alert');
    expect(crewPingAccepted(crewPingOp('p', 'c', now - CREW_PING.maxAgeMs - 1), null, now, ok)).toBe('drop');
    expect(crewPingAccepted(crewPingOp('p', 'c', now + CREW_PING.skewMs + 1), null, now, ok)).toBe('drop');
    expect(crewPingAccepted(op, null, now, { muted: true, allowed: true })).toBe('drop');
    expect(crewPingAccepted(op, null, now, { muted: false, allowed: false })).toBe('drop');
  });

  it('sender gap per crew', () => {
    expect(crewPingWaitMs(null, 5)).toBe(0);
    expect(crewPingWaitMs(1000, 1000 + CREW_PING.sendGapMs - 10)).toBe(10);
    expect(crewPingWaitMs(1000, 1000 + CREW_PING.sendGapMs)).toBe(0);
  });

  it('summary counts every crewmate exactly once', () => {
    const s = summarizeCrewPing({ a: 'delivered', b: 'waiting', c: 'sending', d: 'old', e: 'unreachable', f: 'delivered' });
    expect(s).toEqual({ total: 6, delivered: 2, waiting: 2, old: ['d'], unreachable: ['e'] });
  });
});
