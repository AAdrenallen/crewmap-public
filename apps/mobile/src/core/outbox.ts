import * as Linking from 'expo-linking';
import { AppState } from 'react-native';
import { platform } from '@crewmap/platform';
import { DelayOutbox, OnlineEdge, OUTBOX_KINDS, outboxPriority, SmsFallback, smsUri, splitTarget, outboxTarget, type Kind } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import type { Crews } from './crews';
import * as db from './db';
import { recordError } from './errorLog';
import { notify } from './notify';
import { useApp } from './store';

/**
 * Dead-zone "1-bar" outbox on the phone (D106). SOS / check-in envelopes that reached nobody (no direct link, no
 * relay accepted them) go to SQLite `delay_outbox`; the moment the network comes back (offline → online) every row is
 * re-sent at once, relays raced with a 3.5 s per-socket limit; a failed row backs off; rows die after 48 h. One timer,
 * armed only while rows exist or an SMS fallback is pending. Opt-in SMS fallback: an SOS or check-in alert that
 * cannot leave the phone for 90 s prepares an `sms:` text to the local emergency number (the user taps send).
 */

const box = new DelayOutbox({ load: db.delayRows, put: db.putDelayRow, remove: db.deleteDelayRow });
const edge = new OnlineEdge();
const sms = new SmsFallback();
let smsWhat: { kind: 'sos' | 'checkin'; lat: number | null; lng: number | null; crash: boolean } | null = null;
let pendingSmsUri: string | null = null;
let crews: Crews | null = null;
let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;

export async function startDelayOutbox(c: Crews): Promise<void> {
  crews = c;
  if (started) {
    void flush(false);
    return;
  }
  started = true;
  await box.load(Date.now()).catch((e: unknown) => recordError('js', e));
  c.onOutgoing((crewId, o) => {
    if (!OUTBOX_KINDS.includes(o.kind)) return;
    if (o.reached) {
      box.reached(o.id);
      // Something of this SOS / check-in left the phone: IP works, no SMS needed.
      if (outboxPriority(o.kind) === 0) sms.disarm();
    } else box.stranded({ id: o.id, target: outboxTarget(crewId, o.to), kind: o.kind, bytes: o.env, createdAt: Date.now() }, Date.now());
    schedule();
  });
  platform.power.onNetwork((n) => {
    if (n.online !== useApp.getState().online) useApp.getState().set({ online: n.online });
    if (edge.update(n.online)) void flush(true);
  });
  void platform.power
    .network()
    .then((n) => {
      if (n.online !== useApp.getState().online) useApp.getState().set({ online: n.online });
      edge.update(n.online);
    })
    .catch(() => undefined);
  AppState.addEventListener('change', (st) => {
    if (st !== 'active') return;
    if (pendingSmsUri) openSms(pendingSmsUri);
    if (box.size) void flush(false);
  });
  void flush(false);
}

/** D135 home Wi-Fi bulk catch-up: send whatever is due now. */
export function flushOutboxNow(): void {
  if (box.size) void flush(true);
}

/** Number of envelopes currently queued in the persistent offline outbox (safety + comms). */
export function delayOutboxSize(): number {
  return box.size;
}

/** Sends due rows (`all` on the online transition). */
async function flush(all: boolean): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const c = crews;
  if (c && box.size) {
    const sent = await box
      .flush(Date.now(), (r) => {
        const { circleId, deviceId } = splitTarget(r.target);
        return c.resend(circleId, deviceId, r.kind as Kind, r.bytes);
      }, all)
      .catch((e: unknown) => {
        recordError('js', e);
        return 0;
      });
    // The race closes relay sockets that never answered (the pool drops them): re-subscribe once data is back.
    if (all || sent > 0) void c.catchUp().catch(() => undefined);
  }
  checkSms();
  schedule();
}

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const due = [box.nextDue(), sms.dueAt()].filter((x): x is number => x !== null);
  if (!due.length) return;
  timer = setTimeout(() => void flush(false), Math.max(1000, Math.min(...due) - Date.now()));
}

// --- SMS fallback (opt-in) ------------------------------------------------------------------------------------------

/** SOS start / check-in alert: arm the 90 s SMS fallback (does nothing unless opted in when it comes due). */
export function armSmsFallback(what: { kind: 'sos' | 'checkin'; lat: number | null; lng: number | null; crash?: boolean }): void {
  const s = useApp.getState().settings;
  if (!s.smsFallback || !s.emergencyPhone) return;
  smsWhat = { ...what, crash: what.crash === true };
  sms.arm(Date.now());
  schedule();
}

/** A newer position for the pending SMS text. */
export function smsFallbackFix(lat: number, lng: number): void {
  if (smsWhat && sms.armed) smsWhat = { ...smsWhat, lat, lng };
}

/** Clear pending SMS/outbox timers and in-memory state (account deletion). */
export function resetDelayOutbox(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  sms.disarm();
  smsWhat = null;
  pendingSmsUri = null;
  box.clear?.();
  crews = null;
  started = false;
}

/** SOS stopped / check-in answered. */
export function disarmSmsFallback(): void {
  sms.disarm();
  smsWhat = null;
  pendingSmsUri = null;
}

function checkSms(): void {
  const s = useApp.getState().settings;
  if (!smsWhat || !sms.take(Date.now(), s.smsFallback, s.emergencyPhone)) return;
  const name = useApp.getState().me?.name ?? '';
  const text = smsWhat.kind === 'sos' ? t('outbox.smsSos', { name }) : t(smsWhat.crash ? 'outbox.smsCrash' : 'outbox.smsCheckIn', { name });
  const uri = smsUri(s.emergencyPhone, text, smsWhat.lat, smsWhat.lng, platform.os === 'ios');
  if (!uri) return;
  if (AppState.currentState === 'active') openSms(uri);
  else {
    // Android blocks starting the SMS app from the background: the tap brings the app up, which opens it.
    pendingSmsUri = uri;
    void notify(t('outbox.smsReady'), '', { channel: 'alerts', identifier: 'sms-fallback' });
  }
}

function openSms(uri: string): void {
  pendingSmsUri = null;
  void Linking.openURL(uri).catch((e: unknown) => recordError('js', e));
}
