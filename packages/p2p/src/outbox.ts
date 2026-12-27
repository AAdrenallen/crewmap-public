import { SOS, type SosMsg } from '@crewmap/shared/safety';
import { openFrom, sealTo } from './crypto/envelope';
import type { DeviceIdentity } from './crypto/identity';
import { unb64 } from './crypto/sodium';
import type { NostrEvent, RelayPool } from './transport/types';

/**
 * Dead-zone "1-bar" outbox (D106). Three parts, all pure:
 * - a micro-beacon: SOS / check-in / position in 40 fixed bytes, box-sealed to one crewmate (88 B sealed payload
 *   inside the crew envelope, cap 180 B), sent only to peers advertising the `beacon` capability, decoded by the receiver
 *   into the existing SOS / check-in message shapes;
 * - DelayOutbox: the sealed envelopes that reached nobody (no direct link, no relay accepted them), persisted by the
 *   app, re-sent at once when the network comes back, then with backoff, dropped after 48 h;
 * - the opt-in SMS fallback text (plaintext to the carrier; the user taps send).
 */

// --- micro-beacon ---------------------------------------------------------------------------------------------------

export type BeaconKind = 'sos' | 'checkin' | 'loc';

/** What the beacon says; maps 1:1 onto an existing message (SOS start/update/stop, check-in alert/ok). */
export const BEACON_CODES = { loc: 0, sosStart: 1, sosUpdate: 2, sosStop: 3, checkInAlert: 4, checkInCrash: 5, checkInOk: 6 } as const;
export type BeaconCode = (typeof BEACON_CODES)[keyof typeof BEACON_CODES];

export interface Beacon {
  kind: BeaconKind;
  /** ms epoch: the SOS message time, or the check-in stop start ("since"). */
  t: number;
  latE5: number | null;
  lngE5: number | null;
  /** Battery 0..100, null unknown. */
  bat: number | null;
  msgCode: BeaconCode;
  /** SOS session id (≤ 20 ASCII chars), '' otherwise. */
  ref: string;
}

const BEACON_VERSION = 1;
const PLAIN_BYTES = 40;
const REF_BYTES = 20;
const NO_COORD = 0x7fffffff;
const KIND_BYTE: Record<BeaconKind, number> = { loc: 0, sos: 1, checkin: 2 };
const BYTE_KIND: BeaconKind[] = ['loc', 'sos', 'checkin'];
/** Box-sealed beacon payload cap: 40 plain bytes + 48 B crypto_box_seal overhead = 88, far under. */
export const BEACON_MAX_BYTES = 180;

function encode(b: Beacon): Uint8Array | null {
  if (b.ref.length > REF_BYTES || !/^[\x20-\x7e]*$/.test(b.ref) || !Number.isFinite(b.t) || b.t < 0) return null;
  const out = new Uint8Array(PLAIN_BYTES);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, BEACON_VERSION);
  dv.setUint8(1, KIND_BYTE[b.kind]);
  dv.setUint8(2, b.msgCode);
  dv.setUint8(3, b.bat === null ? 255 : Math.max(0, Math.min(100, Math.round(b.bat))));
  const t = Math.round(b.t);
  dv.setUint32(4, Math.floor(t / 2 ** 32));
  dv.setUint32(8, t >>> 0);
  const coords = b.latE5 !== null && b.lngE5 !== null && Math.abs(b.latE5) <= 9_000_000 && Math.abs(b.lngE5) <= 18_000_000;
  dv.setInt32(12, coords ? Math.round(b.latE5!) : NO_COORD);
  dv.setInt32(16, coords ? Math.round(b.lngE5!) : NO_COORD);
  for (let i = 0; i < b.ref.length; i++) out[20 + i] = b.ref.charCodeAt(i);
  return out;
}

function decode(p: Uint8Array): Beacon | null {
  if (p.length !== PLAIN_BYTES || p[0] !== BEACON_VERSION) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const kind = BYTE_KIND[dv.getUint8(1)];
  const code = dv.getUint8(2);
  if (!kind || code > 6) return null;
  const batRaw = dv.getUint8(3);
  const t = dv.getUint32(4) * 2 ** 32 + dv.getUint32(8);
  const lat = dv.getInt32(12);
  const lng = dv.getInt32(16);
  const has = lat !== NO_COORD && lng !== NO_COORD && Math.abs(lat) <= 9_000_000 && Math.abs(lng) <= 18_000_000;
  let ref = '';
  for (let i = 20; i < PLAIN_BYTES && p[i] !== 0; i++) ref += String.fromCharCode(p[i]!);
  return { kind, t, latE5: has ? lat : null, lngE5: has ? lng : null, bat: batRaw === 255 ? null : Math.min(100, batRaw), msgCode: code as BeaconCode, ref };
}

const e5 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 1e5));
/** SOS battery is a 0..1 fraction on the wire (parseSos); some callers pass a percentage. */
const pct = (bat: number | null) => (bat === null || !Number.isFinite(bat) ? null : bat <= 1 ? bat * 100 : bat);

/** Check-in values as checkIn.ts sends them (D66). */
export type CheckInValue =
  | { v: 1; s: 'alert'; lat: number; lng: number; acc: number; since: number; crash: boolean; t: number }
  | { v: 1; s: 'ok'; t: number };

export const beacon = {
  /** Beacon form of an SOS message; null when the id does not fit the fixed ref field. */
  fromSos(m: SosMsg): Beacon | null {
    if (m.id.length > REF_BYTES) return null;
    if (m.s === 'stop') return { kind: 'sos', t: m.t, latE5: null, lngE5: null, bat: null, msgCode: BEACON_CODES.sosStop, ref: m.id };
    return { kind: 'sos', t: m.t, latE5: e5(m.lat), lngE5: e5(m.lng), bat: pct(m.bat), msgCode: m.s === 'start' ? BEACON_CODES.sosStart : BEACON_CODES.sosUpdate, ref: m.id };
  },
  fromCheckIn(v: CheckInValue): Beacon {
    if (v.s === 'ok') return { kind: 'checkin', t: v.t, latE5: null, lngE5: null, bat: null, msgCode: BEACON_CODES.checkInOk, ref: '' };
    return { kind: 'checkin', t: v.since, latE5: e5(v.lat), lngE5: e5(v.lng), bat: null, msgCode: v.crash ? BEACON_CODES.checkInCrash : BEACON_CODES.checkInAlert, ref: '' };
  },
  /** Fixed 40 plain bytes, box-sealed to one recipient (only libsodium via crypto/envelope). Null if it cannot encode. */
  seal(recipientBoxPk: string, b: Beacon): Uint8Array | null {
    const plain = encode(b);
    if (!plain) return null;
    const sealed = sealTo(unb64(recipientBoxPk), plain);
    return sealed.length <= BEACON_MAX_BYTES ? sealed : null;
  },
  open(me: DeviceIdentity, payload: Uint8Array): Beacon | null {
    if (payload.length > BEACON_MAX_BYTES) return null;
    try {
      return decode(openFrom(me, payload));
    } catch {
      return null;
    }
  },
  /** The SOS message this beacon stands for (same id, so the full message later is a duplicate or an update). */
  toSos(b: Beacon): SosMsg | null {
    if (b.kind !== 'sos' || !b.ref) return null;
    if (b.msgCode === BEACON_CODES.sosStop) return { v: 1, s: 'stop', id: b.ref, t: b.t };
    if (b.msgCode !== BEACON_CODES.sosStart && b.msgCode !== BEACON_CODES.sosUpdate) return null;
    const has = b.latE5 !== null && b.lngE5 !== null;
    return {
      v: 1,
      s: b.msgCode === BEACON_CODES.sosStart ? 'start' : 'update',
      id: b.ref,
      t: b.t,
      until: b.t + SOS.maxDurationS * 1000,
      lat: has ? b.latE5! / 1e5 : null,
      lng: has ? b.lngE5! / 1e5 : null,
      acc: has ? 50 : null,
      bat: b.bat === null ? null : b.bat / 100,
    };
  },
  /** The check-in value this beacon stands for (`since` = t, so the full alert later is recognised as the same stop). */
  toCheckIn(b: Beacon): CheckInValue | null {
    if (b.kind !== 'checkin') return null;
    if (b.msgCode === BEACON_CODES.checkInOk) return { v: 1, s: 'ok', t: b.t };
    if ((b.msgCode !== BEACON_CODES.checkInAlert && b.msgCode !== BEACON_CODES.checkInCrash) || b.latE5 === null || b.lngE5 === null) return null;
    return { v: 1, s: 'alert', lat: b.latE5 / 1e5, lng: b.lngE5 / 1e5, acc: 50, since: b.t, crash: b.msgCode === BEACON_CODES.checkInCrash, t: b.t };
  },
};

// --- delay outbox ---------------------------------------------------------------------------------------------------

/** Kinds the outbox keeps when they reached nobody (safety P0, comms P1, fun P2). */
export const OUTBOX_KINDS: readonly string[] = ['sos', 'check-in', 'beacon', 'chat', 'meetup', 'regroup', 'emote'];

export const outboxPriority = (kind: string): 0 | 1 | 2 => {
  if (kind === 'sos' || kind === 'check-in' || kind === 'beacon') return 0;
  if (kind === 'chat' || kind === 'arrival' || kind === 'meetup' || kind === 'regroup') return 1;
  return 2;
};

export const OUTBOX = {
  /** Rows older than this are dropped (P0 safety 48 h, P1 comms 24 h, P2 emotes 72 h). */
  maxAgeMs: 48 * 3600_000,
  maxAgeByPriority: [48 * 3600_000, 24 * 3600_000, 72 * 3600_000] as readonly number[],
  /** Cap non-safety rows so a chat/emote backlog can never starve SOS on a 1-bar reconnect. */
  maxNonSafetyRows: 50,
  /** Re-send delays after a failed flush; the online transition always flushes at once. */
  backoffMs: [5_000, 15_000, 30_000, 60_000, 120_000, 300_000] as readonly number[],
  /** Per-relay connect + publish limit when racing relays. */
  relayTimeoutMs: 3_500,
  /** SMS fallback: offer the text after this long without any SOS / check-in leaving the phone. */
  smsAfterMs: 90_000,
} as const;

/** One row of the SQLite `delay_outbox` table. `bytes` is the already-sealed crew envelope (never re-sealed). */
export interface OutboxRow {
  id: string;
  /** `<circleId> <deviceId>` (space-separated). */
  target: string;
  kind: string;
  bytes: Uint8Array;
  createdAt: number;
  attempts: number;
  nextAt: number;
}

export interface OutboxStore {
  load(): Promise<OutboxRow[]>;
  put(r: OutboxRow): Promise<void>;
  remove(id: string): Promise<void>;
}

export const outboxTarget = (circleId: string, deviceId: string) => `${circleId} ${deviceId}`;
export function splitTarget(target: string): { circleId: string; deviceId: string } {
  const i = target.indexOf(' ');
  return { circleId: target.slice(0, i), deviceId: target.slice(i + 1) };
}

/**
 * Envelopes that reached nobody. `stranded` adds one, `reached` drops it (direct link, relay accepted or ack).
 * `flush` sends every due row oldest first (createdAt is kept strictly increasing, so order survives a reload), each
 * through `send`, which returns whether anything accepted it. Failures back off; rows older than 48 h are dropped.
 */
export class DelayOutbox {
  private rows = new Map<string, OutboxRow>();
  private loaded = false;
  private lastCreated = 0;
  private flushing: Promise<number> | null = null;

  constructor(private readonly store: OutboxStore) {}

  async load(now: number): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const saved = await this.store.load().catch(() => [] as OutboxRow[]);
    for (const r of saved) if (!this.rows.has(r.id)) {
      // A kind an earlier version queued and this one no longer does (arrival) is dropped, not sent.
      if (!OUTBOX_KINDS.includes(r.kind)) {
        void this.store.remove(r.id).catch(() => undefined);
        continue;
      }
      this.rows.set(r.id, r);
      this.lastCreated = Math.max(this.lastCreated, r.createdAt);
    }
    this.prune(now);
  }

  get size(): number {
    return this.rows.size;
  }

  list(): OutboxRow[] {
    return [...this.rows.values()];
  }

  stranded(r: Omit<OutboxRow, 'attempts' | 'nextAt'>, now: number): void {
    if (!OUTBOX_KINDS.includes(r.kind) || this.rows.has(r.id)) return;
    if (outboxPriority(r.kind) > 0) {
      const nonSafety = [...this.rows.values()].filter((x) => outboxPriority(x.kind) > 0);
      if (nonSafety.length >= OUTBOX.maxNonSafetyRows) {
        // Evict lowest-priority (highest number), then oldest non-safety row so P0 safety is never crowded out.
        nonSafety.sort((a, b) => outboxPriority(b.kind) - outboxPriority(a.kind) || a.createdAt - b.createdAt);
        const drop = nonSafety[0];
        if (drop && outboxPriority(drop.kind) >= outboxPriority(r.kind)) this.reached(drop.id);
        else return;
      }
    }
    this.lastCreated = Math.max(r.createdAt, this.lastCreated + 1);
    const row: OutboxRow = { ...r, createdAt: this.lastCreated, attempts: 0, nextAt: now + OUTBOX.backoffMs[0]! };
    this.rows.set(row.id, row);
    void this.store.put(row).catch(() => undefined);
  }

  reached(id: string): void {
    if (this.rows.delete(id)) void this.store.remove(id).catch(() => undefined);
  }

  /** Drops rows past their priority TTL. Returns how many. */
  prune(now: number): number {
    let n = 0;
    for (const r of [...this.rows.values()]) {
      const ttl = OUTBOX.maxAgeByPriority[outboxPriority(r.kind)] ?? OUTBOX.maxAgeMs;
      if (now - r.createdAt > ttl) {
        this.reached(r.id);
        n++;
      }
    }
    return n;
  }

  /** Earliest next attempt, null when empty. */
  nextDue(): number | null {
    let m: number | null = null;
    for (const r of this.rows.values()) if (m === null || r.nextAt < m) m = r.nextAt;
    return m;
  }

  /** Clears in-memory rows without touching persistent store (caller wipes SQLite). */
  clear(): void {
    this.rows.clear();
  }

  /** Oldest unsent row of these kinds (SMS fallback). */
  oldest(kinds: readonly string[]): OutboxRow | null {
    let o: OutboxRow | null = null;
    for (const r of this.rows.values()) if (kinds.includes(r.kind) && (!o || r.createdAt < o.createdAt)) o = r;
    return o;
  }

  private pendingAll = false;

  /**
   * Sends due rows (`all`: every row, the online transition) through `send`. Concurrent calls share one pass;
   * if `all=true` arrives mid-pass, a follow-up full pass runs immediately after.
   * Returns how many were delivered.
   */
  flush(now: number, send: (r: OutboxRow) => Promise<boolean>, all = false): Promise<number> {
    if (this.flushing) {
      if (all) this.pendingAll = true;
      return this.flushing;
    }
    const run = async (): Promise<number> => {
      let total = await this.pass(now, send, all);
      while (this.pendingAll) {
        this.pendingAll = false;
        total += await this.pass(now, send, true);
      }
      return total;
    };
    this.flushing = run().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async pass(now: number, send: (r: OutboxRow) => Promise<boolean>, all: boolean): Promise<number> {
    this.prune(now);
    // Safety priority first (P0 -> P1 -> P2), then oldest first within the same priority so a start never lands after stop.
    const due = [...this.rows.values()]
      .filter((r) => all || r.nextAt <= now)
      .sort((a, b) => outboxPriority(a.kind) - outboxPriority(b.kind) || a.createdAt - b.createdAt);
    let ok = 0;
    for (const r of due) {
      const sent = await send(r).catch(() => false);
      if (!this.rows.has(r.id)) {
        if (sent) ok++;
        continue;
      }
      if (sent) {
        this.reached(r.id);
        ok++;
        continue;
      }
      r.attempts++;
      const d = OUTBOX.backoffMs[Math.min(r.attempts, OUTBOX.backoffMs.length - 1)]!;
      r.nextAt = now + d;
      void this.store.put(r).catch(() => undefined);
    }
    return ok;
  }
}

/** Fires on an offline → online edge only (the first reading never fires). */
export class OnlineEdge {
  private last: boolean | null = null;
  update(online: boolean): boolean {
    const edge = this.last === false && online;
    this.last = online;
    return edge;
  }
}

/**
 * Races the relays for one event: the first relay that accepts wins (Promise.any), each relay gets `timeoutMs` to
 * connect and publish. Sockets this race opened that never answered are closed (a stuck connect on one bar would
 * otherwise sit in the pool); sockets that were already up stay for the live subscription.
 */
export async function raceRelays(pool: RelayPool, relays: string[], ev: NostrEvent, timeoutMs: number = OUTBOX.relayTimeoutMs): Promise<boolean> {
  if (relays.length === 0) return false;
  const before = pool.listConnectionStatus?.();
  const answered = new Set<string>();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const tries = pool.publish(relays, ev).map(
    (p, i) =>
      new Promise<string>((resolve, reject) => {
        timers.push(setTimeout(() => reject(new Error('timeout')), timeoutMs));
        p.then(
          () => {
            answered.add(relays[i]!);
            resolve(relays[i]!);
          },
          (e: unknown) => reject(e),
        );
      }),
  );
  let ok: boolean;
  try {
    await firstOk(tries);
    ok = true;
  } catch {
    ok = false;
  }
  // Give the other relays the rest of their window to store a second copy, then close the dead ones.
  void Promise.allSettled(tries).then(() => {
    for (const t of timers) clearTimeout(t);
    const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();
    const beforeUp = new Set<string>();
    if (before) for (const [k, v] of before) if (v === true) beforeUp.add(norm(k));
    const stale = relays.filter((r) => !answered.has(r) && !beforeUp.has(norm(r)));
    if (stale.length) pool.close?.(stale);
  });
  return ok;
}

function firstOk<T>(ps: Promise<T>[]): Promise<T> {
  if (typeof Promise.any === 'function') return Promise.any(ps);
  return new Promise<T>((resolve, reject) => {
    let left = ps.length;
    if (left === 0) reject(new Error('none'));
    for (const p of ps)
      p.then(resolve, () => {
        if (--left === 0) reject(new Error('all failed'));
      });
  });
}

// --- SMS fallback ---------------------------------------------------------------------------------------------------

/** Keeps digits and one leading '+'; '' when it is not a phone number. */
export function cleanPhone(raw: string): string {
  const s = raw.trim();
  const digits = s.replace(/\D/g, '');
  if (digits.length < 3 || digits.length > 15) return '';
  return (s.startsWith('+') ? '+' : '') + digits;
}

/** `sms:` URI the user sends themselves (no SEND_SMS permission). Coordinates rounded to 5 decimals (~1 m). */
export function smsUri(phone: string, text: string, lat: number | null, lng: number | null, ios = false): string | null {
  const num = cleanPhone(phone);
  if (!num) return null;
  const where = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng) ? ` ${lat.toFixed(5)},${lng.toFixed(5)} https://maps.google.com/?q=${lat.toFixed(5)},${lng.toFixed(5)}` : '';
  // No position: drop the "Last position:" lead-in's trailing colon. iOS Messages requires `&body=`, Android `?body=`.
  const sep = ios ? '&' : '?';
  return `sms:${num}${sep}body=${encodeURIComponent(where ? `${text}${where}` : text.replace(/\s*:\s*$/, ''))}`;
}

/**
 * When to offer the SMS: armed when an SOS or check-in alert starts, disarmed when anything of it leaves the phone
 * or it ends; due once, `OUTBOX.smsAfterMs` after arming.
 */
export class SmsFallback {
  private armedAt: number | null = null;
  private fired = false;
  arm(now: number): void {
    if (this.armedAt === null) {
      this.armedAt = now;
      this.fired = false;
    }
  }
  disarm(): void {
    this.armedAt = null;
  }
  get armed(): boolean {
    return this.armedAt !== null && !this.fired;
  }
  dueAt(): number | null {
    return this.armed ? this.armedAt! + OUTBOX.smsAfterMs : null;
  }
  /** True once, when due and the user opted in with a number. */
  take(now: number, enabled: boolean, phone: string): boolean {
    if (!this.armed || !Number.isFinite(now) || now < this.armedAt! + OUTBOX.smsAfterMs || !enabled || !cleanPhone(phone)) return false;
    this.fired = true;
    return true;
  }
}
