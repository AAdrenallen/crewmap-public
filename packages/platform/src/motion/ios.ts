import { startSteps } from './steps';
import { DeviceMotion } from 'expo-sensors';
import type { Activity } from '@crewmap/shared/driving';
import type { ActivityReading, MotionService } from '../contracts';
import { nativeIos } from '../nativeIos';
import { imuSamples, imuSourceKind } from '../nativeCaps';

const VALID_ACTIVITIES = new Set<Activity>(['still', 'walking', 'running', 'cycling', 'automotive', 'unknown']);
const toReading = (r: { activity: string; confidence: number; t: number } | null): ActivityReading | null => {
  if (!r) return null;
  const activity = VALID_ACTIVITIES.has(r.activity as Activity) ? (r.activity as Activity) : 'unknown';
  return { t: r.t, activity, confidence: r.confidence };
};

/**
 * iOS motion adapter:
 * - Hardware Apple M-coprocessor `CMMotionActivityManager` (via CrewmapPlatformModule.swift) for zero-GPS
 *   drive/walk/still transitions, gracefully no-op'ing on older IPA binaries.
 * - `expo-sensors` DeviceMotion for gravity-removed linear acceleration (IMU).
 */
export const iosMotion: MotionService = {
  permission: async () => (nativeIos?.activityPermission ? nativeIos.activityPermission() : 'granted'),
  request: async () => {
    if (nativeIos?.requestActivityPermission) {
      return nativeIos.requestActivityPermission().catch(() => 'denied');
    }
    return 'granted';
  },
  startActivity: async (intervalMs) => {
    if (nativeIos?.startActivityUpdates) {
      await nativeIos.startActivityUpdates(Math.round(intervalMs)).catch(() => false);
    }
  },
  stopActivity: async () => {
    if (nativeIos?.stopActivityUpdates) {
      await nativeIos.stopActivityUpdates().catch(() => false);
    }
  },
  lastActivity: () => (nativeIos?.getLastActivity ? toReading(nativeIos.getLastActivity()) : null),
  onActivity: (cb) => {
    if (!nativeIos?.addListener) return () => undefined;
    const sub = nativeIos.addListener('onActivity', (e) => {
      const r = toReading(e);
      if (r) cb(r);
    });
    return () => sub.remove();
  },
  startSteps,
  startImu: (hz, cb) => {
    const attempt = <T>(f: () => T, fallback: T): T => {
      try {
        return f();
      } catch {
        return fallback;
      }
    };
    // Prefer native accelerometer-only batched IMU (avoids 9-axis Gyro+Mag fusion and sends 4 batches/s instead of 20/s).
    const mod = nativeIos;
    if (mod && imuSourceKind(mod, attempt(() => mod.imuSource?.() ?? null, null)) === 'native') {
      const sub = mod.addListener('onImu', (b) => {
        for (const [t, m] of imuSamples(b)) cb(t, m);
      });
      if (attempt(() => mod.imuStart!(hz), false)) {
        return () => {
          sub.remove();
          try {
            mod.imuStop?.();
          } catch {
            // Module already torn down.
          }
        };
      }
      sub.remove();
    }
    DeviceMotion.setUpdateInterval(Math.max(20, Math.round(1000 / Math.max(1, hz))));
    const sub = DeviceMotion.addListener((m) => {
      const a = m.acceleration;
      if (!a) return;
      const mag = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
      cb(Date.now(), mag);
    });
    return () => sub.remove();
  },
};
