import { SPRITE_HEADINGS } from '@crewmap/shared/avatar';

/** Pure sprite-sheet layout & camera framing constants (no expo/native imports so Vitest loads directly). */

export const SHEET_COLS = 8;
/** RN Fresco DownsampleMode.AUTO halves any bitmap whose max side exceeds 2048 px. */
export const MAX_DECODE_DIM = 2048;

export const AVATAR_CELL = 224;
export const POSE_CELL = 224;
export const RIDE_CELL = 256;

export interface SpriteView {
  half: number;
  target: number;
  shadow: number;
}

export const AVATAR_VIEW: SpriteView = { half: 0.64, target: 0.48, shadow: 0.42 };
export const AVATAR_HALF = AVATAR_VIEW.half;

/** Slightly wider framing so raised hands & mid-air star-jump limbs never clip on group freeze-frames. */
export const POSE_HALF = 0.74;
export const POSE_VIEW: SpriteView = { half: POSE_HALF, target: 0.52, shadow: 0.42 };

/** Half-height of the ride sheet view; Sprites scales ride cells by RIDE_HALF / AVATAR_HALF to keep world scale. */
export const RIDE_HALF = 0.95;
export const RIDE_VIEW: SpriteView = { half: RIDE_HALF, target: 0.3, shadow: 0.5 };

export const CAM_POS = [0, 2.6, 3.7] as const;

/** Fraction from the top of a cell where world y=0 (feet on ground) projects under the orthographic bake camera. */
export function feetFrac(view: Pick<SpriteView, 'half' | 'target'>): number {
  const p = Math.atan2(CAM_POS[1] - view.target, CAM_POS[2]);
  return 0.5 + (view.target * Math.cos(p)) / (2 * view.half);
}

/** Position (col, row) of `heading` (0..15) in `band` inside an 8-column, 2-row-per-band sheet. */
export function cellPos(heading: number, band: number): { col: number; row: number } {
  const h = ((Math.trunc(heading) % SPRITE_HEADINGS) + SPRITE_HEADINGS) % SPRITE_HEADINGS;
  return { col: h % SHEET_COLS, row: band * 2 + Math.floor(h / SHEET_COLS) };
}
