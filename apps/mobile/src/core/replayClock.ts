/**
 * Dev replay time rate: replay fix timestamps advance `rate`× faster than the wall clock. The map motion smoother
 * runs on fix time, so it reads this to extrapolate at the replayed pace. 1 outside replays.
 */
let rate = 1;

export function replayRate(): number {
  return rate;
}

export function setReplayRate(r: number): void {
  rate = r > 0 ? r : 1;
}

/** A replayed trip is closed this far (replay time) past its last fix: well beyond the stop dwell. */
export const REPLAY_CLOSE_AFTER_MS = 15 * 60_000;

/**
 * Replay-time bookkeeping across dev replays. Replay fix times run ahead of the wall clock, so each replay must start
 * after the previous one's last fix, and a replay that was interrupted mid-drive must have its trip closed first:
 * otherwise the trip detector drops the new fixes as out of order and then splices the rest onto the old trip.
 */
export class ReplayTimeline {
  /** Replay time at which the last replay's trip was closed. */
  private closedAt = 0;
  /** Replay time of the last injected fix of the running replay (0 = none open). */
  private lastFixT = 0;

  /** Starting a replay: its replay-time base, and when a still-open earlier replay's trip must be closed (null if none). */
  begin(wallNow: number): { now: number; closeAt: number | null } {
    const closeAt = this.stop();
    return { now: Math.max(wallNow, this.closedAt + 60_000), closeAt };
  }

  fix(t: number): void {
    this.lastFixT = t;
  }

  /** The running replay ended or was stopped: replay time to close its trip at, or null if it injected nothing. */
  stop(): number | null {
    if (this.lastFixT === 0) return null;
    return this.end(this.lastFixT);
  }

  /** The replay ended after its last fix at `lastT`: replay time to close its trip at. */
  end(lastT: number): number {
    this.closedAt = lastT + REPLAY_CLOSE_AFTER_MS;
    this.lastFixT = 0;
    return this.closedAt;
  }
}

/** Wall-clock ms until replay time `offsetMs` (since the first fix) is due at `speedup`; never negative. */
export function paceDelay(wallStart: number, offsetMs: number, speedup: number, now: number): number {
  return Math.max(0, wallStart + offsetMs / speedup - now);
}

/**
 * Waits until replay time `offsetMs` is due on the wall clock. Paced on an absolute timeline, so the time spent
 * processing a fix never stretches the cadence. Always a macrotask, even when behind: a replay that cannot keep up
 * (high speedup in a dev build) used to chain microtasks only, starving touches, timers and renders until it ended.
 */
export function pace(wallStart: number, offsetMs: number, speedup: number): Promise<void> {
  const wait = paceDelay(wallStart, offsetMs, speedup, Date.now());
  return new Promise((r) => setTimeout(r, wait));
}
