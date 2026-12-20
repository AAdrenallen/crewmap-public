import { describe, expect, it } from 'vitest';
import { SEEN_CUE, seenCue, seenLevel } from './seenCue';

describe('seenCue (D138)', () => {
  it('thresholds are ordered and sane', () => {
    expect(SEEN_CUE.liveMs).toBe(120_000);
    expect(SEEN_CUE.recentMs).toBe(900_000);
    expect(SEEN_CUE.liveMs).toBeLessThan(SEEN_CUE.recentMs);
  });
  it('levels by age, boundaries exclusive', () => {
    expect(seenLevel(0)).toBe('live');
    expect(seenLevel(-5_000)).toBe('live');
    expect(seenLevel(119_999)).toBe('live');
    expect(seenLevel(120_000)).toBe('recent');
    expect(seenLevel(899_999)).toBe('recent');
    expect(seenLevel(900_000)).toBe('stale');
    expect(seenLevel(NaN)).toBe('stale');
  });
  it('paused hides age and glyph', () => {
    expect(seenCue({ paused: true, freshAt: 1000, act: 'automotive', now: 1000 })).toEqual({ level: 'paused', glyph: null, showAge: false });
  });
  it('never seen', () => {
    expect(seenCue({ paused: false, freshAt: null, now: 0 }).level).toBe('never');
  });
  it('glyph only when moving and not stale', () => {
    expect(seenCue({ paused: false, freshAt: 0, act: 'automotive', now: 1000 }).glyph).toBe('car');
    expect(seenCue({ paused: false, freshAt: 0, act: 'walking', now: 1000 }).glyph).toBe('walk');
    expect(seenCue({ paused: false, freshAt: 0, act: 'still', now: 1000 }).glyph).toBeNull();
    expect(seenCue({ paused: false, freshAt: 0, act: 'unknown', now: 1000 }).glyph).toBeNull();
    expect(seenCue({ paused: false, freshAt: 0, act: 'automotive', now: 3_600_000 })).toEqual({ level: 'stale', glyph: null, showAge: true });
  });
});
