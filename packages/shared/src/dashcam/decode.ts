import { DASHCAM } from './thresholds';

export interface DashcamBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  classId: number;
}

/** Intersection-over-Union between two axis-aligned xyxy bounding boxes. */
export function boxIoU(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x1: number; y1: number; x2: number; y2: number },
): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Decode already-sigmoided YOLOX output [1, N, 7] (cx, cy, w, h, obj, p_pothole, p_rough),
 * filter to road zone (`cy >= roiMinYFrac * inputSize`) and apply greedy class-wise NMS.
 */
export function decodeYoloxOutput(
  output: ArrayLike<number>,
  numBoxes: number,
  opts: { conf?: number; nmsIou?: number; roiMinYFrac?: number; inputSize?: number } = {},
): DashcamBox[] {
  const conf = opts.conf ?? DASHCAM.confPothole;
  const nmsIou = opts.nmsIou ?? DASHCAM.nmsIou;
  const minY = (opts.roiMinYFrac ?? DASHCAM.roiMinYFrac) * (opts.inputSize ?? DASHCAM.input);

  const candidates: DashcamBox[] = [];
  for (let i = 0; i < numBoxes; i++) {
    const base = i * 7;
    if (base + 6 >= output.length) break;
    const cx = output[base]!;
    const cy = output[base + 1]!;
    const w = output[base + 2]!;
    const h = output[base + 3]!;
    const obj = output[base + 4]!;
    const pPothole = output[base + 5]!;
    const pRough = output[base + 6]!;

    const classId = pPothole >= pRough ? 0 : 1;
    const score = obj * (classId === 0 ? pPothole : pRough);
    if (classId !== 0 || !(score >= conf && cy >= minY && w > 0 && h > 0 && Number.isFinite(cx))) continue;

    candidates.push({
      x1: cx - w / 2,
      y1: cy - h / 2,
      x2: cx + w / 2,
      y2: cy + h / 2,
      score,
      classId,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: DashcamBox[] = [];
  for (const box of candidates) {
    if (kept.some((k) => boxIoU(k, box) > nmsIou)) continue;
    kept.push(box);
  }
  return kept;
}
