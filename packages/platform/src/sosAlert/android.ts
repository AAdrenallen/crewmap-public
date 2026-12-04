import { Linking } from 'react-native';
import type { SosAlertService } from '../contracts';
import { native } from '../native';

/**
 * Crewmate SOS as an incoming-call style alert (Kotlin `SosAlert` + `SosAlertActivity`, D80): a MAX-priority
 * notification on the `sosAlarm` channel with a full-screen intent to a lock-screen activity. On an older binary the
 * native calls are missing and `available()` is false, so the caller keeps the expo-notifications alarm.
 */
export const androidSosAlert: SosAlertService = {
  available: () => typeof native.sosShow === 'function',
  canFullScreen: () => native.sosCanFullScreen?.() ?? false,
  requestFullScreen: () => native.sosRequestFullScreen?.() ?? false,
  hasDndAccess: () => native.sosHasDndAccess?.() ?? false,
  requestDndAccess: () => {
    if (native.sosRequestDndAccess) return native.sosRequestDndAccess();
    void Linking.sendIntent('android.settings.NOTIFICATION_POLICY_ACCESS_SETTINGS').catch(() => undefined);
    return true;
  },
  show: (a) => {
    try {
      return native.sosShow?.(JSON.stringify(a)) ?? false;
    } catch {
      return false;
    }
  },
  cancel: (key) => {
    try {
      native.sosCancel?.(key);
    } catch {
      // Older binary or notification already gone.
    }
  },
};
