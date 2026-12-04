import { haversineM, type LatLng } from '../geo';

/** "Let <name> know when I'm close" (D81): all tunables. Time-based, never distance. */
export const NEAR_ALERT = {
  /** Offer when the destination is within this of a crewmate's current / last position. */
  offerRadiusM: 300,
  /** Remaining-time thresholds (minutes), largest first. Each fires once per trip. */
  minutes: [10, 5],
  /** The remaining time must stay under a threshold this long before it counts (a jittery ETA dip is ignored). */
  confirmMs: 20_000,
  /** A dip is forgotten when the remaining time climbs this far back above the threshold. */
  releaseS: 60,
} as const;

/** The crewmate whose position is nearest the destination, within the offer radius (the destination may be them). */
export function nearCrewmate<F extends LatLng>(dest: LatLng, friends: Record<string, F | null | undefined>, radiusM: number = NEAR_ALERT.offerRadiusM): string | null {
  let best: string | null = null;
  let bestM = radiusM;
  for (const [id, f] of Object.entries(friends)) {
    if (!f || !Number.isFinite(f.lat) || !Number.isFinite(f.lng)) continue;
    const d = haversineM(dest, f);
    if (d <= bestM) {
      bestM = d;
      best = id;
    }
  }
  return best;
}

/**
 * Threshold crossing on the remaining travel time. `update` returns the minutes of a threshold to announce (at most
 * one per call) once the remaining time stayed under it for `confirmMs`; each threshold fires once per instance
 * (create one per trip). Thresholds already behind when the first sample arrives are skipped, except none are sent
 * late: if several are crossed at once only the smallest is announced.
 */
export class NearWatch {
  private readonly done = new Set<number>();
  private readonly since = new Map<number, number>();
  private first = true;

  update(remainingS: number, now: number): number | null {
    const mins = NEAR_ALERT.minutes;
    if (this.first) {
      this.first = false;
      // Already inside a threshold when armed: it is not a crossing, so it never fires.
      for (const m of mins) if (remainingS <= m * 60) this.done.add(m);
    }
    let fire: number | null = null;
    for (const m of mins) {
      if (this.done.has(m)) continue;
      const lim = m * 60;
      if (remainingS <= lim) {
        const s = this.since.get(m) ?? now;
        this.since.set(m, s);
        if (now - s >= NEAR_ALERT.confirmMs) fire = fire === null || m < fire ? m : fire;
      } else if (remainingS > lim + NEAR_ALERT.releaseS) this.since.delete(m);
    }
    if (fire === null) return null;
    for (const m of mins) if (m >= fire) this.done.add(m);
    return fire;
  }
}

/** ETA-slip note (D97): all tunables. */
export const ETA_SLIP = {
  /** Tell them when the ETA is this many minutes later than the one they were last told. */
  stepMin: 10,
  /** The slip must hold this long before it counts (traffic jitter). */
  confirmMs: 60_000,
  /** A pending slip is forgotten when it falls back below this many minutes. */
  releaseMin: 7,
  /** At most this many notes per trip. */
  maxPerTrip: 3,
} as const;

/**
 * Watches my ETA (ms epoch) against the one the crewmate was last told. `update` returns `{ lateMin, eta }` when it
 * slipped by at least `stepMin` for `confirmMs`; the told ETA then becomes the new one, so the next note needs another
 * full step. Create one per trip; the first sample is the ETA they were told.
 */
export class SlipWatch {
  private told: number | null = null;
  private since: number | null = null;
  private sent = 0;

  update(eta: number, now: number): { lateMin: number; eta: number } | null {
    if (this.told === null) {
      this.told = eta;
      return null;
    }
    if (this.sent >= ETA_SLIP.maxPerTrip) return null;
    const slip = (eta - this.told) / 60_000;
    if (slip < ETA_SLIP.stepMin) {
      if (slip < ETA_SLIP.releaseMin) this.since = null;
      return null;
    }
    this.since ??= now;
    if (now - this.since < ETA_SLIP.confirmMs) return null;
    this.told = eta;
    this.since = null;
    this.sent += 1;
    return { lateMin: Math.round(slip), eta };
  }
}
