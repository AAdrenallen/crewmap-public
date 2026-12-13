/**
 * One render clock for all map motion (own puck, every friend marker). Ticks land on wall-clock multiples of
 * SLOT_MS, so every job due in a slot runs in the same JS pass (one batched React commit, one native view update
 * pass) instead of N unsynchronised intervals; NTP-synced phones tick in phase too. Each job says when it next
 * needs to run, so a slow walker or a zoomed-out car is redrawn far less often than a fast car up close.
 */
/** 8 Hz ceiling: with dead-reckoned poses and ≤3 pt steps this reads as continuous motion at a fraction of 20 Hz's cost. */
export const SLOT_MS = 125;

/** A job returns the delay (ms) to its next run, or null when it is done (idle until restarted). */
export type FrameJob = (now: number) => number | null;

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void; now: () => number };

export class FrameClock {
  private readonly jobs = new Map<FrameJob, number>();
  private handle: unknown = null;
  private handleAt = Infinity;
  private readonly pauses = new Set<string>();

  constructor(private readonly t: Timers) {}

  /** Run `job` at the next slot and then as it asks; returns a stop function. */
  start(job: FrameJob): () => void {
    this.jobs.set(job, 0);
    this.arm();
    return () => {
      this.jobs.delete(job);
      this.arm();
    };
  }

  /** Backgrounded: no ticks at all. Resume runs every job at the next slot. */
  setPaused(p: boolean): void {
    this.pause('app', p);
  }

  /** Any reason (app backgrounded, map covered by another screen) stops all ticks until every reason clears. */
  pause(reason: string, on: boolean): void {
    const was = this.pauses.size > 0;
    if (on) this.pauses.add(reason);
    else this.pauses.delete(reason);
    if (was && this.pauses.size === 0) for (const j of this.jobs.keys()) this.jobs.set(j, 0);
    this.arm();
  }

  get size(): number {
    return this.jobs.size;
  }

  private arm(): void {
    let next = Infinity;
    for (const due of this.jobs.values()) next = Math.min(next, due);
    if (this.pauses.size > 0 || next === Infinity) return this.disarm();
    const at = Math.max(Math.ceil(next / SLOT_MS), Math.floor(this.t.now() / SLOT_MS) + 1) * SLOT_MS;
    if (this.handle !== null && this.handleAt <= at) return;
    this.disarm();
    this.handleAt = at;
    this.handle = this.t.set(() => this.fire(), Math.max(0, at - this.t.now()));
  }

  private disarm(): void {
    if (this.handle !== null) this.t.clear(this.handle);
    this.handle = null;
    this.handleAt = Infinity;
  }

  private fire(): void {
    this.handle = null;
    this.handleAt = Infinity;
    const now = this.t.now();
    const slot = Math.round(now / SLOT_MS) * SLOT_MS;
    try {
      for (const [job, due] of [...this.jobs]) {
        if (due > now + SLOT_MS / 2 || !this.jobs.has(job)) continue;
        let d: number | null;
        try {
          d = job(now);
        } catch {
          // One bad job must not stop every marker: drop it (its owner restarts it on its next input).
          d = null;
        }
        if (!this.jobs.has(job)) continue;
        if (d === null) this.jobs.delete(job);
        else this.jobs.set(job, slot + Math.max(1, Math.round(d / SLOT_MS)) * SLOT_MS);
      }
    } finally {
      this.arm();
    }
  }
}

export const frameClock = new FrameClock({ set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), now: () => Date.now() });

/** Metres per screen point at a Mapbox zoom (512-pt tiles). */
export function metresPerPoint(zoom: number, lat: number): number {
  return (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
}

/** A moving marker is redrawn when it has moved about this far on screen (capped by the 8 Hz slot). */
export const MARKER_STEP_PT = 3;
export const MARKER_MIN_MS = SLOT_MS;
export const MARKER_MAX_MS = 1000;

/** Delay to a marker's next redraw from its on-screen speed. */
export function markerTickMs(speedMps: number, zoom: number, lat: number): number {
  if (!(speedMps > 0)) return MARKER_MAX_MS;
  const ms = ((MARKER_STEP_PT * metresPerPoint(zoom, lat)) / speedMps) * 1000;
  return Math.min(MARKER_MAX_MS, Math.max(MARKER_MIN_MS, ms));
}
