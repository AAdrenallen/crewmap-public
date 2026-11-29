import { describe, expect, it } from 'vitest';
import { SPRITE_HEADINGS } from '@crewmap/shared/avatar';
import {
  AVATAR_CELL,
  AVATAR_VIEW,
  CAM_POS,
  cellPos,
  feetFrac,
  MAX_DECODE_DIM,
  POSE_CELL,
  POSE_VIEW,
  RIDE_CELL,
  SHEET_COLS,
} from './spriteFrame';

describe('spriteFrame', () => {
  it('keeps every baked PNG within MAX_DECODE_DIM (2048 px) on both axes', () => {
    const sheets: { kind: string; cols: number; rows: number; cell: number }[] = [
      { kind: 'avatar-walk (a-)', cols: SHEET_COLS, rows: 3 * 2, cell: AVATAR_CELL },
      { kind: 'avatar-idle (i-)', cols: SHEET_COLS, rows: 2, cell: AVATAR_CELL },
      { kind: 'portrait (p-)', cols: 1, rows: 1, cell: AVATAR_CELL },
      { kind: 'pose-action (g-)', cols: SHEET_COLS, rows: 2, cell: POSE_CELL },
      { kind: 'ride (r-)', cols: SHEET_COLS, rows: 2, cell: RIDE_CELL },
      { kind: 'parked (k-)', cols: SHEET_COLS, rows: 2, cell: RIDE_CELL },
    ];
    for (const s of sheets) {
      const w = s.cols * s.cell;
      const h = s.rows * s.cell;
      expect(w, `${s.kind} width`).toBeLessThanOrEqual(MAX_DECODE_DIM);
      expect(h, `${s.kind} height`).toBeLessThanOrEqual(MAX_DECODE_DIM);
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
