import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { create } from 'zustand';
import type { Fix } from '@crewmap/platform';
import { platform } from '@crewmap/platform';
import { beacon, openSos, type DeviceIdentity, type Incoming } from '@crewmap/p2p';
import { haversineM } from '@crewmap/shared/geo';
import { lang, t } from '@crewmap/shared/i18n';
import { CrashAlert, SOS, SosInbox, SosSession, SosSpamWatch, sosDelivery, type SosAlert, type SosMsg } from '@crewmap/shared/safety';
import { formatDistance } from '@crewmap/shared/units';
import { bubbleAlert, bubbleRemove } from './alertBubble';
import type { Crews } from './crews';
import { recordError } from './errorLog';
import { notify, syncNotificationLocale } from './notify';
import { armSmsFallback, disarmSmsFallback, smsFallbackFix } from './outbox';
import { useApp } from './store';

/**
 * SOS on the phone (D73): the pure SosSession decides what to send, this sends it to every crewmate (sealed per
 * recipient), repeats on a timer and on fixes, and shows crewmates' SOS as a loud notification + map banner.
 * Never calls emergency services.
 */

interface SosView {
  /** My own active SOS. */
  mine: { since: number; until: number; silent: boolean } | null;
  /** Crewmates' active SOS, by deviceId. */
  alerts: Record<string, SosAlert>;
  /** Opted-in crash countdown (D77): when it sends my SOS, null when none. */
  crashEndsAt: number | null;
  /** Senders to offer "Mute SOS from <name>" (D80: 3+ SOS starts in an hour). */
  suggest: Record<string, true>;
  /** First received SOS without DND access: ask once when the app is in front (D80). */
  dndPrompt: boolean;
}

export const useSos = create<SosView>(() => ({ mine: null, alerts: {}, crashEndsAt: null, suggest: {}, dndPrompt: false }));

const NOTIF_ID = 'sos';
const randomId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const session = new SosSession(randomId);
const inbox = new SosInbox();
let crews: Crews | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let expireTimer: ReturnType<typeof setInterval> | null = null;
let receiving = false;

async function battery(): Promise<number | null> {
  return (await platform.power.battery().catch(() => null))?.level ?? null;
}

async function send(msg: SosMsg | null): Promise<void> {
  if (!msg) return;
  if (msg.s === 'stop') {
    useSos.setState({ mine: null });
    if (timer) clearTimeout(timer);
    timer = null;
    disarmSmsFallback();
  } else if (msg.s === 'start') {
    // Armed before sending: a send that gets out disarms it (D106).
    const fix = useApp.getState().fix;
    armSmsFallback({ kind: 'sos', lat: msg.lat ?? fix?.lat ?? null, lng: msg.lng ?? fix?.lng ?? null });
  } else if (msg.lat !== null && msg.lng !== null) smsFallbackFix(msg.lat, msg.lng);
  try {
    await crews?.sosSend(msg);
  } catch (e) {
    recordError('js', e);
  }
  schedule();
}

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const due = session.dueAt();
  if (due === null) return;
  timer = setTimeout(() => void tick(), Math.max(1000, due - Date.now()));
}

async function tick(): Promise<void> {
  timer = null;
  await send(session.tick(Date.now(), await battery()));
  if (!session.active) useSos.setState({ mine: null });
  else if (!timer) schedule();
}

/** Clear active SOS timers and state (account deletion / reset). */
export function resetSos(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (expireTimer) clearInterval(expireTimer);
  expireTimer = null;
  if (crashTimer) clearTimeout(crashTimer);
  crashTimer = null;
  crash.cancel(Date.now());
  session.cancel(Date.now());
  receiving = false;
  disarmSmsFallback();
  useSos.setState({ mine: null, alerts: {}, crashEndsAt: null });
}

/** Hold confirmed on the SOS button (D73, D109). False if refused (already active, or over the hourly limit). */
export async function startSos(opts?: { silent?: boolean }): Promise<boolean> {
  const now = Date.now();
  const msg = session.start(now, await battery());
  if (!msg) return false;
  const silent = opts?.silent ?? !!useApp.getState().settings.silentSos;
  useSos.setState({ mine: { since: now, until: session.until ?? now, silent } });
  await send(msg);
  return true;
}

export async function cancelSos(): Promise<void> {
  await send(session.cancel(Date.now()));
}

/** Tracking feeds every fix: the first position goes out at once, later ones ride the repeat. */
export function sosFix(f: Fix): void {
  if (!session.active) return;
  const now = Date.now();
  void send(session.fix({ t: f.t, lat: f.lat, lng: f.lng, acc: f.accuracy ?? 50 }, now) ?? session.tick(now));
}

// --- crash countdown (D77, opt-in) -----------------------------------------------------------------------------------

const crash = new CrashAlert();
let crashTimer: ReturnType<typeof setTimeout> | null = null;

/** Crash-like spike from Tracking (the owner notice is sent there). Starts the countdown only when opted in. */
export function sosCrashSpike(): void {
  const now = Date.now();
  const optedIn = useApp.getState().settings.crashCrewAlert;
  if (!crash.spike(now, { optedIn, sosActive: session.active })) return;
  useSos.setState({ crashEndsAt: crash.endsAt });
  crashTimer = setTimeout(() => {
    crashTimer = null;
    useSos.setState({ crashEndsAt: null });
    if (crash.tick(Date.now())) void startSos();
  }, (crash.endsAt ?? now) - now);
}

/** "I'm OK" on the countdown. */
export function crashOk(): void {
  if (crashTimer) clearTimeout(crashTimer);
  crashTimer = null;
  crash.cancel(Date.now());
  useSos.setState({ crashEndsAt: null });
}

// --- receiving ------------------------------------------------------------------------------------------------------

const spam = new SosSpamWatch();

/** Distance from my last fix to the SOS position, formatted; empty when either is unknown. */
function distanceLabel(a: SosAlert | undefined): string {
  const fix = useApp.getState().fix;
  if (!a || a.lat === null || a.lng === null || !fix) return '';
  return formatDistance(haversineM({ lat: fix.lat, lng: fix.lng }, { lat: a.lat, lng: a.lng }), lang());
}

/** Loud path (D80): native full-screen / heads-up alarm; expo notification on an older binary or if posting fails. */
async function alarm(sender: string, name: string, id: string): Promise<void> {
  // The native post needs the sosAlarm channel, which the locale sync creates.
  await syncNotificationLocale().catch(() => undefined);
  const a = inbox.snapshot()[sender];
  const routeUrl =
    a && a.lat !== null && a.lng !== null
      ? Linking.createURL('/route', { queryParams: { name, lat: String(a.lat), lng: String(a.lng) } })
      : Linking.createURL(`/friend/${encodeURIComponent(sender)}`);
  const shown =
    Platform.OS === 'android' &&
    platform.sosAlert.available() &&
    platform.sosAlert.show({
      key: sender,
      title: t('sos.alert', { name }),
      body: distanceLabel(a),
      routeLabel: t('sos.route'),
      dismissLabel: t('sos.dismiss'),
      muteLabel: t('sos.mute', { name }),
      routeUrl,
      expiresAt: a ? a.until + SOS.receiverGraceS * 1000 : Date.now() + SOS.maxDurationS * 1000,
      muteUrl: Linking.createURL(`/friend/${encodeURIComponent(sender)}`, { queryParams: { sosMute: '1' } }),
    });
  if (!shown) void notify(t('sos.alert', { name }), distanceLabel(a), { channel: 'sos', data: { type: 'sos', friendId: sender }, identifier: id });
}

function onIncoming(me: DeviceIdentity, m: Incoming): void {
  const msg = openSos(me, m.payload);
  if (msg) onSos(m, msg);
}

/** Dead-zone micro-beacon (D106): same session id as the full SOS, so the full message later is a duplicate or update. */
function onBeacon(me: DeviceIdentity, m: Incoming): void {
  const b = beacon.open(me, m.payload);
  const msg = b ? beacon.toSos(b) : null;
  if (msg) onSos(m, msg);
}

function onSos(m: Incoming, msg: SosMsg): void {
  const now = Date.now();
  const ev = inbox.apply(m.sender, msg, now);
  syncAlerts();
  const id = `${NOTIF_ID}-${m.sender}`;
  const settings = useApp.getState().settings;
  const name = useApp.getState().allFriends[m.sender]?.profile.name ?? '';
  if (ev === 'new') {
    // Muted sender (D80): still delivered, logged and on the banner; quiet notice, no alarm or full screen.
    const silent = sosDelivery(settings.sosMutes, m.sender, now) === 'silent';
    if (silent) void notify(t('sos.alert', { name }), '', { channel: 'circle', silent: true, data: { type: 'sos', friendId: m.sender, noActions: '1' }, identifier: id });
    else {
      void alarm(m.sender, name, id);
      bubbleAlert({ kind: 'sos', id: m.sender, title: t('sos.alert', { name }), body: distanceLabel(inbox.snapshot()[m.sender]), path: `/friend/${encodeURIComponent(m.sender)}` });
    }
    if (spam.started(m.sender, now, settings.sosMutes)) useSos.setState((s) => ({ suggest: { ...s.suggest, [m.sender]: true } }));
    // Receiver-side DND ask (D80): flagged here, asked once by the foreground UI (never from a background receive or a muted sender).
    if (!silent && Platform.OS === 'android' && !settings.sosDndAsked && !platform.sosAlert.hasDndAccess()) useSos.setState({ dndPrompt: true });
  }
  if (ev === 'stop') {
    platform.sosAlert.cancel(m.sender);
    bubbleRemove('sos', m.sender);
    void Notifications.dismissNotificationAsync(id).catch(() => undefined);
    void notify(t('sos.ended', { name }), '', { channel: 'circle', data: { type: 'sos', friendId: m.sender, noActions: '1' }, identifier: `${id}-end` });
  }
}

/** Muting a sender (D80) also silences the alarm already ringing for them. */
export function silenceSosAlarm(sender: string): void {
  platform.sosAlert.cancel(sender);
  void Notifications.dismissNotificationAsync(`${NOTIF_ID}-${sender}`).catch(() => undefined);
  useSos.setState((s) => {
    const suggest = { ...s.suggest };
    delete suggest[sender];
    return { suggest };
  });
}

/** Current alert for a notification action (iOS Route button). */
export function getSosAlert(sender: string): SosAlert | null {
  return inbox.snapshot()[sender] ?? null;
}

/** Engine calls this once the crews are online (also on headless wake-ups); handlers survive crew restarts. */
export function startSosReceiver(c: Crews, me: DeviceIdentity): void {
  crews = c;
  const r = c.router;
  if (receiving || !r) return;
  receiving = true;
  r.on('sos', (m) => onIncoming(me, m));
  r.on('beacon', (m) => onBeacon(me, m));
}

/** Publishes the inbox; a 30 s expiry sweep runs only while some crewmate's SOS is shown. */
function syncAlerts(): void {
  inbox.expire(Date.now());
  const alerts = inbox.snapshot();
  const prev = useSos.getState().alerts;
  // A sender gone silent past the end: take their alarm down too.
  for (const k of Object.keys(prev)) if (!alerts[k]) platform.sosAlert.cancel(k);
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(alerts);
  const changed = prevKeys.length !== nextKeys.length || nextKeys.some((k) => prev[k] !== alerts[k]);
  if (changed) useSos.setState({ alerts });
  const any = nextKeys.length > 0;
  if (any && !expireTimer) expireTimer = setInterval(syncAlerts, 30_000);
  if (!any && expireTimer) {
    clearInterval(expireTimer);
    expireTimer = null;
  }
}
