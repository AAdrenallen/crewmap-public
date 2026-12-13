import { haversineM } from '../geo';
import { boxIoU, type DashcamBox } from './decode';
import { DASHCAM } from './thresholds';

export type ThermalState = 'nominal' | 'fair' | 'serious' | 'critical' | null;

export type DashcamPauseReason =
  | 'off'
  | 'background'
  | 'parked'
  | 'unplugged'
  | 'lowBattery'
  | 'powerSave'
  | 'thermal';

export interface DashcamGateInput {
  optIn: boolean;
  foreground: boolean;
  driving: boolean;
  charging: boolean;
  chargingOnly: boolean;
  batteryPct: number;
  powerSave: boolean;
  thermal: ThermalState;
  speedKmh: number;
}

/** Battery-, thermal-, and driving-state gate deciding whether dashcam inference may run and at what FPS. */
export function mayRunDashcam(
  ctx: DashcamGateInput,
): { ok: true; fps: number } | { ok: false; reason: DashcamPauseReason } {
  if (!ctx.optIn) return { ok: false, reason: 'off' };
  if (!ctx.foreground) return { ok: false, reason: 'background' };
  if (!ctx.driving || ctx.speedKmh < DASHCAM.minSpeedKmh) return { ok: false, reason: 'parked' };
  if (ctx.powerSave) return { ok: false, reason: 'powerSave' };
  if (ctx.thermal === 'serious' || ctx.thermal === 'critical') return { ok: false, reason: 'thermal' };
  if (ctx.chargingOnly && !ctx.charging) return { ok: false, reason: 'unplugged' };
  if (ctx.batteryPct < DASHCAM.minBatteryPct) return { ok: false, reason: 'lowBattery' };
  const fps = !ctx.charging && ctx.batteryPct < 35 ? DASHCAM.fpsLowBattery : DASHCAM.fpsMax;
  return { ok: true, fps };
}

/** Minimum delay (ms) before processing the next camera frame under `fps`. */
export function nextDashcamDelayMs(lastFrameAt: number, now: number, fps: number): number {
  const periodMs = Math.round(1000 / Math.max(0.5, fps));
  return Math.max(0, lastFrameAt + periodMs - now);
}

/** Multi-frame IoU confirmation + geospatial cooldown debouncer so one-frame glitches never report potholes. */
export class PotholeDebouncer {
  private streakBoxes: DashcamBox[] = [];
  private streakCount = 0;
  private readonly reportedSpots: { lat: number; lng: number; at: number }[] = [];

  constructor(
    private readonly cfg: {
      confirmFrames?: number;
      confirmIou?: number;
      cooldownMs?: number;
      spotRadiusM?: number;
    } = {},
  ) {}

  resetStreak(): void {
    this.streakBoxes = [];
    this.streakCount = 0;
  }

  /** Feed detections for one frame at `pos` / `now`; returns a confirmed box when eligible to report once. */
  push(boxes: readonly DashcamBox[], pos: { lat: number; lng: number }, now: number): DashcamBox | null {
    if (boxes.length === 0) {
      this.resetStreak();
      return null;
    }

    const confirmFrames = this.cfg.confirmFrames ?? DASHCAM.confirmFrames;
    const confirmIou = this.cfg.confirmIou ?? DASHCAM.confirmIou;
    const cooldownMs = this.cfg.cooldownMs ?? DASHCAM.cooldownMs;
    const spotRadiusM = this.cfg.spotRadiusM ?? DASHCAM.spotRadiusM;

    const top = boxes[0]!;
    const matched = this.streakBoxes.some((prev) => boxIoU(prev, top) >= confirmIou);
    if (matched) {
      this.streakCount++;
      this.streakBoxes = [...boxes];
    } else {
      this.streakCount = 1;
      this.streakBoxes = [...boxes];
    }

    if (this.streakCount < confirmFrames) return null;

    // Prune expired spots in place before deduplicating.
    for (let i = this.reportedSpots.length - 1; i >= 0; i--) {
      if (now - this.reportedSpots[i]!.at > cooldownMs) this.reportedSpots.splice(i, 1);
    }

    const duplicate = this.reportedSpots.some((s) => haversineM(s, pos) <= spotRadiusM);
    if (duplicate) {
      this.resetStreak();
      return null;
    }

    this.reportedSpots.push({ lat: pos.lat, lng: pos.lng, at: now });
    this.resetStreak();
    return top;
  }
}
