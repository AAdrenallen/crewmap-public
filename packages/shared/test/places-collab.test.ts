import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { alertRecipients, canManageList, createList, deleteList, editSharedPlace, listAdd, readLists, readSharedPlace, renameList, setAudience, sharePlace, unsharePlace, visiblePlaces } from '../src/places/collab';
import type { ArrivalSubscription } from '../src/places';

const base = { name: 'Cabin', lat: 45.5, lng: -73.5, radiusM: 150, notes: '', icon: 'home' as const };
const store = (m: Y.Map<unknown>) => ({ get: (k: string) => m.get(k), set: (k: string, v: unknown) => m.set(k, v), delete: (k: string) => m.delete(k), keys: () => m.keys() });
const pair = () => {
  const a = new Y.Doc(), b = new Y.Doc();
  return { a, b, ma: a.getMap('c'), mb: b.getMap('c'), sync: () => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); } };
};

describe('shared places', () => {
  it('merges concurrent edits of different fields, last writer on the same field', () => {
    const { ma, mb, sync } = pair();
    sharePlace(store(ma), 'o', 'p1', base, { members: null }, 1);
    sync();
    editSharedPlace(store(ma), 'p1', 'o', { name: 'Chalet', radiusM: 300 }, 10);
    editSharedPlace(store(mb), 'p1', 'f', { notes: 'gate code', lat: 46 }, 11);
    sync();
    for (const m of [ma, mb]) {
      const p = readSharedPlace(store(m), 'p1')!;
      expect(p).toMatchObject({ name: 'Chalet', radiusM: 300, notes: 'gate code', lat: 46 });
      expect(p.lastEditor).toBe('f');
    }
  });
  it('only audience members edit; clamps and validates', () => {
    const m = new Y.Doc().getMap('c'); const s = store(m);
    sharePlace(s, 'o', 'p1', base, { members: ['f'] }, 1);
    expect(editSharedPlace(s, 'p1', 'x', { name: 'Hack' }, 2)).toEqual([]);
    expect(editSharedPlace(s, 'p1', 'f', { radiusM: 99999, name: '  ', lat: 200 }, 3)).toEqual(['radiusM']);
    expect(readSharedPlace(s, 'p1')!.radiusM).toBe(1000);
    expect(visiblePlaces(s, 'x')).toEqual([]);
    expect(visiblePlaces(s, 'f')).toHaveLength(1);
  });
  it('only the owner unshares or changes the audience', () => {
    const s = store(new Y.Doc().getMap('c'));
    sharePlace(s, 'o', 'p1', base, { members: null }, 1);
    expect(unsharePlace(s, 'p1', 'f')).toBe(false);
    expect(setAudience(s, 'p1', 'f', { members: [] }, 2)).toBe(false);
    expect(setAudience(s, 'p1', 'o', { members: ['f'] }, 2)).toBe(true);
    expect(unsharePlace(s, 'p1', 'o')).toBe(true);
    expect(readSharedPlace(s, 'p1')).toBeNull();
  });
  it('lists merge adds, respect visibility, drop on unshare', () => {
    const { ma, mb, sync } = pair();
    sharePlace(store(ma), 'o', 'p1', base, { members: null }, 1);
    sharePlace(store(ma), 'o', 'p2', { ...base, name: 'Gym' }, { members: ['o'] }, 1);
    createList(store(ma), 'o', 'L', 'Weekend', 1);
    sync();
    expect(listAdd(store(ma), 'L', 'p1', 'o', 2)).toBe(true);
    expect(listAdd(store(mb), 'L', 'p2', 'f', 2)).toBe(false);
    expect(listAdd(store(mb), 'L', 'p1', 'f', 2)).toBe(true);
    listAdd(store(ma), 'L', 'p2', 'o', 3);
    sync();
    expect(readLists(store(mb), 'f')[0]!.placeIds).toEqual(['p1']);
    expect(readLists(store(mb), 'o')[0]!.placeIds.sort()).toEqual(['p1', 'p2']);
    unsharePlace(store(ma), 'p1', 'o');
    expect(readLists(store(ma), 'o')[0]!.placeIds).toEqual(['p2']);
  });
  it('renames a list and keeps its maker and places', () => {
    const s = store(new Y.Doc().getMap('c'));
    sharePlace(s, 'o', 'p1', base, { members: null }, 1);
    createList(s, 'o', 'L', 'Weekend', 1);
    listAdd(s, 'L', 'p1', 'o', 2);
    expect(renameList(s, 'L', 'f', '  Cabins ', 3)).toBe(true);
    expect(readLists(s, 'o')).toEqual([{ id: 'L', name: 'Cabins', owner: 'o', placeIds: ['p1'] }]);
    expect(renameList(s, 'L', 'o', '   ', 4)).toBe(false);
    expect(renameList(s, 'gone', 'o', 'X', 4)).toBe(false);
  });
  it('deletes a list but not its places; a place added or a rename elsewhere at that moment does not bring it back', () => {
    const { ma, mb, sync } = pair();
    sharePlace(store(ma), 'o', 'p1', base, { members: null }, 1);
    createList(store(ma), 'o', 'L', 'Weekend', 1);
    createList(store(ma), 'o', 'L2', 'Other', 1);
    listAdd(store(ma), 'L2', 'p1', 'o', 1);
    sync();
    expect(deleteList(store(ma), 'L', 'o', 2)).toBe(true);
    listAdd(store(mb), 'L', 'p1', 'f', 2);
    expect(renameList(store(mb), 'L', 'f', 'Back', 2)).toBe(true);
    sync();
    for (const m of [ma, mb]) {
      expect(readLists(store(m), 'o').map((l) => l.id)).toEqual(['L2']);
      expect(readLists(store(m), 'o')[0]!.placeIds).toEqual(['p1']);
      expect(readSharedPlace(store(m), 'p1')).not.toBeNull();
    }
    expect(deleteList(store(ma), 'L', 'o', 3)).toBe(false);
  });
  it('the maker manages a list, anyone once the maker has left', () => {
    expect(canManageList({ owner: 'o' }, 'o', () => true)).toBe(true);
    expect(canManageList({ owner: 'o' }, 'f', () => true)).toBe(false);
    expect(canManageList({ owner: 'o' }, 'f', () => false)).toBe(true);
  });
  it('alerts go only to members with their own subscription', () => {
    const subs: ArrivalSubscription[] = [{ id: 's', subscriber: 'f', target: 'o', placeId: 'p1', arrive: true, leave: false }];
    expect(alertRecipients(subs, 'o', 'p1', 'arrive', 0)).toEqual(['f']);
    expect(alertRecipients(subs, 'o', 'p1', 'leave', 0)).toEqual([]);
    expect(alertRecipients(subs, 'o', 'p2', 'arrive', 0)).toEqual([]);
  });
});

import { collabAsPlace, collabDiff, normalizePlace, placeFields } from '../src/places';
describe('collab bridge', () => {
  it('round-trips an own place and detects remote edits', () => {
    const s = store(new Y.Doc().getMap('c'));
    const own = normalizePlace({ id: 'p1', owner: 'o', name: 'Cabin', type: 'home', lat: 1, lng: 2, sharedWith: [] });
    sharePlace(s, 'o', 'p1', placeFields(own), { members: null }, 1);
    editSharedPlace(s, 'p1', 'f', { name: 'Chalet', notes: 'gate', icon: 'gym' }, 2);
    const sp = readSharedPlace(s, 'p1')!;
    expect(collabDiff(own, sp)).toEqual({ name: 'Chalet', notes: 'gate', icon: 'gym' });
    expect(collabAsPlace(sp, own)).toMatchObject({ name: 'Chalet', type: 'gym', notes: 'gate' });
    expect(collabDiff(collabAsPlace(sp, own), sp)).toEqual({});
  });
});
