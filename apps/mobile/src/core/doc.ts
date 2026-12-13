import * as Y from 'yjs';
import { normalizeAvatar, normalizeCar } from '@crewmap/shared/avatar';
import type { FriendReport } from '@crewmap/hazards';
import type { SignedHazardConfig } from '@crewmap/hazards';
import { collabAsPlace, placeForWire, placeFromWire, visiblePlaces, type ArrivalSubscription, type Place, type WirePlace } from '@crewmap/shared/places';
import { prunedKeys, type RoadEntries } from '@crewmap/shared/insight';
import type { Profile } from './store';

/**
 * Typed access to the circle's CRDT document. Only shared data lives here: profiles, shared places, friend reports,
 * stats summaries the owner allowed, arrival subscriptions, and owner-signed config. Private places never do.
 */
const CHANGE_COALESCE_MS = 150;

export class CircleDoc {
  readonly doc = new Y.Doc();
  readonly profiles = this.doc.getMap<Profile>('profiles');
  readonly places = this.doc.getMap<WirePlace>('places');
  readonly reports = this.doc.getMap<FriendReport>('reports');
  readonly subscriptions = this.doc.getMap<ArrivalSubscription>('subscriptions');
  readonly config = this.doc.getMap<SignedHazardConfig>('config');
  /** Crew road knowledge (D81): key -> [count x100, day]; each device writes only its own keys. */
  readonly road = this.doc.getMap<[number, number]>('road');
  /** Shared editable places and place lists (D89): flat stamped keys, see shared/places/collab. */
  readonly collab = this.doc.getMap<unknown>('collab');
  private profileCache = new Map<string, { raw: Profile; normalized: Profile }>();

  setProfile(p: Profile): void {
    const cur = this.profiles.get(p.deviceId);
    if (cur && JSON.stringify(cur) === JSON.stringify(p)) return;
    this.profiles.set(p.deviceId, p);
  }

  profile(id: string): Profile | null {
    const p = this.profiles.get(id);
    if (!p) return null;
    const hit = this.profileCache.get(id);
    if (hit && hit.raw === p) return hit.normalized;
    const normalized = { ...p, avatar: normalizeAvatar(p.avatar), car: normalizeCar(p.car) };
    this.profileCache.set(id, { raw: p, normalized });
    return normalized;
  }

  /** Places in this crew doc (normalized: friends may run older versions). */
  sharedPlaces(me = ''): Place[] {
    const out = new Map<string, Place>();
    for (const w of this.places.values()) if (w.visibility !== 'private') out.set(w.id, placeFromWire(w));
    // Shared editable records (D89) override the owner's read-only copy and honour their audience.
    if (me) for (const sp of visiblePlaces(this.collab as never, me)) out.set(sp.id, collabAsPlace(sp, out.get(sp.id)));
    return [...out.values()];
  }

  /** Writes the wire form (no `sharedWith`). Per-crew sharing is decided by the caller (`applyPlaceSharing`). */
  putPlace(p: Place): void {
    const wire = placeForWire(p);
    const cur = this.places.get(p.id);
    if (cur && JSON.stringify(cur) === JSON.stringify(wire)) return;
    this.places.set(p.id, wire);
  }

  removePlace(id: string): void {
    this.places.delete(id);
  }

  allReports(): FriendReport[] {
    return [...this.reports.values()];
  }

  /** Drop reports past their life (keeps the doc small). */
  pruneReports(isAlive: (r: FriendReport) => boolean): void {
    this.doc.transact(() => {
      for (const [id, r] of this.reports) if (!isAlive(r)) this.reports.delete(id);
    });
  }

  /** Writes this device's road-knowledge entries and drops decayed/over-cap keys (they leave the doc state). */
  putRoad(own: RoadEntries, nowMs: number): void {
    this.doc.transact(() => {
      for (const [k, v] of Object.entries(own)) {
        const cur = this.road.get(k);
        if (!cur || cur[0] !== v[0] || cur[1] !== v[1]) this.road.set(k, v);
      }
      for (const k of prunedKeys(Object.fromEntries(this.road), nowMs)) this.road.delete(k);
    });
  }

  /**
   * Coalesced: a sync burst (a catch-up replays dozens of updates) ran every listener's full rebuild (friends, places,
   * hazards) once per update; now once, CHANGE_COALESCE_MS after the first update of the burst.
   */
  onChange(cb: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const h = () => {
      timer ??= setTimeout(() => {
        timer = null;
        cb();
      }, CHANGE_COALESCE_MS);
    };
    this.doc.on('update', h);
    return () => {
      this.doc.off('update', h);
      if (timer) clearTimeout(timer);
    };
  }
}
