import { haversineM, type LatLng } from '../geo';

/** Pure presence-cadence rules (docs/BATTERY.md "Presence cadence"), shared by tracking and tests. */
export const PRESENCE_CADENCE = {
  /** Offline trail: keep a point only this far apart in time or space, so a long dead zone keeps its shape. */
  trailGapMs: 30_000,
  trailMoveM: 50,
  /** 60 points ≥ 30 s apart: at least 30 min of path, ~2 KB on the wire. */
  trailCap: 60,
  /** Stopped while driving (a light, a queue): below this speed and within this distance of the last publish... */
  holdSpeedMs: 1,
  holdMoveM: 15,
  /** ...publish at most this often instead of the 5 / 15 s driving cadence. */
  holdEveryMs: 30_000,
  /** Still and backgrounded: a free OS last-known fix younger than this is used as is. */
  wakeFreeAgeMs: 15 * 60_000,
  /** Only when the best position we have is older than this does a wake pay for an active coarse fix. */
  wakeActiveAgeMs: 60 * 60_000,
  /** A cached fix vaguer than this (or than the stored one, if worse) is not used. */
  wakeMaxAccM: 200,
  /**
   * Alert burst: a crash-like spike publishes at once, then any movement every `burstEveryMs` (no stationary hold,
   * driving request kept) for `crashBurstMs`, so friends see where the car stopped within seconds, not at the next
   * 15 s-5 min beat. A hard brake or harsh cornering (how leaving the road usually starts) gets the same for
   * `swerveBurstMs`, while a friend is watching.
   */
  burstEveryMs: 4_000,
  crashBurstMs: 180_000,
  swerveBurstMs: 30_000,
  /** Re-triggers inside this gap only extend the burst; they do not force another immediate publish. */
  burstPublishGapMs: 4_000,
} as const;

/** Which risky events start an alert burst, and for how long (ms); 0 = none. */
export function alertBurstMs(kind: string): number {
  if (kind === 'crash') return PRESENCE_CADENCE.crashBurstMs;
  if (kind === 'hardBrake' || kind === 'cornering' || kind === 'offRoad') return PRESENCE_CADENCE.swerveBurstMs;
  return 0;
}

/** Publish interval: the normal one, or the alert-burst one while a burst runs. */
export function presenceEveryMs(normalMs: number, now: number, burstUntil: number): number {
  return now < burstUntil ? Math.min(normalMs, PRESENCE_CADENCE.burstEveryMs) : normalMs;
}

export interface TimedPoint extends LatLng {
  t: number;
}

/** Whether a new offline fix is worth keeping in the trail (first point, or far enough in time or space). */
export function keepTrailPoint(last: TimedPoint | null, f: TimedPoint): boolean {
  if (!last) return true;
  return f.t - last.t >= PRESENCE_CADENCE.trailGapMs || haversineM(last, f) >= PRESENCE_CADENCE.trailMoveM;
}

/**
 * Stopped while driving: hold the publish (the position has not changed) until `holdEveryMs` since the last one.
 * Any real movement, or an unknown speed, never holds.
 */
export function stationaryHold(lastPub: LatLng | null, f: LatLng & { speed: number | null }, sinceLastMs: number): boolean {
  if (!lastPub || f.speed === null || f.speed >= PRESENCE_CADENCE.holdSpeedMs) return false;
  if (haversineM(lastPub, f) >= PRESENCE_CADENCE.holdMoveM) return false;
  return sinceLastMs < PRESENCE_CADENCE.holdEveryMs;
}

/**
 * Still-phone wake: which position to publish. The newer of the stored fix and the OS's free last-known fix, when
 * young enough; `active` asks for one coarse (Wi-Fi/cell) fix only when everything we have is over an hour old.
 */
export function pickWakeFix<F extends TimedPoint & { accuracy: number }>(
  stored: F | null,
  lastKnown: F | null,
  now: number,
): { fix: F | null; active: boolean } {
  // The OS cache is shared with other apps: a newer but much vaguer (cell, km-wide) fix must not replace a good one.
  const usable = (f: F | null) => !!f && f.accuracy <= Math.max(PRESENCE_CADENCE.wakeMaxAccM, stored?.accuracy ?? 0);
  const lk = usable(lastKnown) ? lastKnown : null;
  const best = !stored ? lk : !lk ? stored : lk.t > stored.t ? lk : stored;
  if (!best) return { fix: null, active: true };
  return { fix: best, active: now - best.t > PRESENCE_CADENCE.wakeActiveAgeMs };
}

/** "At X since 14:02": shown once a stay lasts this long, and while the last update is younger than `maxAgeMs`. */
export const STAY_SHOWN = { minMs: 10 * 60_000, maxAgeMs: 12 * 3600_000 } as const;

/**
 * When a friend's stay began, for display; null when they are moving, the stay is short, or the last update is so
 * old (phone off, app closed) that "since" would no longer be honest. Idle phones update rarely by design (the
 * OS wakes them when they leave), so a still friend reads "at home since 14:02" rather than only "3 h ago".
 */
export function staySince(p: { t: number; spd: number | null; stayFrom?: number; seen?: number; receivedAt?: number }, now: number): number | null {
  if (p.stayFrom === undefined || (p.spd !== null && p.spd >= 1)) return null;
  if (now - p.stayFrom < STAY_SHOWN.minMs || now - presenceFreshAt(p) > STAY_SHOWN.maxAgeMs) return null;
  return p.stayFrom;
}

/** A friend's position reads "last known" once nothing newer arrived for this long (D146, friend sheet and map). */
export const PRESENCE_STALE_MS = 5 * 60_000;
/** Map markers show a battery glyph below this charge, not while charging (D146). */
export const MARKER_LOW_BAT_PCT = 20;

export interface MarkerState {
  /** Faded last-known pin: stale and not in a stay. */
  stale: boolean;
  /** "since HH:MM" time: the stay start, or the last update when stale; null when live. */
  since: number | null;
  /** The last update is older than `STAY_SHOWN.maxAgeMs`: show an age, a bare clock time would mislead. */
  old: boolean;
  lowBat: boolean;
}

/**
 * How a friend's map marker reads (D146). Idle phones check in rarely by design, so a friend in a stay is not dimmed
 * (the chip says since when they are there); a quiet friend who is not in a stay fades and says since when.
 */
export function markerState(
  p: { t: number; spd: number | null; stayFrom?: number; seen?: number; receivedAt?: number; bat: number | null; chg: boolean },
  now: number,
): MarkerState {
  const fresh = presenceFreshAt(p);
  const lowBat = p.bat !== null && !p.chg && p.bat < MARKER_LOW_BAT_PCT;
  const stay = staySince(p, now);
  if (stay !== null) return { stale: false, since: stay, old: false, lowBat };
  if (now - fresh <= PRESENCE_STALE_MS) return { stale: false, since: null, old: false, lowBat };
  return { stale: true, since: fresh, old: now - fresh > STAY_SHOWN.maxAgeMs, lowBat };
}

/**
 * Idle (still) presence cadence by battery and place (D128). Direction: a still phone at its own or a crewmate's home
 * is vouched for by its exit fence, so it checks in rarely; elsewhere it checks in more often, as battery allows;
 * on a charger often anywhere; and a phone sitting with a crewmate whose phone carries the check-ins (more battery,
 * or charging) checks in rarely. The low-battery heartbeat (D105, ≤ 18 %) keeps its own 12 min ping.
 */
export const IDLE_CADENCE = {
  chargingMs: 5 * 60_000,
  homeMs: 30 * 60_000,
  carriedMs: 60 * 60_000,
  awayHighMs: 10 * 60_000,
  awayMidMs: 20 * 60_000,
  awayLowMs: 30 * 60_000,
  highPct: 50,
  midPct: 25,
  /** A home place counts within its radius plus this. */
  homeMarginM: 100,
  /** Together: both still, precise, within this and with fixes at least this good. */
  togetherM: 50,
  togetherAccM: 50,
  /** The crewmate's check-in must be this recent to carry mine. */
  togetherFreshMs: 20 * 60_000,
  /** Battery lead (points) the other phone needs to carry mine; closer than that, the lower device id carries. */
  electMarginPct: 5,
} as const;

export function idleEveryMs(i: { charging: boolean; batteryPct: number | null; atHome: boolean; carried: boolean }): number {
  const c = IDLE_CADENCE;
  if (i.charging) return c.chargingMs;
  if (i.carried) return c.carriedMs;
  if (i.atHome) return c.homeMs;
  if (i.batteryPct === null) return c.awayMidMs;
  return i.batteryPct >= c.highPct ? c.awayHighMs : i.batteryPct >= c.midPct ? c.awayMidMs : c.awayLowMs;
}

/** At one of the given home places (own or a crewmate's shared home). */
export function atHomePlace(f: LatLng, places: readonly (LatLng & { type: string; radiusM: number })[]): boolean {
  return places.some((p) => (p.type === 'home' || p.type === 'home2') && haversineM(p, f) <= p.radiusM + IDLE_CADENCE.homeMarginM);
}

export interface IdlePeer extends LatLng {
  id: string;
  acc: number;
  /** Battery %, null = hidden or unknown (such a phone never carries). */
  bat: number | null;
  chg: boolean;
}

/**
 * Still together with crewmates: which one's check-ins carry mine (null = none, I check in myself). Every phone runs
 * the same rule on the same presences, so the pair agrees without messaging; a disagreement fails safe (both check in).
 */
export function carriedBy(me: IdlePeer, others: readonly (IdlePeer & { freshAt: number; still: boolean })[], now: number): string | null {
  const c = IDLE_CADENCE;
  if (me.acc > c.togetherAccM || me.bat === null) return null;
  const score = (p: IdlePeer) => (p.chg ? 1000 : 0) + (p.bat ?? 0);
  const beats = (a: IdlePeer, b: IdlePeer) => {
    const lead = score(a) - score(b);
    return lead > c.electMarginPct || (Math.abs(lead) <= c.electMarginPct && a.id < b.id);
  };
  let best: (typeof others)[number] | null = null;
  for (const o of others) {
    if (!o.still || o.bat === null || o.acc > c.togetherAccM || now - o.freshAt > c.togetherFreshMs) continue;
    if (haversineM(me, o) > c.togetherM) continue;
    if (beats(o, me) && (!best || beats(o, best))) best = o;
  }
  return best?.id ?? null;
}

/**
 * Receiver side: a still friend sitting with a crewmate whose check-ins are newer is known to be there as recently
 * as that crewmate (their own exit fence would have reported leaving alone). Returns the newest such time and who.
 */
export function togetherFreshAt(
  p: LatLng & { acc: number; spd: number | null; freshAt: number },
  others: readonly (LatLng & { id: string; acc: number; spd: number | null; freshAt: number })[],
  now: number,
): { freshAt: number; by: string | null } {
  const c = IDLE_CADENCE;
  let best = { freshAt: p.freshAt, by: null as string | null };
  // A carried phone still checks in hourly; one silent longer (dead, force-stopped) is not vouched for by anyone.
  if ((p.spd !== null && p.spd >= 1) || p.acc > c.togetherAccM || now - p.freshAt > c.carriedMs + 15 * 60_000) return best;
  for (const o of others) {
    if ((o.spd !== null && o.spd >= 1) || o.acc > c.togetherAccM || haversineM(p, o) > c.togetherM) continue;
    if (o.freshAt > best.freshAt) best = { freshAt: o.freshAt, by: o.id };
  }
  return best;
}

/** When a friend was last known to be at their shown position: the fix time, or a later still check-in (`seen`). */
export function presenceFreshAt(p: { t: number; seen?: number; receivedAt?: number }): number {
  if (p.seen === undefined || !Number.isFinite(p.seen) || p.seen <= p.t) return p.t;
  // The sender's clock: never later than when it reached us.
  return p.receivedAt !== undefined ? Math.max(p.t, Math.min(p.seen, p.receivedAt)) : p.seen;
}
