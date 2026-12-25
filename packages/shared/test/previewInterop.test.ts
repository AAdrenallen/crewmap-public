import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as now from '../src/avatar';
import { compactPoints, type TripPoint } from '../src/driving';
import * as nowLists from '../src/places/collab';
import * as old from './eras/e1220/avatar';
import * as oldLists from './eras/e1220/places/collab';

/** D161 what the preview friends run (a99145f) and this build write into the same crew document, read by the other. */
const T = 1_780_000_000_000;
/** Two phones' copies of one crew map, exchanging everything they have. */
function pair() {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const map = docs.map((d) => d.getMap<unknown>('collab')) as unknown as [nowLists.StampedStore, nowLists.StampedStore];
  const sync = () => {
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
  };
  return { mine: map[0], theirs: map[1], sync };
}

describe('avatars between the preview and this build', () => {
  it('every eye paint leaves the rest of the look exactly as the preview reads it', () => {
    const base = now.normalizeAvatar(now.DEFAULT_AVATAR);
    const plain = old.normalizeAvatar(base);
    for (const p of [...now.EYE_NATURAL, ...now.EYE_FUN].map((c) => ({ c })).concat(now.EYE_SPECIALS as never[]))
      for (const which of ['both', 'first', 'other'] as const) {
        const sent = JSON.parse(JSON.stringify(now.withEye(base, which, p))) as now.AvatarConfig;
        const { eyes: _eyes, ...seen } = old.normalizeAvatar(sent) as now.AvatarConfig;
        expect(seen).toEqual(plain);
      }
  });

  it('random looks from either build normalize to themselves on the other', () => {
    let x = 7;
    const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 300; i++) {
      const o = old.normalizeAvatar(old.randomAvatar(rnd));
      expect(now.normalizeAvatar(o)).toEqual(o);
      const { eyes: _eyes, ...n } = now.normalizeAvatar(now.randomAvatar(rnd));
      expect(old.normalizeAvatar(n)).toEqual(n);
    }
  });

  it('an effect from a later build shows as its plain colour, and painting the other eye keeps it', () => {
    const later = { ...now.DEFAULT_AVATAR, eyes: { c: '#39FF14', fx: 'plasma', glow: 3 } } as unknown as now.AvatarConfig;
    expect(now.normalizeAvatar(later).eyes).toEqual({ c: '#39FF14' });
    expect(now.withEye(later, 'other', { c: '#4A90D0' }).eyes).toMatchObject({ c: '#39FF14', fx: 'plasma', other: { c: '#4A90D0' } });
  });
});

describe('place lists between the preview and this build', () => {
  const seed = () => {
    const p = pair();
    for (const id of ['a', 'b']) nowLists.sharePlace(p.mine, 'me', id, { name: `Place ${id}`, lat: 45.5017, lng: -73.5673, radiusM: 100, notes: '', icon: 'food' }, { members: null }, T);
    nowLists.createList(p.mine, 'me', 'L', 'Food', T);
    nowLists.listAdd(p.mine, 'L', 'a', 'me', T);
    p.sync();
    return p;
  };

  it('a rename shows on the preview and keeps what a later build stored with the name', () => {
    const { mine, theirs, sync } = seed();
    mine.set('ln/L', { v: { name: 'Food', owner: 'me', color: '#ABCDEF' }, by: 'me', at: T });
    expect(nowLists.renameList(mine, 'L', 'me', 'Dinner', T + 1)).toBe(true);
    sync();
    expect(oldLists.readLists(theirs, 'you')).toMatchObject([{ id: 'L', name: 'Dinner', owner: 'me', placeIds: ['a'] }]);
    expect((mine.get('ln/L') as { v: unknown }).v).toEqual({ name: 'Dinner', owner: 'me', color: '#ABCDEF' });
  });

  it('a delete removes it on the preview too, and a place the preview adds at that moment does not bring it back', () => {
    const { mine, theirs, sync } = seed();
    nowLists.deleteList(mine, 'L', 'me', T + 1);
    oldLists.listAdd(theirs, 'L', 'b', 'you', T + 1);
    sync();
    for (const s of [mine, theirs]) {
      expect(nowLists.readLists(s, 'me')).toEqual([]);
      expect(oldLists.readLists(s, 'you')).toEqual([]);
      expect(oldLists.visiblePlaces(s, 'you').map((x) => x.id).sort()).toEqual(['a', 'b']);
    }
  });

  it('a list made on the preview can be used, renamed and deleted here', () => {
    const { mine, theirs, sync } = seed();
    oldLists.createList(theirs, 'you', 'M', 'Views', T);
    oldLists.listAdd(theirs, 'M', 'b', 'you', T);
    sync();
    expect(nowLists.readLists(mine, 'me').find((l) => l.id === 'M')).toMatchObject({ name: 'Views', placeIds: ['b'] });
    nowLists.deleteList(mine, 'M', 'me', T + 1);
    sync();
    expect(oldLists.readLists(theirs, 'you').map((l) => l.id)).toEqual(['L']);
  });
});

describe('stored drives and backups', () => {
  it('compact points have the same fields and types as the points older builds store, and compacting twice changes nothing', () => {
    const pts: TripPoint[] = Array.from({ length: 50 }, (_, i) => ({ t: T + i * 1000 + 0.4, lat: 45.5017123456 + i / 1e5, lng: -73.5673123456, speed: 13.888888, heading: 90.123456, limitKph: i % 2 ? 50 : null }));
    const back = JSON.parse(JSON.stringify(compactPoints(pts))) as TripPoint[];
    expect(back).toHaveLength(pts.length);
    back.forEach((p, i) => {
      expect(Object.keys(p).sort()).toEqual(Object.keys(pts[i]!).sort());
      expect(Math.abs(p.lat - pts[i]!.lat)).toBeLessThan(2e-6);
      expect(Math.abs(p.speed! - pts[i]!.speed!)).toBeLessThan(0.06);
      expect([Math.round(p.t), p.limitKph]).toEqual([Math.round(pts[i]!.t), pts[i]!.limitKph]);
    });
    expect(compactPoints(back)).toEqual(back);
  });
});
