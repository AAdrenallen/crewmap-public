import { DASHCAM } from './thresholds';

export interface LetterboxResult {
  tensor: Float32Array;
  scale: number;
  resizedW: number;
  resizedH: number;
}

/**
 * Convert an RGBA uint8 camera frame into the exact YOLOX BGR float32 NCHW [1, 3, input, input] tensor:
 * bilinear resize fitting the long edge, top-left placement, pad value 114, 0..255 unnormalized.
 * Precomputes X lookup tables and reuses `out` when provided to avoid per-frame allocations.
 */
export function letterboxRgbaToBgrNchw(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  inputSize: number = DASHCAM.input,
  padValue: number = DASHCAM.padValue,
  out?: Float32Array,
): LetterboxResult {
  if (width <= 0 || height <= 0 || inputSize <= 0) {
    throw new Error(`Invalid dashcam frame dimensions: ${width}x${height} -> ${inputSize}`);
  }
  const scale = Math.min(inputSize / height, inputSize / width);
  const resizedW = Math.max(1, Math.round(width * scale));
  const resizedH = Math.max(1, Math.round(height * scale));
  const planeSize = inputSize * inputSize;
  const needLen = 3 * planeSize;
  const tensor = out && out.length === needLen ? out : new Float32Array(needLen);
  if (resizedW < inputSize || resizedH < inputSize) {
    tensor.fill(padValue);
  }

  const sxScale = width / resizedW;
  const syScale = height / resizedH;
  const maxX = width - 1;
  const maxY = height - 1;
  const stride = width * 4;
  const gOff = planeSize;
  const rOff = planeSize * 2;

  // Hoist X-axis pixel indices and interpolation weights out of the Y×X inner loop.
  const xOff0 = new Int32Array(resizedW);
  const xOff1 = new Int32Array(resizedW);
  const xWx = new Float32Array(resizedW);
  const xOmWx = new Float32Array(resizedW);
  for (let x = 0; x < resizedW; x++) {
    const fx = Math.min(maxX, Math.max(0, (x + 0.5) * sxScale - 0.5));
    const x0 = fx | 0;
    const x1 = x0 < maxX ? x0 + 1 : maxX;
    const wx = fx - x0;
    xOff0[x] = x0 * 4;
    xOff1[x] = x1 * 4;
    xWx[x] = wx;
    xOmWx[x] = 1 - wx;
  }

  for (let y = 0; y < resizedH; y++) {
    const fy = Math.min(maxY, Math.max(0, (y + 0.5) * syScale - 0.5));
    const y0 = fy | 0;
    const y1 = y0 < maxY ? y0 + 1 : maxY;
    const wy = fy - y0;
    const omWy = 1 - wy;
    const row0 = y0 * stride;
    const row1 = y1 * stride;
    const rowOut = y * inputSize;

    for (let x = 0; x < resizedW; x++) {
      const xo0 = xOff0[x]!;
      const xo1 = xOff1[x]!;
      const omWx = xOmWx[x]!;
      const wx = xWx[x]!;

      const w00 = omWx * omWy;
      const w10 = wx * omWy;
      const w01 = omWx * wy;
      const w11 = wx * wy;

      const i00 = row0 + xo0;
      const i10 = row0 + xo1;
      const i01 = row1 + xo0;
      const i11 = row1 + xo1;

      const idx = rowOut + x;
      tensor[idx] = rgba[i00 + 2]! * w00 + rgba[i10 + 2]! * w10 + rgba[i01 + 2]! * w01 + rgba[i11 + 2]! * w11;
      tensor[gOff + idx] = rgba[i00 + 1]! * w00 + rgba[i10 + 1]! * w10 + rgba[i01 + 1]! * w01 + rgba[i11 + 1]! * w11;
      tensor[rOff + idx] = rgba[i00]! * w00 + rgba[i10]! * w10 + rgba[i01]! * w01 + rgba[i11]! * w11;
    }
  }

  return { tensor, scale, resizedW, resizedH };
}

/** Map letterbox input-pixel coordinates back into original camera-frame pixels. */
export function unscaleBox<T extends { x1: number; y1: number; x2: number; y2: number }>(box: T, scale: number): T {
  const inv = scale > 0 ? 1 / scale : 1;
  return {
    ...box,
    x1: box.x1 * inv,
    y1: box.y1 * inv,
    x2: box.x2 * inv,
    y2: box.y2 * inv,
  };
}
