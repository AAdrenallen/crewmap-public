/** Regression properties for chunk `a` (table in docs/fix-properties/a.md). Each failed before its fix. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { coarsen } from '../src/geo';
import { withLang } from '../src/i18n';
import { formatAge } from '../src/units';

const SEED = 20261212;

describe('a2ff06d coarsen shares one longitude grid per latitude band', () => {
  it('coarsening is idempotent (a coarsened point stays in its own cell)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -70, max: 70, noNaN: true }),
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.integer({ min: 100, max: 5000 }),
        (lat, lng, cellM) => {
          const a = coarsen({ lat, lng }, cellM);
          const b = coarsen(a, cellM);
          expect(b.lat).toBeCloseTo(a.lat, 9);
          expect(b.lng).toBeCloseTo(a.lng, 9);
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });
});

describe('cc31fbf formatAge is localised', () => {
  it('a Russian age never contains Latin letters', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400 * 86_400_000 }), (ageMs) => {
        const s = withLang('ru', () => formatAge(0, ageMs));
        expect(s).not.toMatch(/[a-z]/i);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });
});
