/** Tunables for the brief "Waze down / back up" notice (D76). */
export const WAZE_NOTICE = {
  /** Minimum time between two notices, so a flapping source can't spam the driver. */
  minIntervalMs: 3 * 60_000,
  /** Never speak over a maneuver closer than this; the notice waits until it is passed. */
  quietManeuverM: 200,
  /** How long the on-screen toast stays before dismissing itself. */
  toastMs: 4_000,
} as const;

export type WazeNoticeKind = 'down' | 'up';

export interface WazeNoticeState {
  /** Inside a ride or navigation. */
  active: boolean;
  /** Waze state the driver was last told about (`false` = healthy, assumed at ride start). */
  announced: boolean;
  lastAt: number | null;
}

export const initialWazeNotice: WazeNoticeState = { active: false, announced: false, lastAt: null };

export interface WazeNoticeInput {
  active: boolean;
  wazeDown: boolean;
  now: number;
  /** Distance to the next maneuver (null when not navigating). */
  maneuverM: number | null;
}

/**
 * Pure: at ride start a down Waze is told once; afterwards only changes from what the driver was last told are,
 * at most once per `minIntervalMs`, and never while a maneuver is closer than `quietManeuverM` (deferred, not dropped).
 * A flap that ends where it began before a notice goes out says nothing.
 */
export function wazeNoticeStep(st: WazeNoticeState, inp: WazeNoticeInput, cfg = WAZE_NOTICE): { state: WazeNoticeState; notice: WazeNoticeKind | null } {
  if (!inp.active) return { state: { ...st, active: false, announced: false }, notice: null };
  const base: WazeNoticeState = st.active ? st : { ...st, active: true, announced: false };
  if (inp.wazeDown === base.announced) return { state: base, notice: null };
  if (base.lastAt !== null && inp.now - base.lastAt < cfg.minIntervalMs) return { state: base, notice: null };
  if (inp.maneuverM !== null && inp.maneuverM < cfg.quietManeuverM) return { state: base, notice: null };
  return { state: { active: true, announced: inp.wazeDown, lastAt: inp.now }, notice: inp.wazeDown ? 'down' : 'up' };
}
