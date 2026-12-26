import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import type { GeofenceService } from '../contracts';

export const GEOFENCE_TASK = 'crewmap-geofence';

/** iOS CoreLocation hard limit is 20 monitored regions per app. */
export const MAX_GEOFENCES_IOS = 20;

type GeofenceEvent = { id: string; kind: 'enter' | 'exit'; t: number };
const listeners = new Set<(e: GeofenceEvent) => void>();
let pending: GeofenceEvent[] = [];

TaskManager.defineTask<{ eventType: Location.GeofencingEventType; region: Location.LocationRegion }>(
  GEOFENCE_TASK,
  async ({ data, error }) => {
    if (error || !data?.region.identifier) return;
    const e: GeofenceEvent = {
      id: data.region.identifier,
      kind: data.eventType === Location.GeofencingEventType.Enter ? 'enter' : 'exit',
      t: Date.now(),
    };
    if (listeners.size === 0) pending = [...pending, e].slice(-100);
    for (const l of listeners) l(e);
  },
);

let appliedKey: string | null = null;
let chain: Promise<void> = Promise.resolve();
const serial = (fn: () => Promise<void>): Promise<void> => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
};

export const iosGeofence: GeofenceService = {
  set: (regions) =>
    serial(async () => {
      const capped = regions.slice(0, MAX_GEOFENCES_IOS);
      const key = capped.map((r) => `${r.id}:${r.lat.toFixed(5)},${r.lng.toFixed(5)}:${Math.round(r.radiusM)}`).join('|');
      let started: boolean | null;
      try {
        started = await Location.hasStartedGeofencingAsync(GEOFENCE_TASK);
      } catch {
        started = null;
      }
      if (started !== null && key === appliedKey && (capped.length === 0 ? !started : started)) return;
      appliedKey = null;
      if (capped.length === 0) {
        if (started !== false) {
          await Location.stopGeofencingAsync(GEOFENCE_TASK).catch(() => undefined);
        }
        appliedKey = key;
        return;
      }
      await Location.startGeofencingAsync(
        GEOFENCE_TASK,
        capped.map((r) => ({
          identifier: r.id,
          latitude: r.lat,
          longitude: r.lng,
          radius: Math.max(100, r.radiusM),
          notifyOnEnter: true,
          notifyOnExit: true,
        })),
      );
      appliedKey = key;
    }),
  clear: () =>
    serial(async () => {
      await Location.stopGeofencingAsync(GEOFENCE_TASK).catch(() => undefined);
      appliedKey = null;
    }),
  onEvent: (cb) => {
    listeners.add(cb);
    if (pending.length > 0) {
      const p = pending;
      pending = [];
      for (const e of p) cb(e);
    }
    return () => listeners.delete(cb);
  },
};
