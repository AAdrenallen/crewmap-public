import { describe, expect, it } from 'vitest';
import { closeRegroup, expireRegroups, parseRegroupOp, receiveStart, regroupReceive, regroupView, startRegroup, withinHere, REGROUP } from '../src/regroup';

const spot = { name: 'Cafe', lat: 48.8584, lng: 2.2945 };
const T = 1_000_000;
const mk = () => startRegroup('r1', 'a', spot, ['a', 'b', 'c'], T);
const here = (id = 'r1') => ({ v: 1 as const, op: 'here' as const, id, t: T + 1, starter: 'a' });

describe('regroup state', () => {
  it('starter counts as here; others silent', () => {
    const r = mk();
    expect(r.members.map((m) => m.state)).toEqual(['here', 'silent', 'silent']);
  });
  it('ends when all are here', () => {
    let r = mk();
    r = regroupReceive(r, 'b', here(), T + 5).r;
    expect(r.ended).toBeUndefined();
    r = regroupReceive(r, 'c', here(), T + 6).r;
    expect(r.ended).toBe('all-here');
  });
  it('onway keeps eta, here clears it, here is final', () => {
    let r = regroupReceive(mk(), 'b', { v: 1, op: 'onway', id: 'r1', t: T + 1, starter: 'a', eta: 300 }, T + 2).r;
    expect(regroupView(r, T + 3)[1]).toMatchObject({ id: 'b', state: 'onway', etaShown: 300 });
    r = regroupReceive(r, 'b', here(), T + 4).r;
    const res = regroupReceive(r, 'b', { v: 1, op: 'onway', id: 'r1', t: T + 5, starter: 'a', eta: 9 }, T + 6);
    expect(res.changed).toBe(false);
    expect(r.members.find((m) => m.id === 'b')).toMatchObject({ state: 'here', eta: null });
  });
  it('stale eta is hidden', () => {
    const r = regroupReceive(mk(), 'b', { v: 1, op: 'onway', id: 'r1', t: T, starter: 'a', eta: 60 }, T + 1).r;
    expect(regroupView(r, T + REGROUP.etaStaleMs + 5).find((m) => m.id === 'b')!.etaShown).toBeNull();
  });
  it('only the starter closes; strangers and other ids are ignored', () => {
    const r = mk();
    expect(regroupReceive(r, 'b', { v: 1, op: 'close', id: 'r1', t: T, starter: 'a' }, T).changed).toBe(false);
    expect(regroupReceive(r, 'zz', here(), T).changed).toBe(false);
    expect(regroupReceive(r, 'b', here('other'), T).changed).toBe(false);
    expect(regroupReceive(r, 'a', { v: 1, op: 'close', id: 'r1', t: T, starter: 'a' }, T).r.ended).toBe('closed');
    expect(closeRegroup(r, T).ended).toBe('closed');
  });
  it('expires after 2 h then is forgotten', () => {
    const r = mk();
    const e = expireRegroups([r], T + REGROUP.expireMs);
    expect(e[0]!.ended).toBe('expired');
    expect(expireRegroups(e, T + REGROUP.expireMs + REGROUP.keepEndedMs + 1)).toEqual([]);
  });
  it('receiveStart drops stale, future and duplicate starts', () => {
    const op = { v: 1 as const, op: 'start' as const, id: 'x', t: T, spot };
    expect(receiveStart([], 'a', op, ['a', 'b'], T + 10).added).toBe(true);
    const l = receiveStart([], 'a', op, ['a', 'b'], T + 10).list;
    expect(receiveStart(l, 'a', op, ['a', 'b'], T + 10).added).toBe(false);
    expect(receiveStart([], 'a', op, ['a', 'b'], T + REGROUP.expireMs).added).toBe(false);
    expect(receiveStart([], 'a', { ...op, t: T + REGROUP.skewMs + 5 }, ['a'], T).added).toBe(false);
  });
  it('auto-here by distance and accuracy', () => {
    expect(withinHere(spot, { lat: 48.8586, lng: 2.2945, acc: 10 })).toBe(true);
    expect(withinHere(spot, { lat: 48.8586, lng: 2.2945, acc: 120 })).toBe(false);
    expect(withinHere(spot, { lat: 48.8600, lng: 2.2945, acc: 10 })).toBe(false);
  });
  it('parses defensively', () => {
    expect(parseRegroupOp({ v: 2, op: 'here', id: 'x', t: 1, starter: 'a' })).toBeNull();
    expect(parseRegroupOp({ v: 1, op: 'start', id: 'x', t: 1, spot: { lat: 99, lng: 0 } })).toBeNull();
    expect(parseRegroupOp({ v: 1, op: 'onway', id: 'x', t: 1, starter: 'a', eta: -5 })).toMatchObject({ eta: null });
    expect(parseRegroupOp({ v: 1, op: 'nope', id: 'x', t: 1 })).toBeNull();
  });
});
