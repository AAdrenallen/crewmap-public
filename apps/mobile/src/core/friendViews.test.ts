import { describe, expect, it } from 'vitest';
import { keepUnchanged } from './friendViews';
import type { FriendView } from './store';

const avatar = { v: 1 };
const car = { v: 1 };
const presence = new Map<string, object>();
/** As Network.friendViews builds them: new view and profile objects every time, cached nested ones. */
const build = (n: number): Record<string, FriendView> =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => {
      const id = `f${i}`;
      return [id, { profile: { deviceId: id, name: id, avatar, car }, presence: presence.get(id) ?? null, paused: false, offTrip: false, etaS: null, routeM: null, isOwner: false, crews: ['c'] } as unknown as FriendView];
    }),
  );

describe('keepUnchanged', () => {
  it('gives new objects only to the friend that moved (20 friends, 100 presences: 100 changes, not 2000)', () => {
    let all = build(20);
    let changes = 0;
    for (let k = 0; k < 100; k++) {
      presence.set(`f${k % 20}`, { lat: k, lng: 0, t: k });
      const next = keepUnchanged(all, build(20));
      changes += Object.keys(next).filter((id) => next[id] !== all[id]).length;
      all = next;
    }
    expect(changes).toBe(100);
  });

  it('keeps the whole record when nothing changed, not when someone joined, left or moved in order', () => {
    const all = build(3);
    expect(keepUnchanged(all, build(3))).toBe(all);
    expect(Object.keys(keepUnchanged(all, build(4)))).toHaveLength(4);
    expect(Object.keys(keepUnchanged(all, build(2)))).toHaveLength(2);
    const { f0, ...rest } = build(3);
    expect(Object.keys(keepUnchanged(all, { ...rest, f0: f0! }))).toEqual(['f1', 'f2', 'f0']);
  });

  it('sees every kind of change: name, pause, ETA, crews, an added or removed field', () => {
    const all = build(1);
    const f = all.f0!;
    const variants: FriendView[] = [
      { ...f, profile: { ...f.profile, name: 'x' } },
      { ...f, paused: true },
      { ...f, etaS: 60 },
      { ...f, crews: ['c', 'd'] },
      { ...f, presence: null },
      { ...f, once: { until: 5 } },
    ];
    for (const v of variants) expect(keepUnchanged(all, { f0: v }).f0).toBe(v);
    const once = { f0: variants[5]! };
    expect(keepUnchanged(once, { f0: { ...f } }).f0).not.toHaveProperty('once');
  });
});
