import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { requireOptionalNativeModule } from 'expo';
import type { Fix, HeadingReading, LocationService, PermissionState, SamplingProfile } from '../contracts';
import { LocationRequestGate } from './gate';

export const LOCATION_TASK = 'crewmap-loc-bg';
const LEGACY_LOCATION_TASK = 'crewmap-location';

const listeners = new Set<(fixes: Fix[]) => void>();
/** Fixes that arrive before any listener is attached (headless start) are held briefly. */
let pending: Fix[] = [];

function toFix(l: Location.LocationObject): Fix {
  return {
    t: l.timestamp,
    lat: l.coords.latitude,
    lng: l.coords.longitude,
    accuracy: l.coords.accuracy ?? 999,
    speed: l.coords.speed !== null && l.coords.speed >= 0 ? l.coords.speed : null,
    heading: l.coords.heading !== null && l.coords.heading >= 0 ? l.coords.heading : null,
    altitude: l.coords.altitude ?? null,
  };
}

let legacyChecked = false;

function deliver(fixes: Fix[]): void {
  if (fixes.length === 0) return;
  if (listeners.size === 0) {
    pending = [...pending, ...fixes].slice(-500);
    return;
  }
  for (const l of listeners) l(fixes);
}

// Must run at module load (global scope) so the OS can deliver background fixes to a headless JS context.
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
  if (error || !data) return;
  deliver(data.locations.map(toFix));
});

/**
 * Adaptive sampling (docs/BATTERY.md). expo-location maps Lowest → PRIORITY_LOW_POWER (Wi-Fi/cell, no GNSS),
 * Balanced/Low → BALANCED, High+ → HIGH_ACCURACY. Our patch (patches/expo-location@58.0.22.patch) sets
 * maxUpdateDelay = `deferredUpdatesInterval` while backgrounded, so the fused provider batches fixes in hardware
 * and wakes the CPU once per batch; on resume it re-requests immediate delivery and flushes. Still: no GNSS at all — movement is detected by activity transitions
 * and a re-armed "here" geofence (tracking.ts), this request only keeps the foreground service and a coarse heartbeat.
 */
export const PROFILES: Record<SamplingProfile, Location.LocationTaskOptions> = {
  navigating: { accuracy: Location.LocationAccuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
  driving: { accuracy: Location.LocationAccuracy.High, timeInterval: 2000, distanceInterval: 5 },
  walking: { accuracy: Location.LocationAccuracy.Balanced, timeInterval: 30_000, distanceInterval: 30, deferredUpdatesInterval: 60_000 },
  still: { accuracy: Location.LocationAccuracy.Lowest, timeInterval: 300_000, distanceInterval: 100, deferredUpdatesInterval: 900_000 },
};

const perm = (s: Location.PermissionStatus): PermissionState =>
  s === Location.PermissionStatus.GRANTED ? 'granted' : s === Location.PermissionStatus.DENIED ? 'denied' : 'undetermined';

/** expo-location with patches/expo-location@58.0.22.patch (D129): whether the location foreground service runs. */
const expoLocation = requireOptionalNativeModule<{
  foregroundServiceStateAsync?: (waitMs: number) => Promise<{ promoted: boolean; appForegrounded: boolean }>;
}>('ExpoLocation');

/** Single owner of the OS request: re-requests only when the effective options change. */
const gate = new LocationRequestGate();
/** Serializes start/stop so overlapping calls can't interleave a stop+start. */
let chain: Promise<void> = Promise.resolve();
const serial = (fn: () => Promise<void>): Promise<void> => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
};

export const androidLocation: LocationService = {
  foregroundPermission: async () => perm((await Location.getForegroundPermissionsAsync()).status),
  requestForeground: async () => perm((await Location.requestForegroundPermissionsAsync()).status),
  backgroundPermission: async () => perm((await Location.getBackgroundPermissionsAsync()).status),
  requestBackground: async () => perm((await Location.requestBackgroundPermissionsAsync()).status),
  current: async (opts) => {
    try {
      const accuracy = opts?.coarse ? Location.LocationAccuracy.Balanced : Location.LocationAccuracy.High;
      const req = Location.getCurrentPositionAsync({ accuracy });
      if (opts?.coarse || opts?.timeoutMs !== undefined) {
        void req.catch(() => undefined);
        let timer: ReturnType<typeof setTimeout> | null = null;
        const got = await Promise.race([
          req,
          new Promise<null>((r) => {
            timer = setTimeout(() => r(null), opts.timeoutMs ?? 15_000);
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
        if (got) return toFix(got);
        if (opts?.coarse) return null;
        const last = await Location.getLastKnownPositionAsync();
        return last ? toFix(last) : null;
      }
      return toFix(await req);
    } catch {
      const last = await Location.getLastKnownPositionAsync();
      return last ? toFix(last) : null;
    }
  },
  startBackground: (profile, notification) =>
    serial(async () => {
      const options: Location.LocationTaskOptions = {
        ...PROFILES[profile],
        pausesUpdatesAutomatically: false,
        foregroundService: {
          notificationTitle: notification.title,
          notificationBody: notification.body,
          // Omit notificationColor so LocationTaskService keeps setColorized(false): colorized FGS notifications
          // are promoted above silent/minimal notifications on Android instead of staying collapsed at the bottom.
          killServiceOnDestroy: false,
        },
      };
      if (!legacyChecked) {
        legacyChecked = true;
        if (await Location.hasStartedLocationUpdatesAsync(LEGACY_LOCATION_TASK).catch(() => false)) {
          await Location.stopLocationUpdatesAsync(LEGACY_LOCATION_TASK).catch(() => undefined);
        }
      }
      const running = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
      // Identical options: nothing to do (expo re-creates the request and foreground service on every call).
      if (!gate.needsStart(options, running)) return;
      await Location.startLocationUpdatesAsync(LOCATION_TASK, options);
      // Backgrounded, a start only counts once the service really runs: the patched module changes a running request
      // in place, or tries a start under an Android 12+ exemption that may be refused (the request then runs throttled
      // until the next foreground). Not recorded as started: the foreground retry re-applies and starts the service.
      const s = await expoLocation?.foregroundServiceStateAsync?.(3000).catch(() => null);
      if (LocationRequestGate.refused(s)) {
        gate.forget();
        throw new Error('foreground service refused in the background');
      }
      gate.started(options, Date.now());
    }),
  stopBackground: () =>
    serial(async () => {
      if (!legacyChecked) {
        legacyChecked = true;
        if (await Location.hasStartedLocationUpdatesAsync(LEGACY_LOCATION_TASK).catch(() => false)) {
          await Location.stopLocationUpdatesAsync(LEGACY_LOCATION_TASK).catch(() => undefined);
        }
      }
      if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) {
        await Location.stopLocationUpdatesAsync(LOCATION_TASK);
      }
      gate.stopped(Date.now());
    }),
  servicesEnabled: () => Location.hasServicesEnabledAsync().catch(() => true),
  // FLP's cached position: no GNSS, no scan (often refreshed by other apps for free).
  lastKnown: async (maxAgeMs) => {
    const l = await Location.getLastKnownPositionAsync({ maxAge: maxAgeMs }).catch(() => null);
    return l ? toFix(l) : null;
  },
  // FLP never pauses a running request.
  resume: async (_profile) => undefined,
  isBackgroundRunning: () => Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false),
  requestChurn: (windowMs) => gate.churn(Date.now(), windowMs),
  onFixes: (cb) => {
    listeners.add(cb);
    if (pending.length > 0) {
      const p = pending;
      pending = [];
      cb(p);
    }
    return () => listeners.delete(cb);
  },
  watchHeading: (cb: (r: HeadingReading) => void) => {
    let sub: Location.LocationSubscription | null = null;
    let stopped = false;
    Location.watchHeadingAsync((h) => {
      // Android accuracy is the sensor status 0–3: drop 0 (unreliable) and 1 (low). iOS (degrees of error): CONTRACT.md.
      if (h.accuracy < 2) return;
      const isTrue = h.trueHeading >= 0;
      const deg = isTrue ? h.trueHeading : h.magHeading;
      if (!(deg >= 0)) return;
      cb({ t: Date.now(), deg, isTrue });
    })
      .then((s) => {
        if (stopped) s.remove();
        else sub = s;
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      sub?.remove();
    };
  },
};
