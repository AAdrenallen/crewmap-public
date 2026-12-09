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
  if (kind === 'hardBrake' || kind === 'cornering') return PRESENCE_CADENCE.swerveBurstMs;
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
export function staySince(p: { t: number; spd: number | null; stayFrom?: number }, now: number): number | null {
  if (p.stayFrom === undefined || (p.spd !== null && p.spd >= 1)) return null;
  if (now - p.stayFrom < STAY_SHOWN.minMs || now - p.t > STAY_SHOWN.maxAgeMs) return null;
  return p.stayFrom;
}
