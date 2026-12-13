import { describe, expect, it } from 'vitest';
import {
  DASHCAM,
  PotholeDebouncer,
  decodeYoloxOutput,
  letterboxRgbaToBgrNchw,
  mayRunDashcam,
  nextDashcamDelayMs,
  unscaleBox,
  type DashcamGateInput,
} from './index';

const BASE_CTX: DashcamGateInput = {
  optIn: true,
  foreground: true,
  driving: true,
  charging: true,
  chargingOnly: true,
  batteryPct: 80,
  powerSave: false,
  thermal: 'nominal',
  speedKmh: 50,
};

describe('mayRunDashcam & adaptive FPS (battery safety)', () => {
  it('enforces opt-in, foreground, driving, thermal, charging-only, and battery gates', () => {
    expect(mayRunDashcam(BASE_CTX)).toEqual({ ok: true, fps: DASHCAM.fpsMax });
    expect(mayRunDashcam({ ...BASE_CTX, optIn: false })).toEqual({ ok: false, reason: 'off' });
    expect(mayRunDashcam({ ...BASE_CTX, foreground: false })).toEqual({ ok: false, reason: 'background' });
    expect(mayRunDashcam({ ...BASE_CTX, driving: false })).toEqual({ ok: false, reason: 'parked' });
    expect(mayRunDashcam({ ...BASE_CTX, speedKmh: 5 })).toEqual({ ok: false, reason: 'parked' });
    expect(mayRunDashcam({ ...BASE_CTX, powerSave: true })).toEqual({ ok: false, reason: 'powerSave' });
    expect(mayRunDashcam({ ...BASE_CTX, thermal: 'serious' })).toEqual({ ok: false, reason: 'thermal' });
    expect(mayRunDashcam({ ...BASE_CTX, thermal: 'critical' })).toEqual({ ok: false, reason: 'thermal' });
    expect(mayRunDashcam({ ...BASE_CTX, charging: false, chargingOnly: true })).toEqual({ ok: false, reason: 'unplugged' });
    expect(mayRunDashcam({ ...BASE_CTX, charging: false, chargingOnly: false, batteryPct: 15 })).toEqual({
      ok: false,
      reason: 'lowBattery',
    });
  });

  it('throttles FPS when unplugged under 35% battery and computes frame delays', () => {
    expect(mayRunDashcam({ ...BASE_CTX, charging: false, chargingOnly: false, batteryPct: 28 })).toEqual({
      ok: true,
      fps: DASHCAM.fpsLowBattery,
    });
    expect(nextDashcamDelayMs(1000, 1200, 2)).toBe(300);
    expect(nextDashcamDelayMs(1000, 1700, 2)).toBe(0);
  });
});

describe('letterboxRgbaToBgrNchw & unscaleBox', () => {
  it('converts RGBA to top-left BGR NCHW tensor with pad 114 and preserves unscaling', () => {
    // 4x2 landscape RGBA pixels: solid (R=200, G=100, B=50, A=255)
    const w = 4;
    const h = 2;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 200;
      rgba[i * 4 + 1] = 100;
      rgba[i * 4 + 2] = 50;
      rgba[i * 4 + 3] = 255;
    }
    const { tensor, scale, resizedW, resizedH } = letterboxRgbaToBgrNchw(rgba, w, h, 8, 114);
    expect(scale).toBe(2);
    expect(resizedW).toBe(8);
    expect(resizedH).toBe(4);
    const plane = 8 * 8;
    // Pixel (0, 0) in BGR planes: B=50, G=100, R=200
    expect(tensor[0]).toBeCloseTo(50, 3);
    expect(tensor[plane]).toBeCloseTo(100, 3);
    expect(tensor[2 * plane]).toBeCloseTo(200, 3);
    // Padded bottom row y=6 is padValue=114 across all planes
    expect(tensor[6 * 8]).toBe(114);
    expect(tensor[plane + 6 * 8]).toBe(114);
    expect(tensor[2 * plane + 6 * 8]).toBe(114);

    const unscaled = unscaleBox({ x1: 20, y1: 40, x2: 60, y2: 80 }, scale);
    expect(unscaled).toEqual({ x1: 10, y1: 20, x2: 30, y2: 40 });
  });
});

describe('decodeYoloxOutput & PotholeDebouncer', () => {
  it('filters sky ROI, ignores rough class, and applies NMS', () => {
    const out = [
      // 0: Sky false positive (cy = 60 < 0.35 * 416 = 145.6) -> filtered out
      200, 60, 40, 30, 0.9, 0.95, 0.05,
      // 1: Rough class higher than pothole -> ignored in pothole pass
      200, 260, 40, 30, 0.9, 0.2, 0.9,
      // 2: Valid road pothole (score = 0.85 * 0.90 = 0.765)
      200, 260, 40, 30, 0.85, 0.9, 0.1,
      // 3: Overlapping lower-score duplicate on same pothole -> suppressed by NMS
      202, 262, 40, 30, 0.8, 0.8, 0.1,
      // 4: Distinct second pothole (score = 0.75 * 0.8 = 0.60)
      340, 310, 30, 20, 0.75, 0.8, 0.1,
    ];
    const boxes = decodeYoloxOutput(out, 5);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.score).toBeCloseTo(0.765, 3);
    expect(boxes[1]!.x1).toBeCloseTo(325, 3);
  });

  it('requires multi-frame IoU confirmation and deduplicates within cooldown radius', () => {
    const d = new PotholeDebouncer();
    const b1 = { x1: 100, y1: 220, x2: 160, y2: 260, score: 0.7, classId: 0 };
    const b2 = { x1: 104, y1: 222, x2: 162, y2: 262, score: 0.72, classId: 0 };
    const posA = { lat: 45.5, lng: -73.57 };
    const posNear = { lat: 45.50005, lng: -73.57 }; // ~5 m away

    // Single-frame glitch resets cleanly and never fires.
    expect(d.push([b1], posA, 1000)).toBeNull();
    expect(d.push([], posA, 1500)).toBeNull();

    // Two consecutive matching frames confirm and emit once.
    expect(d.push([b1], posA, 2000)).toBeNull();
    expect(d.push([b2], posA, 2500)?.score).toBeCloseTo(0.72, 3);

    // Repeating at the same spot within 120s / 30m is suppressed.
    expect(d.push([b1], posNear, 4000)).toBeNull();
    expect(d.push([b2], posNear, 4500)).toBeNull();
  });
});
