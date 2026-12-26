import * as Notifications from 'expo-notifications';
import type { SosAlertService } from '../contracts';

/**
 * iOS SOS adapter (sosAlert/ios/CONTRACT.md):
 * - No full-screen intent or unapproved Critical Alerts entitlement on iOS; `show()` returns false so `core/sos.ts`
 *   posts through `notify(..., { channel: 'sos', identifier: 'sos-<key>' })` with `CATEGORY.sos` (Route / Mute /
 *   Dismiss) and `timeSensitive` interruption level (when signed with the capability).
 * - `cancel(key)` dismisses the delivered `sos-<key>` notification identically across both OSes.
 */
export const iosSosAlert: SosAlertService = {
  available: () => true,
  canFullScreen: () => false,
  requestFullScreen: () => false,
  hasDndAccess: () => false,
  requestDndAccess: () => false,
  show: () => false,
  cancel: (key) => {
    void Notifications.dismissNotificationAsync(`sos-${key}`).catch(() => undefined);
  },
};
