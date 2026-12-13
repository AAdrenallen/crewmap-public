/** Fix regressions as properties, chunk f (table: docs/fix-properties/f.md). Fixed seed, fails on the pre-fix source. */
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { destination, haversineM } from '../src/geo';
import { FRIEND_MOTION, MotionSmoother } from '../src/motion';

const run = { seed: 20261212, numRuns: 200 } as const;

describe('fixes (chunk f): shared', () => {
  // e3209da: friend markers stopped extrapolating at 6 s, so a car froze between 4-5 s updates that arrive 3-5 s late.
  it('a friend driving straight keeps moving 6-10 s after the last presence', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -60, max: 60, noNaN: true }),
        fc.double({ min: -170, max: 170, noNaN: true }),
        fc.double({ min: 0, max: 359, noNaN: true }),
        fc.double({ min: 5, max: 30, noNaN: true }),
        fc.integer({ min: 3000, max: 5000 }),
        (lat, lng, hdg, v, gap) => {
          const m = new MotionSmoother(FRIEND_MOTION);
          const t0 = 1_800_000_000_000;
          const b = destination({ lat, lng }, hdg, (v * gap) / 1000);
          m.push({ t: t0, lat, lng, speed: v, heading: hdg });
          m.push({ t: t0 + gap, lat: b.lat, lng: b.lng, speed: v, heading: hdg }, t0 + gap);
          const at6 = m.sample(t0 + gap + 6500);
          const at9 = m.sample(t0 + gap + 9500);
          return at6 !== null && at9 !== null && haversineM(at6, at9) > v;
        },
      ),
      run,
    );
  });
});
