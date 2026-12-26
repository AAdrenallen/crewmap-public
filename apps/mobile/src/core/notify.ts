import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import { platform } from '@crewmap/platform';
import { lang, t } from '@crewmap/shared/i18n';
import { deliverHeld, dropHeld, heldKey, holdNotif, inQuietHours, minuteOfDay, QUIET_HOURS_TYPES, type HeldNotif } from '@crewmap/shared/notifQueue';
import { ACTION, CATEGORY, categoryFor, readData, type NotifData } from './notifRoutes';
import { isBackgroundQuietDriving } from './freeDrive';
import { useApp } from './store';
import { useCopilot } from './copilotGate';

const SAFETY_NOTIF_TYPES = new Set(['sos', 'crash', 'checkIn', 'checkInAlert']);

/** Local notifications for everything computed on-device (arrivals, emotes, crash, moments). */
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const rawType = (notification.request.content.data as { type?: unknown } | undefined)?.type;
    const isSafety = typeof rawType === 'string' && SAFETY_NOTIF_TYPES.has(rawType);
    if (!isSafety && isBackgroundQuietDriving()) {
      // Held for the end of the drive (D142), not lost.
      const c = notification.request.content;
      hold({ title: c.title ?? '', body: c.body ?? '', data: readData(c.data), identifier: notification.request.identifier });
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
  const ops: Promise<unknown>[] = [];
  if (Platform.OS === 'android') {
    // Separate notification groups so the Android-required background location service never mixes with real CrewMap alerts.
    await Promise.all([
      Notifications.setNotificationChannelGroupAsync(CREW_GROUP, { name: t('notif.groupCrew') }).catch(() => undefined),
      Notifications.setNotificationChannelGroupAsync(BG_GROUP, { name: t('notif.groupBg') }).catch(() => undefined),
    ]);
    // Circle events (invites, messages, emotes, asks) pop up as heads-up banners. A channel's importance can't be raised after it
    // exists, so the old default-importance 'circle' channel is replaced by 'crew'.
    ops.push(
      Notifications.deleteNotificationChannelAsync('circle').catch(() => undefined),
      Notifications.setNotificationChannelAsync('crew', { name: t('notif.chanCircle'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 250, 150, 250], lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE }),
    );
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
    if (pkg) ops.push(Notifications.deleteNotificationChannelAsync(`${pkg}:crewmap-location`).catch(() => undefined));
    ops.push(Notifications.setNotificationChannelAsync('expo.location.next.notification.channel', { name: t('notif.sharing'), ...quiet }).catch(() => undefined));
    if (pkg) ops.push(Notifications.setNotificationChannelAsync(`${pkg}:crewmap-loc-bg`, { name: t('notif.sharing'), ...quiet }).catch(() => undefined));
    if (scopeKey && scopeKey !== pkg) {
      ops.push(Notifications.setNotificationChannelAsync(`${scopeKey}:crewmap-loc-bg`, { name: t('notif.sharing'), ...quiet }).catch(() => undefined));
    }
    // Same circle messages without sound or vibration (chat while driving).
    ops.push(
      Notifications.setNotificationChannelAsync('circleQuiet', { name: t('notif.chanQuiet'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.LOW, sound: null, vibrationPattern: [0] }),
      // Crewmates' SOS (D77): max importance, alarm audio (rings through silent mode), DND bypass when access is granted,
      // shown in full on the lock screen. A channel's settings are fixed once created, so this is a new id.
      Notifications.setNotificationChannelAsync('sosAlarm', {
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
      }).catch(() => undefined),
      // Arrival chip (D122): quiet, but shown on the lock screen (names + times only).
      Notifications.setNotificationChannelAsync('arrivals', { name: t('chip.channel'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.LOW, sound: null, vibrationPattern: [0], showBadge: false, lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC }).catch(() => undefined),
      Notifications.setNotificationChannelAsync('alerts', { name: t('notif.chanAlerts'), groupId: CREW_GROUP, importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 400, 200, 400] }),
    );
  }
  const bg = { opensAppToForeground: false };
  ops.push(
    Notifications.setNotificationCategoryAsync(CATEGORY.chat, [
      { identifier: ACTION.reply, buttonTitle: t('notif.reply'), textInput: { submitButtonTitle: t('chat.send'), placeholder: t('notif.replyHint') }, options: bg },
      { identifier: ACTION.markRead, buttonTitle: t('notif.markRead'), options: bg },
    ]),
    Notifications.setNotificationCategoryAsync(CATEGORY.arrival, [{ identifier: ACTION.navigate, buttonTitle: t('notif.navigate'), options: { opensAppToForeground: true } }]),
    Notifications.setNotificationCategoryAsync(CATEGORY.emote, [
      { identifier: ACTION.sendBack, buttonTitle: t('notif.sendBack'), options: bg },
      { identifier: ACTION.pingThink, buttonTitle: t('notif.pingThink'), options: bg },
      { identifier: ACTION.pingOmw, buttonTitle: t('notif.pingOmw'), options: bg },
    ]),
    // Ping crew (D139): answer the pinger in one tap, from the lock screen too.
    Notifications.setNotificationCategoryAsync(CATEGORY.crewPing, [
      { identifier: ACTION.pingOmw, buttonTitle: t('notif.pingOmw'), options: bg },
      { identifier: ACTION.pingHere, buttonTitle: t('ping.here'), options: bg },
    ]),
    ...(Platform.OS === 'android'
      ? [Notifications.setNotificationCategoryAsync(CATEGORY.overlayAsk, [{ identifier: ACTION.overlayOff, buttonTitle: t('ovl.always'), options: { ...bg, isDestructive: true } }])]
      : []),
    // SOS actions (D80): parity with Android SosAlertActivity buttons (Route / Mute / Dismiss).
    Notifications.setNotificationCategoryAsync(CATEGORY.sos, [
      { identifier: ACTION.sosRoute, buttonTitle: t('sos.route'), options: { opensAppToForeground: true } },
      { identifier: ACTION.sosMute, buttonTitle: t('sos.muteRow'), options: { ...bg, isDestructive: true } },
      { identifier: ACTION.sosDismiss, buttonTitle: t('sos.dismiss'), options: bg },
    ]),
    // Safety check-in (D66): one big answer, from the lock screen too.
    Notifications.setNotificationCategoryAsync(CATEGORY.checkIn, [{ identifier: ACTION.imOk, buttonTitle: t('checkIn.ok'), options: bg }]),
    // Passenger Co-Pilot quick-actions on iOS (replaces Android's floating bubble when backgrounded).
    Notifications.setNotificationCategoryAsync(CATEGORY.copilot, [
      { identifier: ACTION.copilotBrake, buttonTitle: t('cv.spot.brake'), options: bg },
      { identifier: ACTION.copilotPothole, buttonTitle: t('cv.spot.pothole'), options: bg },
      { identifier: ACTION.copilotOpen, buttonTitle: t('cp.title'), options: { opensAppToForeground: true } },
    ]),
  );
  await Promise.all(ops);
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
  // Never pop non-safety notifications while the user drives with CrewMap in the background: hold them for the end
  // of the drive (D142).
  const sos = opts.channel === 'sos';
  const isSafety = sos || (opts.data?.type !== undefined && SAFETY_NOTIF_TYPES.has(opts.data.type));
  const data = opts.data ?? {};
  if (!isSafety && isBackgroundQuietDriving()) {
    hold({ title, body, data, identifier: opts.identifier, silent: opts.silent, channel: opts.channel === 'alerts' ? 'alerts' : 'circle' });
    return;
  }
  await syncNotificationLocale();
  // One silent rule for every channel and both platforms (D142); SOS is never silent.
  const silent = !sos && (opts.silent === true || ((opts.channel ?? 'circle') === 'circle' && inFriendQuietHours(data)));
  const channel = sos ? 'sosAlarm' : silent ? 'circleQuiet' : (opts.channel ?? 'circle') === 'circle' ? 'crew' : 'alerts';
  const categoryIdentifier = categoryFor(data);
  // Same identifier = the earlier notification is replaced (one per conversation / repeated emote).
  await Notifications.scheduleNotificationAsync({
    ...(opts.identifier ? { identifier: opts.identifier } : {}),
    content: {
      title,
      body,
      data: { ...data },
      ...(sos && Platform.OS === 'android' ? { priority: Notifications.AndroidNotificationPriority.MAX, sticky: true } : {}),
      ...(categoryIdentifier ? { categoryIdentifier } : {}),
      ...(Platform.OS === 'ios'
        ? {
            sound: silent ? false : 'default',
            interruptionLevel: sos ? 'timeSensitive' : silent ? 'passive' : 'active',
          }
        : silent
          ? { sound: false }
          : {}),
    },
    trigger: Platform.OS === 'android' ? ({ channelId: channel } as Notifications.NotificationTriggerInput) : null,
  });
}

const scheduledReminders = new Map<string, { at: number; title: string; body: string; opts: { data?: NotifData; silent?: boolean } }>();
const reminderGen = new Map<string, number>();

/** Prune already-past reminders so the in-memory map stays bounded over long sessions. */
function pruneScheduledReminders(now: number): void {
  for (const [id, r] of scheduledReminders) {
    if (r.at <= now) scheduledReminders.delete(id);
  }
  if (scheduledReminders.size > 64) {
    for (const id of scheduledReminders.keys()) {
      scheduledReminders.delete(id);
      if (scheduledReminders.size <= 64) break;
    }
  }
}

/**
 * A local notification at a future time (D115 leave reminders). Same identifier = replaces the earlier one. Android
 * may deliver it a little late without the exact-alarm permission; callers schedule an earlier heads-up for that.
 */
export async function notifyAt(identifier: string, at: number, title: string, body: string, opts: { data?: NotifData; silent?: boolean } = {}): Promise<void> {
  const now = Date.now();
  pruneScheduledReminders(now);
  const gen = (reminderGen.get(identifier) ?? 0) + 1;
  reminderGen.set(identifier, gen);
  if (at <= now) {
    scheduledReminders.delete(identifier);
    return;
  }
  await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  if (reminderGen.get(identifier) !== gen) return;
  const data = { ...(opts.data ?? {}) };
  if (isBackgroundQuietDriving()) {
    scheduledReminders.delete(identifier);
    // Rescheduled (or shown, if its time passed) when the drive ends (D142).
    hold({ title, body, data, identifier, silent: opts.silent, at });
    return;
  }
  watchQuiet();
  await syncNotificationLocale();
  if (reminderGen.get(identifier) !== gen) return;
  if (isBackgroundQuietDriving()) {
    scheduledReminders.delete(identifier);
    hold({ title, body, data, identifier, silent: opts.silent, at });
    return;
  }
  const categoryIdentifier = categoryFor(data);
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title,
      body,
      data,
      ...(categoryIdentifier ? { categoryIdentifier } : {}),
      ...(Platform.OS === 'ios' ? { sound: opts.silent ? false : 'default', interruptionLevel: opts.silent ? 'passive' : 'active' } : opts.silent ? { sound: false } : {}),
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(at),
      ...(Platform.OS === 'android' ? { channelId: opts.silent ? 'circleQuiet' : 'crew' } : {}),
    },
  });
  if (reminderGen.get(identifier) === gen) {
    scheduledReminders.set(identifier, { at, title, body, opts: { data, ...(opts.silent ? { silent: true } : {}) } });
  }
}

/** An ongoing (sticky, silent) notification on the 'arrivals' channel; same identifier = updated in place (D122). Its
 * owner re-posts it on `onQuietDrivingChange` (a live chip is not held). */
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

let overlayAskTimer: ReturnType<typeof setTimeout> | null = null;

/** Cancel a scheduled notification and remove it if it was already shown. */
export async function cancelNotif(identifier: string, dismiss = true): Promise<void> {
  if (identifier === 'nav:overlay-ask' && overlayAskTimer) {
    clearTimeout(overlayAskTimer);
    overlayAskTimer = null;
  }
  held = dropHeld(held, identifier);
  reminderGen.set(identifier, (reminderGen.get(identifier) ?? 0) + 1);
  scheduledReminders.delete(identifier);
  await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  if (dismiss) await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
}

/** After the overlay is closed by hand: a quiet prompt that can switch it off for good (ignoring it means "this time only"). */
export async function postOverlayAsk(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await syncNotificationLocale();
  if (overlayAskTimer) {
    clearTimeout(overlayAskTimer);
    overlayAskTimer = null;
  }
  await Notifications.scheduleNotificationAsync({
    identifier: 'nav:overlay-ask',
    content: {
      title: t('ovl.closed'),
      body: '',
      data: { type: 'overlay' },
      categoryIdentifier: CATEGORY.overlayAsk,
      sound: false,
      priority: Notifications.AndroidNotificationPriority.LOW,
    },
    trigger: { channelId: 'arrivals', seconds: 1 } as Notifications.NotificationTriggerInput,
  });
  overlayAskTimer = setTimeout(() => {
    overlayAskTimer = null;
    void Notifications.dismissNotificationAsync('nav:overlay-ask').catch(() => undefined);
  }, 12_000);
}

// --- Held while driving (D142) -------------------------------------------------------------------------------------

type Held = HeldNotif<NotifData>;
let held: Held[] = [];
let wasQuiet = false;
let watching = false;
const quietListeners = new Set<() => void>();

/** Friend-alert quiet hours (D142): on, and now inside the window, for a friend-alert type. Never safety, ring or chat. */
function inFriendQuietHours(data: NotifData): boolean {
  const st = useApp.getState().settings;
  if (!st.quietHours || !data.type || !QUIET_HOURS_TYPES.includes(data.type)) return false;
  return inQuietHours(minuteOfDay(new Date()), st.quietStart, st.quietEnd);
}

function hold(n: Omit<Held, 'key' | 'heldAt'>): void {
  watchQuiet();
  const now = Date.now();
  held = holdNotif(held, { ...n, key: heldKey(n.identifier, n.title, n.body), heldAt: now }, now);
}

/** Posts what was held: the one notification as it was, or one summary; reschedules held reminders still ahead. */
async function flushHeld(): Promise<void> {
  if (!held.length || isBackgroundQuietDriving()) return;
  const q = held;
  held = [];
  const d = deliverHeld(q, Date.now());
  for (const r of d.reschedule) if (r.identifier && r.at) await notifyAt(r.identifier, r.at, r.title, r.body, { data: r.data, ...(r.silent ? { silent: true } : {}) });
  if (d.kind === 'one') {
    const it = d.item;
    await notify(it.title, it.body, { channel: it.channel ?? 'circle', data: it.data, ...(it.silent ? { silent: true } : {}), ...(it.identifier ? { identifier: it.identifier } : {}) });
  } else if (d.kind === 'summary') {
    const lines = d.more > 0 ? [...d.lines, t('notif.heldMore', { n: String(d.more) })] : d.lines;
    const silent = q.every((x) => x.silent || inFriendQuietHours(x.data));
    await notify(t('notif.heldTitle', { n: String(d.count) }), lines.join('\n'), { channel: 'circle', identifier: 'drive-held', ...(silent ? { silent: true } : {}) });
  }
}

function holdPendingReminders(): void {
  const now = Date.now();
  for (const [id, r] of [...scheduledReminders.entries()]) {
    scheduledReminders.delete(id);
    if (r.at <= now) continue;
    const isSafety = r.opts.data?.type !== undefined && SAFETY_NOTIF_TYPES.has(r.opts.data.type);
    if (isSafety) continue;
    void Notifications.cancelScheduledNotificationAsync(id).catch(() => undefined);
    hold({ title: r.title, body: r.body, data: r.opts.data ?? {}, identifier: id, silent: r.opts.silent, at: r.at });
  }
}

function onQuietMaybeChanged(): void {
  const quiet = isBackgroundQuietDriving();
  if (quiet === wasQuiet) return;
  wasQuiet = quiet;
  if (quiet) holdPendingReminders();
  else void flushHeld().catch(() => undefined);
  for (const l of quietListeners) l();
}

/** Installed once, on first use: app foreground/background and drive/nav/free-drive changes. */
function watchQuiet(): void {
  if (watching) return;
  watching = true;
  wasQuiet = isBackgroundQuietDriving();
  AppState.addEventListener('change', onQuietMaybeChanged);
  useApp.subscribe((s, p) => {
    if (s.driving !== p.driving || s.freeDrive !== p.freeDrive || s.nav?.active !== p.nav?.active) onQuietMaybeChanged();
  });
  useCopilot.subscribe((s, p) => {
    if (s.role !== p.role) onQuietMaybeChanged();
  });
}

/** Called when background quiet driving starts or ends (D142), e.g. to re-post a live chip after the drive. */
export function onQuietDrivingChange(cb: () => void): () => void {
  watchQuiet();
  quietListeners.add(cb);
  return () => void quietListeners.delete(cb);
}
