import { DeviceMotion } from 'expo-sensors';
import type { MotionService } from '../contracts';

/**
 * iOS motion adapter: uses expo-sensors DeviceMotion for gravity-removed linear acceleration (IMU).
 * Drive/walk transitions fall back cleanly to GPS speed in shared tracking when CoreMotion activity isn't active.
 */
export const iosMotion: MotionService = {
  permission: async () => 'granted',
  request: async () => 'granted',
  startActivity: async () => undefined,
  stopActivity: async () => undefined,
  lastActivity: () => null,
  onActivity: () => () => undefined,
  startImu: (hz, cb) => {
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
