import { PLACE_TYPE_COLOR, TYPE_ICON, type Place, type PlaceType, PLACE_MAX_RADIUS_M, PLACE_MIN_RADIUS_M, PLACE_NAME_MAX, subscribersFor, validPlaceName, type ArrivalSubscription, type PlaceIcon } from './core';

/**
 * Shared editable places (D89). A crew doc map holds one flat key per place field (`p/<id>/<field>`), so concurrent
 * edits of different fields both survive and the same field is last-writer (Yjs map semantics). Every value carries
 * who wrote it and when ("last edited by"). Lists are sets of `l/<listId>/<placeId>` keys (add/remove never clash).
 * Pure: works on any Y.Map-like store.
 */
export interface StampedStore {
  get(key: string): unknown;
  set(key: string, v: unknown): unknown;
  delete(key: string): unknown;
  keys(): IterableIterator<string>;
}
export interface Stamped<T> { v: T; by: string; at: number }

export const COLLAB_NOTES_MAX = 280;
export const COLLAB_ICONS: readonly PlaceIcon[] = ['home', 'work', 'school', 'gym', 'heart', 'star', 'food', 'shop', 'car', 'tree'];

export interface SharedPlaceFields { name: string; lat: number; lng: number; radiusM: number; notes: string; icon: PlaceIcon }
export type SharedPlacePatch = Partial<SharedPlaceFields>;
/** Who may see/edit: `members` null = the whole crew, else only these device ids (plus the owner). */
export interface Audience { members: string[] | null }
export interface SharedPlace extends SharedPlaceFields {
  id: string; owner: string; audience: Audience;
  lastEditor: string; lastEditedAt: number;
}

const F = ['name', 'lat', 'lng', 'radiusM', 'notes', 'icon'] as const;
const k = (id: string, f: string) => `p/${id}/${f}`;

function stamped<T>(s: StampedStore, key: string): Stamped<T> | undefined {
  const x = s.get(key) as Stamped<T> | undefined;
  return x && typeof x === 'object' && 'v' in x ? x : undefined;
}

export function canView(owner: string, audience: Audience, me: string): boolean {
  return me === owner || audience.members === null || audience.members.includes(me);
}
export const canEdit = canView;
/** Only the owner stops sharing, changes the audience, or deletes. */
export const canUnshare = (owner: string, me: string): boolean => me === owner;

/** Validates and clamps a patch; drops invalid fields. */
export function cleanPatch(p: SharedPlacePatch): SharedPlacePatch {
  const o: SharedPlacePatch = {};
  if (p.name !== undefined && validPlaceName(p.name)) o.name = p.name.trim().slice(0, PLACE_NAME_MAX);
  if (typeof p.lat === 'number' && Math.abs(p.lat) <= 90) o.lat = p.lat;
  if (typeof p.lng === 'number' && Math.abs(p.lng) <= 180) o.lng = p.lng;
  if (typeof p.radiusM === 'number' && Number.isFinite(p.radiusM)) o.radiusM = Math.min(PLACE_MAX_RADIUS_M, Math.max(PLACE_MIN_RADIUS_M, Math.round(p.radiusM)));
  if (typeof p.notes === 'string') o.notes = p.notes.slice(0, COLLAB_NOTES_MAX);
  if (p.icon && COLLAB_ICONS.includes(p.icon)) o.icon = p.icon;
  return o;
}

/** Owner publishes a place to a crew doc (whole crew, or `members` only). */
export function sharePlace(s: StampedStore, owner: string, id: string, f: SharedPlaceFields, audience: Audience, now: number): void {
  s.set(k(id, 'owner'), { v: owner, by: owner, at: now });
  s.set(k(id, 'audience'), { v: audience, by: owner, at: now });
  const c = cleanPatch(f);
  for (const key of F) if (c[key] !== undefined) s.set(k(id, key), { v: c[key], by: owner, at: now });
}

export function readSharedPlace(s: StampedStore, id: string): SharedPlace | null {
  const owner = stamped<string>(s, k(id, 'owner'));
  const aud = stamped<Audience>(s, k(id, 'audience'));
  const name = stamped<string>(s, k(id, 'name'));
  const lat = stamped<number>(s, k(id, 'lat'));
  const lng = stamped<number>(s, k(id, 'lng'));
  if (!owner || !aud || !name || !lat || !lng) return null;
  const parts = [owner, aud, name, lat, lng, ...F.map((f) => stamped<unknown>(s, k(id, f)))].filter((x): x is Stamped<unknown> => !!x);
  const last = parts.reduce((a, b) => (b.at > a.at ? b : a));
  return {
    id, owner: owner.v, audience: aud.v, name: name.v, lat: lat.v, lng: lng.v,
    radiusM: stamped<number>(s, k(id, 'radiusM'))?.v ?? 150,
    notes: stamped<string>(s, k(id, 'notes'))?.v ?? '',
    icon: stamped<PlaceIcon>(s, k(id, 'icon'))?.v ?? 'star',
    lastEditor: last.by, lastEditedAt: last.at,
  };
}

export function sharedPlaceIds(s: StampedStore): string[] {
  const ids = new Set<string>();
  for (const key of s.keys()) if (key.startsWith('p/') && key.endsWith('/owner')) ids.add(key.slice(2, -6));
  return [...ids];
}

/** An editor changes fields. Returns the fields written; empty when not allowed or nothing valid. */
export function editSharedPlace(s: StampedStore, id: string, me: string, patch: SharedPlacePatch, now: number): string[] {
  const cur = readSharedPlace(s, id);
  if (!cur || !canEdit(cur.owner, cur.audience, me)) return [];
  const c = cleanPatch(patch);
  const done: string[] = [];
  for (const key of F) {
    const v = c[key];
    if (v === undefined || v === cur[key]) continue;
    s.set(k(id, key), { v, by: me, at: now });
    done.push(key);
  }
  return done;
}

/** Owner narrows/widens the audience. */
export function setAudience(s: StampedStore, id: string, me: string, audience: Audience, now: number): boolean {
  const cur = readSharedPlace(s, id);
  if (!cur || !canUnshare(cur.owner, me)) return false;
  s.set(k(id, 'audience'), { v: audience, by: me, at: now });
  return true;
}

/** Owner unshares: removes the place and its list memberships. */
export function unsharePlace(s: StampedStore, id: string, me: string): boolean {
  const cur = readSharedPlace(s, id);
  if (!cur || !canUnshare(cur.owner, me)) return false;
  for (const key of [...s.keys()]) if (key.startsWith(`p/${id}/`) || key.endsWith(`/${id}`) && key.startsWith('l/')) s.delete(key);
  return true;
}

/** Places this device may see in a crew doc. */
export function visiblePlaces(s: StampedStore, me: string): SharedPlace[] {
  return sharedPlaceIds(s).map((id) => readSharedPlace(s, id)).filter((p): p is SharedPlace => !!p && canView(p.owner, p.audience, me));
}

// --- named lists ---
export interface PlaceList { id: string; name: string; owner: string; placeIds: string[] }

export function createList(s: StampedStore, owner: string, id: string, name: string, now: number): boolean {
  if (!validPlaceName(name)) return false;
  s.set(`ln/${id}`, { v: { name: name.trim().slice(0, PLACE_NAME_MAX), owner }, by: owner, at: now });
  return true;
}
/** The maker manages a list; once they have left the crew, anyone in it may. */
export const canManageList = (list: { owner: string }, me: string, isMember: (id: string) => boolean): boolean => list.owner === me || !isMember(list.owner);

/** Renames a list; its maker stays the same. The caller checks `canManageList`. */
export function renameList(s: StampedStore, id: string, me: string, name: string, now: number): boolean {
  const cur = stamped<{ name: string; owner: string }>(s, `ln/${id}`);
  if (!cur || s.get(`lx/${id}`) || !validPlaceName(name)) return false;
  s.set(`ln/${id}`, { v: { ...cur.v, name: name.trim().slice(0, PLACE_NAME_MAX) }, by: me, at: now });
  return true;
}
/** Deletes a list and its entries, never the places. The `lx/` mark keeps it deleted when someone renamed it at the same moment. */
export function deleteList(s: StampedStore, id: string, me: string, now: number): boolean {
  if (!stamped(s, `ln/${id}`) || s.get(`lx/${id}`)) return false;
  s.set(`lx/${id}`, { v: 1, by: me, at: now });
  for (const key of [...s.keys()]) if (key === `ln/${id}` || key.startsWith(`l/${id}/`)) s.delete(key);
  return true;
}
/** Any crew member who can edit the place may add/remove it (lists are crew-wide). Add and remove never conflict. */
export function listAdd(s: StampedStore, listId: string, placeId: string, me: string, now: number): boolean {
  const p = readSharedPlace(s, placeId);
  if (!p || !stamped(s, `ln/${listId}`) || !canEdit(p.owner, p.audience, me)) return false;
  s.set(`l/${listId}/${placeId}`, { v: 1, by: me, at: now });
  return true;
}
export function listRemove(s: StampedStore, listId: string, placeId: string, me?: string): boolean {
  if (me !== undefined) {
    const p = readSharedPlace(s, placeId);
    if (p && !canEdit(p.owner, p.audience, me)) return false;
  }
  s.delete(`l/${listId}/${placeId}`);
  return true;
}
export function readLists(s: StampedStore, me: string): PlaceList[] {
  const out: PlaceList[] = [];
  const keys = [...s.keys()];
  for (const key of keys) {
    if (!key.startsWith('ln/')) continue;
    const id = key.slice(3);
    const h = stamped<{ name: string; owner: string }>(s, key);
    if (!h || s.get(`lx/${id}`)) continue;
    const placeIds = keys.filter((x) => x.startsWith(`l/${id}/`)).map((x) => x.slice(`l/${id}/`.length))
      .filter((pid) => { const p = readSharedPlace(s, pid); return !!p && canView(p.owner, p.audience, me); });
    out.push({ id, name: h.v.name, owner: h.v.owner, placeIds });
  }
  return out;
}

/** Arrival/leave on a shared place is announced only to members with their OWN subscription; sharing never subscribes. */
export function alertRecipients(subs: ArrivalSubscription[], mover: string, placeId: string, kind: 'arrive' | 'leave', t: number): string[] {
  return subscribersFor(subs, mover, { placeId, kind, t });
}

const ICON_TYPE: Record<PlaceIcon, PlaceType> = { home: 'home', work: 'work', school: 'school', gym: 'gym', heart: 'family', star: 'other', food: 'restaurant', shop: 'shop', car: 'other', tree: 'home2' };

/** A collab record as an ordinary Place (shown on the map, geofenced, navigable). `base` keeps type/colour the owner chose. */
export function collabAsPlace(sp: SharedPlace, base?: Place): Place {
  const type = base && TYPE_ICON[base.type] === sp.icon ? base.type : ICON_TYPE[sp.icon];
  return {
    id: sp.id, owner: sp.owner, name: sp.name, type, color: base?.color ?? PLACE_TYPE_COLOR[type], lat: sp.lat, lng: sp.lng,
    radiusM: sp.radiusM, sharedWith: [], icon: sp.icon, visibility: 'shared', createdAt: base?.createdAt ?? 0,
    ...(sp.notes ? { notes: sp.notes } : {}),
  };
}
/** Fields of an own place that differ from its collab record (owner pulls remote edits). */
export function collabDiff(p: Place, sp: SharedPlace): SharedPlacePatch {
  const d: SharedPlacePatch = {};
  if (p.name !== sp.name) d.name = sp.name;
  if (p.lat !== sp.lat) d.lat = sp.lat;
  if (p.lng !== sp.lng) d.lng = sp.lng;
  if (p.radiusM !== sp.radiusM) d.radiusM = sp.radiusM;
  if ((p.notes ?? '') !== sp.notes) d.notes = sp.notes;
  if (TYPE_ICON[p.type] !== sp.icon) d.icon = sp.icon;
  return d;
}
export function placeFields(p: Place): SharedPlaceFields {
  return { name: p.name, lat: p.lat, lng: p.lng, radiusM: p.radiusM, notes: p.notes ?? '', icon: TYPE_ICON[p.type] };
}
