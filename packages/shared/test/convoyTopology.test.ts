import { describe, expect, it } from 'vitest';
import { parseOp } from '../src/companions';
import {
  WALKIE,
  WalkieLimiter,
  WalkieQueue,
  applyTopologyOp,
  attachPassenger,
  audioTargetsForWalkie,
  detachPassenger,
  parseTopologyOp,
  parseWalkieOp,
  resolveDriverFor,
  walkieStale,
  type ConvoyTopology,
} from '../src/convoy';

describe('convoy topology (D110)', () => {
  it('attaches, moves and detaches passengers', () => {
    let t: ConvoyTopology = {};
    t = attachPassenger(t, 'A', 'p', 1);
    expect(t.A).toEqual({ driverId: 'A', passengerIds: ['p'], updatedAt: 1 });
    t = attachPassenger(t, 'A', 'q', 2);
    expect(t.A!.passengerIds).toEqual(['p', 'q']);
    // Moving p to B removes it from A.
    t = attachPassenger(t, 'B', 'p', 3);
    expect(t.A!.passengerIds).toEqual(['q']);
    expect(t.B!.passengerIds).toEqual(['p']);
    expect(resolveDriverFor(t, 'p')).toBe('B');
    expect(resolveDriverFor(t, 'A')).toBe('A');
    expect(resolveDriverFor(t, 'solo')).toBe('solo');
    t = detachPassenger(t, 'q', 4);
    expect(t.A).toBeUndefined();
  });

  it('never pairs a driver with itself or chains cars', () => {
    const t = attachPassenger({}, 'A', 'p', 1);
    expect(attachPassenger(t, 'A', 'A', 2)).toBe(t);
    // A passenger cannot drive someone else.
    expect(attachPassenger(t, 'p', 'x', 2)).toBe(t);
    // A driver with passengers cannot become a passenger.
    expect(attachPassenger(t, 'B', 'A', 2)).toBe(t);
    // Idempotent.
    expect(attachPassenger(t, 'A', 'p', 5)).toBe(t);
  });

  it('walkie audio: one speaker per car, sender car skipped', () => {
    let t: ConvoyTopology = {};
    t = attachPassenger(t, 'A', 'a1', 1);
    t = attachPassenger(t, 'B', 'b1', 1);
    t = attachPassenger(t, 'B', 'b2', 1);
    const members = ['A', 'a1', 'B', 'b1', 'b2', 'S'];
    expect(audioTargetsForWalkie(t, 'a1', members)).toEqual({ playIds: ['B', 'S'], visualOnlyIds: ['b1', 'b2'] });
    expect(audioTargetsForWalkie(t, 'S', members)).toEqual({ playIds: ['A', 'B'], visualOnlyIds: ['a1', 'b1', 'b2'] });
    expect(audioTargetsForWalkie({}, 'S', ['S', 'X', 'X'])).toEqual({ playIds: ['X'], visualOnlyIds: [] });
  });

  it('parses and applies deltas in order, only from the named pair', () => {
    expect(parseTopologyOp({ v: 1, op: 'copilot-join', sid: 's', t: 1, driver: 'A', passenger: 'A' })).toBeNull();
    expect(parseTopologyOp({ v: 1, op: 'copilot-sync', sid: 's', t: 1, driver: 'A', passenger: 'p' })).toBeNull();
    const join = parseTopologyOp({ v: 1, op: 'copilot-join', sid: 's', t: 10, driver: 'A', passenger: 'p', extra: 1 })!;
    const leave = parseTopologyOp({ v: 1, op: 'copilot-leave', sid: 's', t: 5, driver: 'A', passenger: 'p' })!;
    expect(applyTopologyOp({}, {}, 'X', join).topo).toEqual({});
    let r = applyTopologyOp({}, {}, 'A', join);
    expect(resolveDriverFor(r.topo, 'p')).toBe('A');
    // A late, older leave does not undo the newer join.
    r = applyTopologyOp(r.topo, r.lastAt, 'p', leave);
    expect(resolveDriverFor(r.topo, 'p')).toBe('A');
    r = applyTopologyOp(r.topo, r.lastAt, 'p', { ...leave, t: 20 });
    expect(r.topo).toEqual({});
  });
});

describe('convoy spot source car (D110)', () => {
  it('keeps sourceCarDriverId through parseOp', () => {
    const op = { v: 1, op: 'convoy-spot', sid: 's1', t: 1, kind: 'brake', lat: 45.5, lng: -73.5 };
    expect(parseOp({ ...op, sourceCarDriverId: 'A' })).toMatchObject({ sourceCarDriverId: 'A' });
    expect(parseOp(op)).not.toHaveProperty('sourceCarDriverId');
    expect(parseOp({ ...op, sourceCarDriverId: 7 })).not.toHaveProperty('sourceCarDriverId');
  });
});

describe('walkie payload (D110)', () => {
  const base = { v: 1, op: 'walkie', id: 'w1', from: 'A', carDriverId: 'A', t: 1000 };
  it('validates sender, kind and size', () => {
    expect(parseWalkieOp({ ...base, kind: 'emote', emoteId: 'honkHonk' }, 'A')).toMatchObject({ kind: 'emote', emoteId: 'honkHonk' });
    expect(parseWalkieOp({ ...base, kind: 'emote', emoteId: 'honkHonk' }, 'B')).toBeNull();
    expect(parseWalkieOp({ ...base, kind: 'emote' }, 'A')).toBeNull();
    expect(parseWalkieOp({ ...base, kind: 'voice', audioB64: 'AAAA' }, 'A')).toMatchObject({ audioB64: 'AAAA' });
    expect(parseWalkieOp({ ...base, kind: 'voice' }, 'A')).toMatchObject({ kind: 'voice' });
    expect(parseWalkieOp({ ...base, kind: 'voice', audioB64: 'not base64!' }, 'A')).toBeNull();
    const big = 'A'.repeat(Math.ceil((WALKIE.maxClipBytes + 10) / 3) * 4);
    expect(parseWalkieOp({ ...base, kind: 'voice', audioB64: big }, 'A')).toBeNull();
    expect(parseWalkieOp({ ...base, kind: 'shout' }, 'A')).toBeNull();
  });

  it('drops stale clips', () => {
    expect(walkieStale({ t: 0 }, WALKIE.staleMs)).toBe(false);
    expect(walkieStale({ t: 0 }, WALKIE.staleMs + 1)).toBe(true);
  });

  it('rate-limits one clip per 3 s per sender', () => {
    const l = new WalkieLimiter();
    expect(l.allow('A', 0)).toBe(true);
    expect(l.allow('A', 2999)).toBe(false);
    expect(l.allow('B', 100)).toBe(true);
    expect(l.allow('A', 3000)).toBe(true);
  });

  it('queues at most two', () => {
    const q = new WalkieQueue<number>();
    expect(q.push(1)).toBe(true);
    expect(q.push(2)).toBe(true);
    expect(q.push(3)).toBe(false);
    expect(q.peek()).toBe(1);
    expect(q.shift()).toBe(2);
    expect(q.size).toBe(1);
  });
});
