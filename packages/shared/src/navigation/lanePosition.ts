import { toLocalXY, type LatLng } from '../geo';
import { LANE_POSITION } from './lanes';

/**
 * Best-effort current lane (owner request B): the fix's sideways offset from the mapped road line, smoothed over a few
 * seconds, is spread over the lanes as a normal distribution whose width comes from the reported GPS accuracy plus the
 * error of the map line. Phone GPS is rarely better than one lane width, so the result is only ever an approximation
 * and is hidden when no lane is likely enough.
 */

/** Signed distance (m) of `p` from the line through a→b: positive to the right of the direction of travel. */
export function signedOffsetM(p: LatLng, a: LatLng, b: LatLng): number {
  const v = toLocalXY(a, b);
  const w = toLocalXY(a, p);
  const len = Math.hypot(v.x, v.y);
  if (len === 0) return 0;
  return (v.y * w.x - v.x * w.y) / len;
}

/** Where our lanes sit around the mapped line. A one-way carriageway is drawn down its middle; a two-way road down the middle of both directions. */
export interface RoadLayout {
  /** Lanes in our direction (the lane strip). */
  count: number;
  /** Lanes in the opposite direction on the same mapped line (0 for a one-way carriageway). */
  opposite: number;
  widthM: number;
}

/** Offset (m, right positive) of the left edge of our left-most lane from the mapped line. */
export function leftEdgeM(l: RoadLayout): number {
  return -((l.count + l.opposite) * l.widthM) / 2 + l.opposite * l.widthM;
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, |error| < 1.5e-7). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** Probability of each lane (left → right). The outer lanes also take everything beyond the road edges. */
export function laneProbabilities(offsetM: number, sigmaM: number, l: RoadLayout): number[] {
  const left = leftEdgeM(l);
  const cdf = (x: number) => normalCdf((x - offsetM) / Math.max(sigmaM, 0.01));
  return Array.from({ length: l.count }, (_, i) => {
    const lo = i === 0 ? 0 : cdf(left + i * l.widthM);
    const hi = i === l.count - 1 ? 1 : cdf(left + (i + 1) * l.widthM);
    return Math.max(0, hi - lo);
  });
}

export interface CurrentLane {
  /** Lane index in the strip, 0 = left-most. */
  index: number;
  probability: number;
  /** Always true: lane-level position from phone GPS is an estimate. */
  approximate: true;
}

/** Per-axis GPS sigma (m) from Android's 68 % horizontal accuracy radius, plus the map line's own error. */
export function lateralSigmaM(accuracyM: number, th: typeof LANE_POSITION = LANE_POSITION): number {
  return Math.hypot(accuracyM / 1.51, th.centrelineSigmaM);
}

/** Most likely lane for a (smoothed) offset, or null when the fix is too coarse or no lane is likely enough. */
export function estimateLane(offsetM: number, accuracyM: number, l: RoadLayout, th: typeof LANE_POSITION = LANE_POSITION): CurrentLane | null {
  if (l.count < 1 || !(accuracyM > 0) || accuracyM > th.maxAccuracyM || Math.abs(offsetM) > th.maxOffsetM) return null;
  const p = laneProbabilities(offsetM, lateralSigmaM(accuracyM, th), l);
  let best = 0;
  for (let i = 1; i < p.length; i++) if (p[i]! > p[best]!) best = i;
  if (p[best]! < th.minProbability) return null;
  return { index: best, probability: p[best]!, approximate: true };
}

/** Exponential smoothing of the lateral offset; restarts for a new maneuver (`key`) or after a gap in fixes. */
export class LateralSmoother {
  private value: number | null = null;
  private t = 0;
  private key: string | null = null;

  constructor(private readonly th: typeof LANE_POSITION = LANE_POSITION) {}

  update(key: string, offsetM: number, t: number): number {
    const dt = (t - this.t) / 1000;
    if (this.value === null || key !== this.key || dt < 0 || dt > this.th.resetGapS) this.value = offsetM;
    else this.value += (1 - Math.exp(-dt / this.th.smoothingS)) * (offsetM - this.value);
    this.key = key;
    this.t = t;
    return this.value;
  }

  reset(): void {
    this.value = null;
    this.key = null;
  }
}
