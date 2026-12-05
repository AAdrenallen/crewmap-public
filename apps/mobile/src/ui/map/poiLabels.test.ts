import { describe, expect, it } from 'vitest';
import { maxRankAt, POI_LABEL_FILTER, POI_RANK_BY_ZOOM } from './poiLabels';

describe('POI label progression', () => {
  it('shows nothing when zoomed far out, then only grows as you zoom in', () => {
    expect(maxRankAt(10)).toBe(-1);
    let prev = -1;
    for (let z = 10; z <= 20; z += 0.25) {
      expect(maxRankAt(z)).toBeGreaterThanOrEqual(prev);
      prev = maxRankAt(z);
    }
    expect(maxRankAt(18)).toBe(5);
  });
  it('important places (rank 0) stay from the first label zoom on', () => {
    for (let z = POI_RANK_BY_ZOOM[0]![0]; z <= 20; z += 0.5) expect(maxRankAt(z)).toBeGreaterThanOrEqual(0);
  });
  it('the filter uses zoom only in a top-level step', () => {
    const step = POI_LABEL_FILTER[3] as unknown as unknown[];
    expect(step[0]).toBe('step');
    expect(step[1]).toEqual(['zoom']);
    expect(JSON.stringify(POI_LABEL_FILTER.slice(0, 3))).not.toContain('zoom');
  });
});
