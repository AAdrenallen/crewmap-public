import { SPRITE_HEADINGS } from '@crewmap/shared/avatar';

/** Pure sprite-sheet layout & camera framing constants (no expo/native imports so Vitest loads directly). */

export const SHEET_COLS = 8;
/** RN Fresco DownsampleMode.AUTO halves any bitmap whose max side exceeds 2048 px. */
export const MAX_DECODE_DIM = 2048;

/** The ride sheet is 4×4: at 8 columns the 2048 px limit would cap a cell at 256 px, less than a ride covers on screen. */
export const RIDE_COLS = 4;

/** Largest dp a sprite of each kind is drawn at on the map (own marker 72 dp; rides scale by RIDE_HALF / AVATAR_HALF). */
const DRAWN_DP = { avatar: 72, pose: 86, ride: 107, parked: 72 } as const;
const CELL_RANGE = { avatar: [160, 256], pose: [192, 256], ride: [240, 384], parked: [160, 256] } as const;

export type CellKind = keyof typeof DRAWN_DP;

/**
 * Pixels per cell: what the sprite really covers on this screen, so a baked pixel is never stretched over several
 * screen pixels (that blow-up was most of the "pixelly" look) and a low-density phone does not hold pixels it cannot
 * show. Multiples of 16, within the decode limit.
 */
export function cellFor(kind: CellKind, density: number): number {
  const [lo, hi] = CELL_RANGE[kind];
  const px = Number.isFinite(density) && density > 0 ? DRAWN_DP[kind] * density : hi;
  return Math.min(hi, Math.max(lo, Math.ceil(px / 16 - 0.25) * 16));
}

export interface SpriteView {
  half: number;
  target: number;
  shadow: number;
}

/** Framed so wide and tall hats, halos and antennae stay inside the cell at every heading (`edges` check in webpreview). */
export const AVATAR_VIEW: SpriteView = { half: 0.64, target: 0.56, shadow: 0.42 };
export const AVATAR_HALF = AVATAR_VIEW.half;

/** Slightly wider framing so raised hands & mid-air star-jump limbs never clip on group freeze-frames. */
export const POSE_HALF = 0.74;
export const POSE_VIEW: SpriteView = { half: POSE_HALF, target: 0.58, shadow: 0.42 };

/** Tallest look (kit units, feet to tip) the standing, walking and pose cells hold at every heading. */
export const MAX_TOP = 1.185;
/** Scale for a look: 1, or a few percent less for a party hat on top of big hair, so its tip is not cut off (D157). */
export const fitTop = (top: number): number => (top > MAX_TOP ? MAX_TOP / top : 1);

/** Half-height of the ride sheet view; Sprites scales ride cells by RIDE_HALF / AVATAR_HALF to keep world scale. */
export const RIDE_HALF = 0.95;
export const RIDE_VIEW: SpriteView = { half: RIDE_HALF, target: 0.3, shadow: 0.5 };

export const CAM_POS = [0, 2.6, 3.7] as const;

/** Fraction from the top of a cell where world y=0 (feet on ground) projects under the orthographic bake camera. */
export function feetFrac(view: Pick<SpriteView, 'half' | 'target'>): number {
  const p = Math.atan2(CAM_POS[1] - view.target, CAM_POS[2]);
  return 0.5 + (view.target * Math.cos(p)) / (2 * view.half);
}

/** Position (col, row) of `heading` (0..15) in `band` inside a sheet of `cols` columns (16 / cols rows per band). */
export function cellPos(heading: number, band: number, cols: number = SHEET_COLS): { col: number; row: number } {
  const h = ((Math.trunc(heading) % SPRITE_HEADINGS) + SPRITE_HEADINGS) % SPRITE_HEADINGS;
  return { col: h % cols, row: band * (SPRITE_HEADINGS / cols) + Math.floor(h / cols) };
}
