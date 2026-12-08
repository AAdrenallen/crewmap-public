import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { platform } from '@crewmap/platform';
import { lang, t } from '@crewmap/shared/i18n';
import { ACTION, CATEGORY, categoryFor, type NotifData } from './notifRoutes';
import { isBackgroundQuietDriving } from './freeDrive';

const SAFETY_NOTIF_TYPES = new Set(['sos', 'crash', 'checkIn', 'checkInAlert']);

/** Local notifications for everything computed on-device (arrivals, emotes, crash, moments). */
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const rawType = (notification.request.content.data as { type?: unknown } | undefined)?.type;
    const isSafety = typeof rawType === 'string' && SAFETY_NOTIF_TYPES.has(rawType);
    if (!isSafety && isBackgroundQuietDriving()) {
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    }
    return {
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    };
  },
});

let readyLang: string | null = null;
let pending: Promise<void> | null = null;

async function applyLocale(): Promise<void> {
  const l = lang();
  const CREW_GROUP = 'crewmap-alerts';
  const BG_GROUP = 'crewmap-background';
  if (Platform.OS === 'android') {
    // Separate notification groups so the Android-required background location service never mixes with real CrewMap alerts.
    await Notifications.setNotificationChannelGroupAsync(CREW_GROUP, { name: t('notif.groupCrew') }).catch(() => undefined);
    await Notifications.setNotificationChannelGroupAsync(BG_GROUP, { name: t('notif.groupBg') }).catch(() => undefined);
    // Circle events (invites, messages, emotes, asks) pop up as heads-up banners. A channel's importance can't be raised after it
    // exists, so the old default-importance 'circle' channel is replaced by 'crew'.
    await Notifications.deleteNotificationChannelAsync('circle').catch(() => undefined);
    await Notifications.setNotificationChannelAsync('crew', { name: t('notif.chanCircle'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 250, 150, 250], lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE });
    // Android requires a foreground-service notification for reliable background driving detection & live location sharing.
    // Pre-create expo-location's channels in their own Background group at MIN importance (silent, no status-bar icon,
    // hidden on lock screen, collapsed at the very bottom of the notification shade).
    const quiet = {
      groupId: BG_GROUP,
      importance: Notifications.AndroidImportance.MIN,
      sound: null,
      vibrationPattern: [0],
      showBadge: false,
      enableVibrate: false,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.SECRET,
    };
    const pkg = Constants.expoConfig?.android?.package;
    const scopeKey = (Constants.manifest2?.extra as { scopeKey?: string } | undefined)?.scopeKey;
    if (pkg) await Notifications.deleteNotificationChannelAsync(`${pkg}:crewmap-location`).catch(() => undefined);
    await Notifications.setNotificationChannelAsync('expo.location.next.notification.channel', { name: t('notif.sharing'), ...quiet }).catch(() => undefined);
    if (pkg) await Notifications.setNotificationChannelAsync(`${pkg}:crewmap-loc-bg`, { name: t('notif.sharing'), ...quiet }).catch(() => undefined);
    if (scopeKey && scopeKey !== pkg) {
      await Notifications.setNotificationChannelAsync(`${scopeKey}:crewmap-loc-bg`, { name: t('notif.sharing'), ...quiet }).catch(() => undefined);
    }
    // Same circle messages without sound or vibration (chat while driving).
    await Notifications.setNotificationChannelAsync('circleQuiet', { name: t('notif.chanQuiet'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.LOW, sound: null, vibrationPattern: [0] });
    // Crewmates' SOS (D77): max importance, alarm audio (rings through silent mode), DND bypass when access is granted,
    // shown in full on the lock screen. A channel's settings are fixed once created, so this is a new id.
    await Notifications.setNotificationChannelAsync('sosAlarm', {
      name: t('notif.chanSos'),
      groupId: CREW_GROUP,
      importance: Notifications.AndroidImportance.MAX,
      bypassDnd: true,
      // No `sound` key: the channel gets the system default sound with these attributes. 'default' is looked up as a
      // res/raw file, which does not exist (expo-notifications logs a console.error on every locale sync).
      audioAttributes: { usage: Notifications.AndroidAudioUsage.ALARM, contentType: Notifications.AndroidAudioContentType.SONIFICATION },
      vibrationPattern: [0, 800, 300, 800, 300, 800, 300, 800],
      enableVibrate: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    }).catch(() => undefined);
    // Arrival chip (D122): quiet, but shown on the lock screen (names + times only).
    await Notifications.setNotificationChannelAsync('arrivals', { name: t('chip.channel'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.LOW, sound: null, vibrationPattern: [0], showBadge: false, lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC }).catch(() => undefined);
    await Notifications.setNotificationChannelAsync('alerts', { name: t('notif.chanAlerts'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 400, 200, 400] });
  }
  const bg = { opensAppToForeground: false };
  await Notifications.setNotificationCategoryAsync(CATEGORY.chat, [
    { identifier: ACTION.reply, buttonTitle: t('notif.reply'), textInput: { submitButtonTitle: t('chat.send'), placeholder: t('notif.replyHint') }, options: bg },
    { identifier: ACTION.markRead, buttonTitle: t('notif.markRead'), options: bg },
  ]);
  await Notifications.setNotificationCategoryAsync(CATEGORY.arrival, [{ identifier: ACTION.navigate, buttonTitle: t('notif.navigate'), options: { opensAppToForeground: true } }]);
  await Notifications.setNotificationCategoryAsync(CATEGORY.emote, [
    { identifier: ACTION.sendBack, buttonTitle: t('notif.sendBack'), options: bg },
    { identifier: ACTION.pingThink, buttonTitle: t('notif.pingThink'), options: bg },
    { identifier: ACTION.pingOmw, buttonTitle: t('notif.pingOmw'), options: bg },
  ]);
  // Navigation overlay: close it, or switch it off for good (iOS notification buttons; Android only gets the ask).
  await Notifications.setNotificationCategoryAsync(CATEGORY.overlay, [
    { identifier: ACTION.overlayClose, buttonTitle: t('ovl.close'), options: bg },
    { identifier: ACTION.overlayOff, buttonTitle: t('ovl.always'), options: { ...bg, isDestructive: true } },
  ]);
  await Notifications.setNotificationCategoryAsync(CATEGORY.overlayAsk, [{ identifier: ACTION.overlayOff, buttonTitle: t('ovl.always'), options: { ...bg, isDestructive: true } }]);
  // Safety check-in (D66): one big answer, from the lock screen too.
  await Notifications.setNotificationCategoryAsync(CATEGORY.checkIn, [{ identifier: ACTION.imOk, buttonTitle: t('checkIn.ok'), options: bg }]);
  // Passenger Co-Pilot quick-actions on iOS (replaces Android's floating bubble when backgrounded).
  await Notifications.setNotificationCategoryAsync(CATEGORY.copilot, [
    { identifier: ACTION.copilotBrake, buttonTitle: t('cv.spot.brake'), options: bg },
    { identifier: ACTION.copilotPothole, buttonTitle: t('cv.spot.pothole'), options: bg },
    { identifier: ACTION.copilotOpen, buttonTitle: t('cp.title'), options: { opensAppToForeground: true } },
  ]);
  readyLang = l;
}

/** Creates channels and action categories in the current app language; redoes them when the language changed. */
export async function syncNotificationLocale(): Promise<void> {
  if (readyLang === lang()) return;
  pending ??= applyLocale().finally(() => {
    pending = null;
  });
  await pending;
  if (readyLang !== lang()) await syncNotificationLocale();
}

export function notificationsPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  return platform.notifications.permission();
}

export async function requestNotifications(): Promise<'granted' | 'denied' | 'undetermined'> {
  const r = await platform.notifications.request();
  void syncNotificationLocale().catch(() => undefined);
  return r;
}

export async function notify(title: string, body: string, opts: { channel?: 'circle' | 'alerts' | 'sos'; data?: NotifData; silent?: boolean; identifier?: string } = {}): Promise<void> {
  // Never pop non-safety notifications when the user is driving with CrewMap closed in the background.
  const isSafety = opts.channel === 'sos' || (opts.data?.type !== undefined && SAFETY_NOTIF_TYPES.has(opts.data.type));
  if (!isSafety && isBackgroundQuietDriving()) return;
  await syncNotificationLocale();
  const channel = opts.silent && (opts.channel ?? 'circle') === 'circle' ? 'circleQuiet' : (opts.channel ?? 'circle') === 'circle' ? 'crew' : opts.channel === 'sos' ? 'sosAlarm' : 'alerts';
  const data = opts.data ?? {};
  const categoryIdentifier = categoryFor(data);
  // Same identifier = the earlier notification is replaced (one per conversation / repeated emote).
  await Notifications.scheduleNotificationAsync({
    ...(opts.identifier ? { identifier: opts.identifier } : {}),
    content: {
      title,
      body,
      data: { ...data },
      ...(opts.channel === 'sos' ? { priority: Notifications.AndroidNotificationPriority.MAX, sticky: true } : {}),
      ...(categoryIdentifier ? { categoryIdentifier } : {}),
      ...(Platform.OS === 'ios'
        ? {
            sound: opts.silent ? false : 'default',
            interruptionLevel: opts.channel === 'sos' ? 'timeSensitive' : opts.silent ? 'passive' : 'active',
          }
        : opts.silent
          ? { sound: false }
          : {}),
    },
    trigger: Platform.OS === 'android' ? ({ channelId: channel } as Notifications.NotificationTriggerInput) : null,
  });
}

/**
 * A local notification at a future time (D115 leave reminders). Same identifier = replaces the earlier one. Android
 * may deliver it a little late without the exact-alarm permission; callers schedule an earlier heads-up for that.
 */
export async function notifyAt(identifier: string, at: number, title: string, body: string, opts: { data?: NotifData; silent?: boolean } = {}): Promise<void> {
  if (at <= Date.now() || isBackgroundQuietDriving()) return;
  await syncNotificationLocale();
  await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title,
      body,
      data: { ...(opts.data ?? {}) },
      ...(Platform.OS === 'ios' ? { sound: opts.silent ? false : 'default', interruptionLevel: opts.silent ? 'passive' : 'active' } : opts.silent ? { sound: false } : {}),
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(at),
      ...(Platform.OS === 'android' ? { channelId: opts.silent ? 'circleQuiet' : 'crew' } : {}),
    },
  });
}

/** An ongoing (sticky, silent) notification on the 'arrivals' channel; same identifier = updated in place (D122). */
export async function postOngoing(identifier: string, title: string, body: string, data?: NotifData): Promise<void> {
  if (isBackgroundQuietDriving()) return;
  await syncNotificationLocale();
  const categoryIdentifier = data ? categoryFor(data) : undefined;
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title,
      body,
      ...(data ? { data: { ...data } } : {}),
      ...(categoryIdentifier ? { categoryIdentifier } : {}),
      sticky: true,
      autoDismiss: false,
      sound: false,
      priority: Notifications.AndroidNotificationPriority.LOW,
      ...(Platform.OS === 'ios' ? { interruptionLevel: 'passive' } : {}),
    },
    trigger: Platform.OS === 'android' ? ({ channelId: 'arrivals' } as Notifications.NotificationTriggerInput) : null,
  });
}

export async function clearOngoing(identifier: string): Promise<void> {
  await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
}

/** Cancel a scheduled notification and remove it if it was already shown. */
export async function cancelNotif(identifier: string, dismiss = true): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  if (dismiss) await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
}

/** After the overlay is closed by hand: a quiet prompt that can switch it off for good (ignoring it means "this time only"). */
export async function postOverlayAsk(): Promise<void> {
  await syncNotificationLocale();
  await Notifications.scheduleNotificationAsync({
    identifier: 'nav:overlay-ask',
    content: {
      title: t('ovl.closed'),
      body: '',
      data: { type: 'overlay' },
      categoryIdentifier: CATEGORY.overlayAsk,
      sound: false,
      priority: Notifications.AndroidNotificationPriority.LOW,
      ...(Platform.OS === 'ios' ? { interruptionLevel: 'passive' } : {}),
    },
    trigger: Platform.OS === 'android' ? ({ channelId: 'arrivals', seconds: 1 } as Notifications.NotificationTriggerInput) : null,
  });
  setTimeout(() => void Notifications.dismissNotificationAsync('nav:overlay-ask').catch(() => undefined), 12_000);
}
