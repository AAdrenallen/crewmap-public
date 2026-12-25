import { describe, expect, it } from 'vitest';
import { haversineM } from '../geo';
import { compactPoints } from './tripStorage';
import type { TripPoint } from './types';

/** An hour of 2 s driving fixes as Android delivers them: full doubles, speed and heading widened from float32. */
const hour: TripPoint[] = Array.from({ length: 1800 }, (_, i) => ({
  t: 1_780_000_000_000 + i * 2000,
  lat: 45.5017 + i * 1.234567890123e-4,
  lng: -73.5673 + Math.sin(i / 50) * 0.01,
  speed: Math.fround(13.89 + Math.sin(i / 9)),
  heading: Math.fround((i * 1.7) % 360),
  limitKph: i % 3 ? 50 : null,
}));

describe('compactPoints', () => {
  it('stores an hour of driving in at least a quarter less space', () => {
    const before = JSON.stringify(hour).length;
    const after = JSON.stringify(compactPoints(hour)).length;
    expect(after).toBeLessThan(before * 0.75);
  });

  it('moves no point by more than 0.1 m and keeps the rest within its rounding', () => {
    const out = compactPoints(hour);
    out.forEach((p, i) => {
      const o = hour[i]!;
      expect(haversineM(p, o)).toBeLessThan(0.1);
      expect(Math.abs(p.speed - o.speed)).toBeLessThanOrEqual(0.0051);
      expect(p.limitKph).toBe(o.limitKph);
      expect(p.t).toBe(o.t);
    });
  });

  it('is stable (a restored backup does not drift) and keeps an unknown heading unknown', () => {
    const once = compactPoints(hour);
    expect(compactPoints(once)).toEqual(once);
    expect(compactPoints([{ ...hour[0]!, heading: null }])[0]!.heading).toBeNull();
  });
});
