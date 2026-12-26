import * as Notifications from 'expo-notifications';
import type { NotificationPermission, PermissionState } from '../contracts';

const perm = (s: Notifications.PermissionStatus): PermissionState =>
  s === Notifications.PermissionStatus.GRANTED ? 'granted' : s === Notifications.PermissionStatus.DENIED ? 'denied' : 'undetermined';

export const iosNotifications: NotificationPermission = {
  permission: async () => perm((await Notifications.getPermissionsAsync()).status),
  request: async () =>
    perm(
      (
        await Notifications.requestPermissionsAsync({
          ios: { allowAlert: true, allowBadge: false, allowSound: true },
        })
      ).status,
    ),
};
