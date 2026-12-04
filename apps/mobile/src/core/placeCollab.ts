import {
  collabAsPlace, collabDiff, createList, editSharedPlace, listAdd, listRemove, placeFields, readLists, readSharedPlace, setAudience,
  sharePlace, unsharePlace, type Audience, type PlaceList, type SharedPlace, type SharedPlacePatch, type StampedStore, type Place,
} from '@crewmap/shared/places';

/** Glue between the UI and each crew's collab store (D89). `stores` comes from `Crews.collabStores()`. */
export interface CollabStore { crewId: string; store: StampedStore; isMember(id: string): boolean }

export interface SharedInfo { crewId: string; place: SharedPlace }

export function sharedInfo(stores: CollabStore[], placeId: string): SharedInfo[] {
  const out: SharedInfo[] = [];
  for (const s of stores) {
    const place = readSharedPlace(s.store, placeId);
    if (place) out.push({ crewId: s.crewId, place });
  }
  return out;
}

/** Owner: share with a whole crew (members null) or only `members`; `null` audience off removes it from that crew. */
export function shareTo(stores: CollabStore[], p: Place, me: string, crewId: string, audience: Audience | null): void {
  const s = stores.find((x) => x.crewId === crewId);
  if (!s || p.owner !== me) return;
  const cur = readSharedPlace(s.store, p.id);
  if (!audience || (audience.members && audience.members.length === 0)) {
    if (cur) unsharePlace(s.store, p.id, me);
    return;
  }
  const members = audience.members?.filter((m) => m !== me && s.isMember(m)) ?? null;
  if (cur) setAudience(s.store, p.id, me, { members }, Date.now());
  else sharePlace(s.store, me, p.id, placeFields(p), { members }, Date.now());
}

/** Any editor (owner or audience). Returns true when something was written. */
export function editShared(stores: CollabStore[], placeId: string, me: string, patch: SharedPlacePatch): boolean {
  let any = false;
  for (const s of stores) if (editSharedPlace(s.store, placeId, me, patch, Date.now()).length) any = true;
  return any;
}

/** Lists across crews (a list lives in the crew doc it was created in). */
export function allLists(stores: CollabStore[], me: string): (PlaceList & { crewId: string })[] {
  return stores.flatMap((s) => readLists(s.store, me).map((l) => ({ ...l, crewId: s.crewId })));
}
export function newList(stores: CollabStore[], crewId: string, me: string, name: string): boolean {
  const s = stores.find((x) => x.crewId === crewId);
  return !!s && createList(s.store, me, `${me.slice(0, 8)}-${Date.now().toString(36)}`, name, Date.now());
}
export function toggleInList(stores: CollabStore[], crewId: string, listId: string, placeId: string, me: string, on: boolean): boolean {
  const s = stores.find((x) => x.crewId === crewId);
  if (!s) return false;
  if (on) return listAdd(s.store, listId, placeId, me, Date.now());
  return listRemove(s.store, listId, placeId, me);
}

/** Owner device: apply other members' newest edit across shared crews to the local place (SQLite + map + geofences). */
export async function pullCollabEdits(mine: Place[], stores: CollabStore[], me: string, save: (p: Place) => Promise<void>): Promise<void> {
  for (const p of mine) {
    if (p.owner !== me) continue;
    let best: SharedPlace | null = null;
    for (const s of stores) {
      const sp = readSharedPlace(s.store, p.id);
      if (!sp || sp.owner !== me) continue;
      if (Object.keys(collabDiff(p, sp)).length === 0) continue;
      if (!best || sp.lastEditedAt > best.lastEditedAt) best = sp;
    }
    if (best) await save({ ...collabAsPlace(best, p), sharedWith: p.sharedWith, visibility: p.visibility, createdAt: p.createdAt });
  }
}
