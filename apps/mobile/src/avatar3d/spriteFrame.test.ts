import { describe, expect, it } from 'vitest';
import { SPRITE_HEADINGS } from '@crewmap/shared/avatar';
import {
  AVATAR_VIEW,
  CAM_POS,
  cellFor,
  cellPos,
  feetFrac,
  fitTop,
  MAX_DECODE_DIM,
  MAX_TOP,
  POSE_VIEW,
  RIDE_COLS,
  RIDE_VIEW,
  SHEET_COLS,
} from './spriteFrame';

describe('spriteFrame', () => {
  it('keeps every baked PNG within MAX_DECODE_DIM (2048 px) on both axes', () => {
    for (const density of [1, 1.5, 2, 2.625, 3, 3.5, 4, Number.NaN]) {
      const sheets: { kind: string; cols: number; rows: number; cell: number }[] = [
        { kind: 'avatar-walk (a-)', cols: SHEET_COLS, rows: 3 * 2, cell: cellFor('avatar', density) },
        { kind: 'avatar-idle (i-)', cols: SHEET_COLS, rows: 2, cell: cellFor('avatar', density) },
        { kind: 'pose-action (g-)', cols: SHEET_COLS, rows: 2, cell: cellFor('pose', density) },
        { kind: 'ride (r-)', cols: RIDE_COLS, rows: 16 / RIDE_COLS, cell: cellFor('ride', density) },
        { kind: 'parked (k-)', cols: SHEET_COLS, rows: 2, cell: cellFor('parked', density) },
      ];
      for (const s of sheets) {
        expect(s.cols * s.cell, `${s.kind} width @${density}`).toBeLessThanOrEqual(MAX_DECODE_DIM);
        expect(s.rows * s.cell, `${s.kind} height @${density}`).toBeLessThanOrEqual(MAX_DECODE_DIM);
      }
    }
  });

  it('bakes at least one pixel per screen pixel up to 3.5x (the own marker and its ride)', () => {
    for (const density of [2, 2.625, 3, 3.5]) {
      expect(cellFor('avatar', density)).toBeGreaterThanOrEqual(72 * density - 4);
      expect(cellFor('ride', density)).toBeGreaterThanOrEqual((72 * RIDE_VIEW.half * density) / AVATAR_VIEW.half - 4);
    }
  });

  it('maps all 16 headings uniquely per band in 8-column, 2-row strips', () => {
    for (let band = 0; band < 8; band++) {
      const seen = new Set<string>();
      for (let h = 0; h < SPRITE_HEADINGS; h++) {
        const pos = cellPos(h, band);
        expect(pos.col).toBe(h % 8);
        expect(pos.row).toBe(band * 2 + Math.floor(h / 8));
        expect(pos.col).toBeGreaterThanOrEqual(0);
        expect(pos.col).toBeLessThan(SHEET_COLS);
        expect(pos.row).toBeGreaterThanOrEqual(band * 2);
        expect(pos.row).toBeLessThan(band * 2 + 2);
        seen.add(`${pos.col},${pos.row}`);
      }
      expect(seen.size).toBe(SPRITE_HEADINGS);
    }
  });

  it('only a look taller than the cell is scaled down', () => {
    expect(fitTop(1.0)).toBe(1);
    expect(fitTop(MAX_TOP)).toBe(1);
    expect(fitTop(1.272) * 1.272).toBeCloseTo(MAX_TOP, 10);
  });

  it('maps the 4x4 ride sheet', () => {
    expect(cellPos(0, 0, RIDE_COLS)).toEqual({ col: 0, row: 0 });
    expect(cellPos(7, 0, RIDE_COLS)).toEqual({ col: 3, row: 1 });
    expect(cellPos(15, 0, RIDE_COLS)).toEqual({ col: 3, row: 3 });
  });

  it('computes feetFrac consistently with CAM_POS for avatar and pose views', () => {
    for (const view of [AVATAR_VIEW, POSE_VIEW]) {
      const p = Math.atan2(CAM_POS[1] - view.target, CAM_POS[2]);
      const expected = 0.5 + (view.target * Math.cos(p)) / (2 * view.half);
      expect(feetFrac(view)).toBeCloseTo(expected, 10);
      expect(feetFrac(view)).toBeGreaterThan(0.75);
      expect(feetFrac(view)).toBeLessThan(0.9);
    }
  });
});
