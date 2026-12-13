/**
 * SOS (D73): one hold-to-confirm press tells every crewmate where I am, then repeats my position until I stop it or
 * it times out. Pure logic: the phone feeds fixes and the clock, sends what this returns. Never calls anyone.
 * Tunables are covered by test/sos.test.ts.
 */
export const SOS = {
  /** Hold the button this long to send (no accidental triggers, no typing). */
  holdMs: 3000,
  /** Position repeat while active. */
  repeatS: 60,
  /** Auto-stop after this long. */
  maxDurationS: 900,
  /** Never send two updates closer than this (fix storms, double taps). */
  minGapS: 15,
  /** Starts allowed per rolling hour (a stuck button cannot spam the crew). */
  maxStartsPerHour: 3,
  /** A receiver drops an alert this long after its last message once it should have ended (sender went silent). */
  receiverGraceS: 120,
} as const;

/**
 * Who gets my SOS (and the crash-countdown SOS). Absent = included, so the default is every crewmate of every crew.
 * A person switched on explicitly is included even if their crew is off; switched off, never.
 */
export interface SosRecipientPrefs {
  crews?: Record<string, boolean>;
  people?: Record<string, boolean>;
}

export function sosIncludes(p: SosRecipientPrefs | undefined, circleId: string, deviceId: string): boolean {
  const person = p?.people?.[deviceId];
  if (person !== undefined) return person;
  return p?.crews?.[circleId] !== false;
}

/** Sender-side feedback policy (D109): silent SOS suppresses sender banner/haptics/sound; receivers are unchanged. */
export function sosSenderEffects(silent: boolean): { banner: boolean; haptic: boolean; sound: boolean } {
  return silent ? { banner: false, haptic: false, sound: false } : { banner: true, haptic: true, sound: true };
}

export interface SosFix {
  t: number;
  lat: number;
  lng: number;
  acc: number;
}

/** Wire payload of the 'sos' kind (sealed to each recipient). */
export type SosMsg =
  | { v: 1; s: 'start' | 'update'; id: string; t: number; until: number; lat: number | null; lng: number | null; acc: number | null; bat: number | null }
  | { v: 1; s: 'stop'; id: string; t: number };

export type SosStopReason = 'cancel' | 'timeout';

export class SosSession {
  private id: string | null = null;
  private startedAt = 0;
  private lastSentAt = -Infinity;
  private sentWithPos = false;
  private last: SosFix | null = null;
  private starts: number[] = [];

  constructor(private readonly newId: () => string) {}

  get active(): boolean {
    return this.id !== null;
  }

  get until(): number | null {
    return this.id ? this.startedAt + SOS.maxDurationS * 1000 : null;
  }

  /** Latest fix (and battery, 0–1) to report. Returns an update to send now if this is the first position of the session. */
  fix(f: SosFix, now: number, bat: number | null = null): SosMsg | null {
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng)) return null;
    this.last = f;
    if (this.id && !this.sentWithPos) return this.send('update', now, bat);
    return null;
  }

  /** Hold confirmed. Null if already active or over the hourly start limit. */
  start(now: number, bat: number | null = null): SosMsg | null {
    if (this.id) return null;
    this.starts = this.starts.filter((s) => now - s < 3600_000);
    if (this.starts.length >= SOS.maxStartsPerHour) return null;
    this.starts.push(now);
    this.id = this.newId();
    this.startedAt = now;
    this.lastSentAt = -Infinity;
    this.sentWithPos = false;
    return this.send('start', now, bat, true);
  }

  /** Repeat or auto-stop. Call on every timer tick and fix. */
  tick(now: number, bat: number | null = null): SosMsg | null {
    if (!this.id) return null;
    if (now - this.startedAt >= SOS.maxDurationS * 1000) return this.stop(now);
    if (now - this.lastSentAt >= SOS.repeatS * 1000) return this.send('update', now, bat);
    return null;
  }

  cancel(now: number): SosMsg | null {
    return this.id ? this.stop(now) : null;
  }

  /** Next time tick() has something to do. */
  dueAt(): number | null {
    if (!this.id) return null;
    return Math.min(this.lastSentAt + SOS.repeatS * 1000, this.startedAt + SOS.maxDurationS * 1000);
  }

  private stop(now: number): SosMsg {
    const msg: SosMsg = { v: 1, s: 'stop', id: this.id!, t: now };
    this.id = null;
    return msg;
  }

  private send(s: 'start' | 'update', now: number, bat: number | null, force = false): SosMsg | null {
    if (!force && now - this.lastSentAt < SOS.minGapS * 1000) return null;
    this.lastSentAt = now;
    const f = this.last;
    if (f) this.sentWithPos = true;
    return {
      v: 1,
      s,
      id: this.id!,
      t: now,
      until: this.startedAt + SOS.maxDurationS * 1000,
      lat: f ? f.lat : null,
      lng: f ? f.lng : null,
      acc: f ? Math.round(f.acc) : null,
      bat: bat === null ? null : Math.round(bat * 100) / 100,
    };
  }
}

/** Validates an incoming payload (already decrypted). */
export function parseSos(v: unknown): SosMsg | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const num = (k: string): number | null => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : null);
  const id = typeof o.id === 'string' && o.id.length > 0 && o.id.length <= 64 ? o.id : null;
  const t = num('t');
  if (o.v !== 1 || !id || t === null) return null;
  if (o.s === 'stop') return { v: 1, s: 'stop', id, t };
  if (o.s !== 'start' && o.s !== 'update') return null;
  const until = num('until');
  if (until === null) return null;
  let lat = num('lat');
  let lng = num('lng');
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) lat = lng = null;
  const bat = num('bat');
  // A sender cannot keep an alert alive longer than the max duration.
  const cappedUntil = Math.min(until, t + SOS.maxDurationS * 1000);
  return { v: 1, s: o.s, id, t, until: cappedUntil, lat, lng, acc: lat === null ? null : num('acc'), bat: bat !== null && bat >= 0 && bat <= 1 ? bat : null };
}

export interface SosAlert {
  id: string;
  since: number;
  t: number;
  until: number;
  lat: number | null;
  lng: number | null;
  acc: number | null;
  bat: number | null;
}

/** What the receiver should do with a message: notify loudly on 'new', refresh silently on 'update'. */
export type SosInboxEvent = 'new' | 'update' | 'stop' | null;

/** Receiver side: one active alert per sender, ordered by message time, expired when the sender goes silent. */
export class SosInbox {
  private readonly alerts = new Map<string, SosAlert>();
  private readonly stopped = new Map<string, number>();

  apply(sender: string, m: SosMsg, now: number): SosInboxEvent {
    if (!Number.isFinite(now)) return null;
    this.expire(now);
    const cur = this.alerts.get(sender);
    const stopKey = `${sender}:${m.id}`;
    if (m.s === 'stop') {
      const stopUntil = Math.max(now, cur && cur.id === m.id ? cur.until : m.t + SOS.maxDurationS * 1000) + SOS.receiverGraceS * 1000;
      this.stopped.set(stopKey, stopUntil);
      if (!cur || cur.id !== m.id || m.t < cur.t) return null;
      this.alerts.delete(sender);
      return 'stop';
    }
    if (this.stopped.has(stopKey)) return null;
    if (now > m.until + SOS.receiverGraceS * 1000) return null;
    if (cur && cur.id === m.id) {
      if (m.t <= cur.t) return null;
      this.alerts.set(sender, { ...cur, t: m.t, until: m.until, lat: m.lat ?? cur.lat, lng: m.lng ?? cur.lng, acc: m.lat !== null ? m.acc : cur.acc, bat: m.bat ?? cur.bat });
      return 'update';
    }
    if (cur && m.t < cur.t) return null;
    this.alerts.set(sender, { id: m.id, since: m.t, t: m.t, until: m.until, lat: m.lat, lng: m.lng, acc: m.acc, bat: m.bat });
    return 'new';
  }

  /** Drops alerts whose sender went silent past the end. Returns the senders dropped. */
  expire(now: number): string[] {
    if (!Number.isFinite(now)) return [];
    const gone: string[] = [];
    for (const [k, a] of this.alerts) if (now > a.until + SOS.receiverGraceS * 1000) gone.push(k);
    for (const k of gone) this.alerts.delete(k);
    for (const [k, until] of this.stopped) if (now > until) this.stopped.delete(k);
    return gone;
  }

  snapshot(): Record<string, SosAlert> {
    return Object.fromEntries(this.alerts);
  }
}
