import { haversineM, type LatLng } from '../geo';

/**
 * Watch me home: set an arrival deadline. At the deadline the phone asks once "are you home?"; unanswered after the
 * grace period, the opted-in crewmates get the same sealed check-in alert as D66. Arriving at a home place, tapping
 * "I'm OK" or cancelling ends it. Pure: every time is the caller's.
 */
export const WATCH_HOME = {
  /** Deadline choices offered (minutes). */
  choicesMin: [15, 30, 60, 90, 120, 180] as readonly number[],
  /** Unanswered this long after the ask, the crew is told. */
  graceS: 180,
  /** Inside this distance of a home place counts as arrived. */
  arriveM: 150,
  /** One extension adds this much. */
  extendMin: 15,
} as const;

export type WatchPhase = 'none' | 'armed' | 'asked' | 'alerted';

export type WatchAction =
  | { kind: 'ask'; deadline: number }
  | { kind: 'alert'; deadline: number; askedAt: number }
  /** Ended before the crew was told. */
  | { kind: 'end'; why: 'arrived' | 'ok' | 'cancel' }
  /** Ended after the crew was told: they hear it is fine. */
  | { kind: 'resolve'; why: 'arrived' | 'ok' | 'cancel' };

export interface WatchSnapshot {
  phase: WatchPhase;
  deadline: number | null;
  askedAt: number | null;
}

export class WatchHome {
  private phase: WatchPhase = 'none';
  private deadline: number | null = null;
  private askedAt: number | null = null;

  snapshot(): WatchSnapshot {
    return { phase: this.phase, deadline: this.deadline, askedAt: this.askedAt };
  }

  /** Start (or restart) a watch ending `minutes` from `now`. Choices are clamped to the offered range. */
  arm(now: number, minutes: number): void {
    const lo = Math.min(...WATCH_HOME.choicesMin);
    const hi = Math.max(...WATCH_HOME.choicesMin);
    const m = Math.min(hi, Math.max(lo, Math.round(minutes)));
    this.phase = 'armed';
    this.deadline = now + m * 60_000;
    this.askedAt = null;
  }

  /** Put a saved watch back (after an app restart). An asked watch keeps its ask time, so the grace period is not restarted. */
  restore(deadline: number, askedAt: number | null, alerted = false): void {
    this.deadline = deadline;
    this.askedAt = askedAt;
    this.phase = alerted ? 'alerted' : askedAt === null ? 'armed' : 'asked';
  }

  /** When `tick` should run next (epoch ms), null when idle or already alerted. */
  dueAt(): number | null {
    if (this.phase === 'armed') return this.deadline;
    if (this.phase === 'asked' && this.askedAt !== null) return this.askedAt + WATCH_HOME.graceS * 1000;
    return null;
  }

  tick(now: number): WatchAction[] {
    const due = this.dueAt();
    if (!Number.isFinite(now) || due === null || now < due || this.deadline === null) return [];
    if (this.phase === 'armed') {
      this.phase = 'asked';
      this.askedAt = now;
      return [{ kind: 'ask', deadline: this.deadline }];
    }
    this.phase = 'alerted';
    return [{ kind: 'alert', deadline: this.deadline, askedAt: this.askedAt ?? now }];
  }

  /** A position fix: reaching a home place ends the watch. Bad fixes (accuracy over 100 m) are ignored. */
  fix(p: LatLng & { accuracy: number }, homes: readonly (LatLng & { radiusM?: number })[]): WatchAction[] {
    if (this.phase === 'none' || p.accuracy > 100) return [];
    const home = homes.some((h) => haversineM(h, p) <= Math.max(WATCH_HOME.arriveM, h.radiusM ?? 0));
    return home ? this.end('arrived') : [];
  }

  /** "I'm OK" / "I'm home". */
  answer(): WatchAction[] {
    return this.end('ok');
  }

  cancel(): WatchAction[] {
    return this.end('cancel');
  }

  /** Push the deadline out once more while it is still pending (armed, or asked: answering "later"). */
  extend(now: number): boolean {
    if (this.phase !== 'armed' && this.phase !== 'asked') return false;
    this.phase = 'armed';
    this.deadline = Math.max(now, this.deadline ?? now) + WATCH_HOME.extendMin * 60_000;
    this.askedAt = null;
    return true;
  }

  private end(why: 'arrived' | 'ok' | 'cancel'): WatchAction[] {
    const was = this.phase;
    this.phase = 'none';
    this.deadline = null;
    this.askedAt = null;
    if (was === 'none') return [];
    return [{ kind: was === 'alerted' ? 'resolve' : 'end', why }];
  }
}
