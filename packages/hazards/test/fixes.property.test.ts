/**
 * Regression property for a past hazards fix (table in docs/LEARNINGS.md, "Fix regressions as properties").
 * Failed against the pre-fix code and passes now. Fixed seed.
 */
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { easternToUtc } from '../src/time';
import { fetchMontrealParkGuard } from '../src/sources/montreal';

// Public landmark: Place des Arts area, Montréal.
const LAT = 45.5084;
const LNG = -73.5672;
const NOW = easternToUtc(2026, 12, 7, 10, 0);

describe('Montréal park guard survives a partial outage (d5e5cf3)', () => {
  it('a sign in a successful slice is found whichever other slices fail, and every request is counted', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom<'ok' | '500' | 'throw' | 'junk'>('ok', '500', 'throw', 'junk'), { minLength: 3, maxLength: 3 }), async (plan) => {
        let i = 0;
        let requests = 0;
        const http = async () => {
          const what = plan[i++ % 3]!;
          if (what === 'throw') throw new Error('offline');
          if (what === '500') return { status: 500, json: async () => ({}), text: async () => '' };
          const body = what === 'junk' ? { nope: 1 } : { success: true, result: { records: [{ DESCRIPTION_RPA: '\\P EN TOUT TEMPS', Latitude: String(LAT), Longitude: String(LNG) }] } };
          return { status: 200, json: async () => body, text: async () => '' };
        };
        const g = await fetchMontrealParkGuard(LAT, LNG, http, { now: NOW, onRequest: () => requests++ });
        const anyOk = plan.includes('ok');
        return requests === 3 && (anyOk ? g?.status === 'restricted' : g === null);
      }),
      { seed: 20261212, numRuns: 81 },
    );
  });
});
