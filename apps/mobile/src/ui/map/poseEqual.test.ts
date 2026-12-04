import { describe, expect, it } from 'vitest';
import { samePoseState } from './poseEqual';

const p = { lat: 45.5017, lng: -73.5673, heading: 90 };

describe('samePoseState', () => {
  it('skips ticks that draw the same pose and bearing', () => {
    expect(samePoseState({ pose: p, bearing: 10 }, { pose: { ...p }, bearing: 10 })).toBe(true);
    expect(samePoseState({ pose: null, bearing: null }, { pose: null, bearing: null })).toBe(true);
    expect(samePoseState({ pose: p, bearing: 10 }, { pose: { ...p, lat: p.lat + 1e-9 }, bearing: 10 })).toBe(true);
  });

  it('publishes any visible change', () => {
    expect(samePoseState({ pose: p, bearing: 10 }, { pose: p, bearing: 11 })).toBe(false);
    expect(samePoseState({ pose: p, bearing: 10 }, { pose: { ...p, lng: p.lng + 1e-5 }, bearing: 10 })).toBe(false);
    expect(samePoseState({ pose: p, bearing: 10 }, { pose: { ...p, heading: null }, bearing: 10 })).toBe(false);
    expect(samePoseState({ pose: null, bearing: 10 }, { pose: p, bearing: 10 })).toBe(false);
  });
});
