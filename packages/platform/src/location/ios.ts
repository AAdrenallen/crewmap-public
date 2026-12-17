import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import type { Fix, LocationService, PermissionState, SamplingProfile } from '../contracts';
import { LocationRequestGate } from './gate';

export const LOCATION_TASK = 'crewmap-location';

const listeners = new Set<(fixes: Fix[]) => void>();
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

function deliver(fixes: Fix[]): void {
  if (fixes.length === 0) return;
  if (listeners.size === 0) {
    pending = [...pending, ...fixes].slice(-500);
    return;
  }
  for (const l of listeners) l(fixes);
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
  if (error || !data) return;
  deliver(data.locations.map(toFix));
});

/**
 * Battery-thrifty iOS CoreLocation profiles:
 * - `walking` enables `pausesUpdatesAutomatically: true` so iOS powers down GNSS when stationary; `still` keeps
 *   a never-paused kilometre-accuracy request so the process (and its sentinel socket) stays alive. Both hide the
 *   blue background-location pill (`showsBackgroundLocationIndicator: false`).
 * - `driving` & `navigating` use `AutomotiveNavigation` so iOS keeps fixes continuous during trips.
 */
export const IOS_PROFILES: Record<SamplingProfile, Location.LocationTaskOptions> = {
  navigating: {
    accuracy: Location.LocationAccuracy.BestForNavigation,
    timeInterval: 1000,
    distanceInterval: 0,
    pausesUpdatesAutomatically: false,
    activityType: Location.ActivityType.AutomotiveNavigation,
    showsBackgroundLocationIndicator: true,
  },
  driving: {
    accuracy: Location.LocationAccuracy.High,
    timeInterval: 2000,
    distanceInterval: 5,
    pausesUpdatesAutomatically: false,
    activityType: Location.ActivityType.AutomotiveNavigation,
    showsBackgroundLocationIndicator: true,
  },
  walking: {
    accuracy: Location.LocationAccuracy.Balanced,
    timeInterval: 30_000,
    distanceInterval: 30,
    deferredUpdatesInterval: 60_000,
    deferredUpdatesDistance: 50,
    pausesUpdatesAutomatically: true,
    activityType: Location.ActivityType.Fitness,
    showsBackgroundLocationIndicator: false,
  },
  still: {
    // Never auto-paused: a paused request lets iOS suspend the app, which kills the sentinel relay socket (engine.ts),
    // and the free-account sideload build has no APNs to wake it. Kilometre accuracy keeps GNSS off (cell/Wi-Fi only);
    // deferred distance/interval batches background wakes. Unverified on a real iPhone (docs/PROGRESS.md).
    accuracy: Location.LocationAccuracy.Low,
    timeInterval: 300_000,
    distanceInterval: 100,
    deferredUpdatesInterval: 900_000,
    deferredUpdatesDistance: 100,
    pausesUpdatesAutomatically: false,
    activityType: Location.ActivityType.Fitness,
    showsBackgroundLocationIndicator: false,
  },
};

const perm = (s: Location.PermissionStatus): PermissionState =>
  s === Location.PermissionStatus.GRANTED ? 'granted' : s === Location.PermissionStatus.DENIED ? 'denied' : 'undetermined';

const gate = new LocationRequestGate();
/** Options of the running request (for `resume`). */
let activeOptions: Location.LocationTaskOptions | null = null;
let chain: Promise<void> = Promise.resolve();
const serial = (fn: () => Promise<void>): Promise<void> => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
};

export const iosLocation: LocationService = {
  foregroundPermission: async () => perm((await Location.getForegroundPermissionsAsync()).status),
  requestForeground: async () => perm((await Location.requestForegroundPermissionsAsync()).status),
  backgroundPermission: async () => perm((await Location.getBackgroundPermissionsAsync()).status),
  requestBackground: async () => {
    const fg = await Location.getForegroundPermissionsAsync();
    if (fg.status !== Location.PermissionStatus.GRANTED) {
      const req = await Location.requestForegroundPermissionsAsync();
      if (req.status !== Location.PermissionStatus.GRANTED) return perm(req.status);
    }
    return perm((await Location.requestBackgroundPermissionsAsync()).status);
  },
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
  startBackground: (profile) =>
    serial(async () => {
      const options = IOS_PROFILES[profile];
      const running = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
      if (!gate.needsStart(options, running)) return;
      await Location.startLocationUpdatesAsync(LOCATION_TASK, options);
      gate.started(options, Date.now());
      activeOptions = options;
    }),
  stopBackground: () =>
    serial(async () => {
      if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) {
        await Location.stopLocationUpdatesAsync(LOCATION_TASK);
      }
      gate.stopped(Date.now());
      activeOptions = null;
    }),
  servicesEnabled: () => Location.hasServicesEnabledAsync().catch(() => true),
  lastKnown: async (maxAgeMs) => {
    const l = await Location.getLastKnownPositionAsync({ maxAge: maxAgeMs }).catch(() => null);
    return l ? toFix(l) : null;
  },
  // `pausesUpdatesAutomatically` (still / walking) lets CoreLocation pause a stationary phone, and it never resumes
  // on its own. Re-applying the same options re-runs expo's setOptions → startUpdatingLocation, which resumes it;
  // the gate would skip that as "unchanged", so this bypasses it.
  resume: (profile) =>
    serial(async () => {
      if (!(await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false))) return;
      // After a relaunch the native task is restored from its saved config before JS has started it: use the profile.
      const options = activeOptions ?? IOS_PROFILES[profile];
      await Location.startLocationUpdatesAsync(LOCATION_TASK, options);
      gate.started(options, Date.now());
      activeOptions = options;
    }),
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
  watchHeading: (cb) => {
    let alive = true;
    let sub: Location.LocationSubscription | null = null;
    void Location.watchHeadingAsync((h) => {
      // CLHeading.headingAccuracy is degrees of error (<0 invalid, >35 uncalibrated).
      if (!alive || h.accuracy < 0 || h.accuracy > 35) return;
      const isTrue = h.trueHeading >= 0;
      const deg = isTrue ? h.trueHeading : h.magHeading;
      if (deg >= 0) cb({ t: Date.now(), deg, isTrue });
    })
      .then((s) => {
        if (alive) sub = s;
        else s.remove();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      sub?.remove();
    };
  },
};
