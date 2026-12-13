import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyTripOnly, checkInAllowed, DEFAULT_SHARING, resolveShare, type LocationShare, type SharingPolicy, type UserOverride } from '../src/sharing';

const SEED = 20261212;
const LOCS: LocationShare[] = ['hidden', 'city', 'approx', 'exact'];
const LOC_RANK: Record<LocationShare, number> = { hidden: 0, city: 1, approx: 2, exact: 3 };

const policyArb: fc.Arbitrary<SharingPolicy> = fc.record({
  location: fc.constantFrom(...LOCS),
  speed: fc.boolean(),
  battery: fc.boolean(),
  stats: fc.boolean(),
  trips: fc.boolean(),
  places: fc.boolean(),
  emotes: fc.boolean(),
  chat: fc.boolean(),
  checkIn: fc.boolean(),
  tripOnly: fc.boolean(),
}).map((r) => ({ ...DEFAULT_SHARING, ...r }));

const overrideArb: fc.Arbitrary<UserOverride> = fc.record({
  location: fc.option(fc.constantFrom(...LOCS), { nil: undefined }),
  speed: fc.option(fc.boolean(), { nil: undefined }),
  battery: fc.option(fc.boolean(), { nil: undefined }),
  checkIn: fc.option(fc.boolean(), { nil: undefined }),
  tripOnly: fc.option(fc.boolean(), { nil: undefined }),
});

describe('resolveShare per-crewmate override properties (4e065ad/e3d1079, seed 20261212)', () => {
  it('hidden override always yields hidden regardless of trip state and blocks check-in unless explicitly opted in', () => {
    fc.assert(
      fc.property(policyArb, fc.boolean(), fc.option(fc.boolean(), { nil: undefined }), (pol, onTrip, ci) => {
        const ov: UserOverride = { location: 'hidden', ...(ci !== undefined ? { checkIn: ci } : {}) };
        const res = resolveShare(pol, ov);
        expect(applyTripOnly(res, onTrip).location).toBe('hidden');
        expect(checkInAllowed(res, ov)).toBe(ci === true);
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it('a per-crewmate location at least as wide as the crew policy ignores crew tripOnly unless override sets tripOnly', () => {
    fc.assert(
      fc.property(policyArb, overrideArb, (pol, ov) => {
        const res = resolveShare(pol, ov);
        if (ov.location !== undefined) expect(res.location).toBe(ov.location);
        if (ov.tripOnly === undefined && ov.location !== undefined && LOC_RANK[ov.location] >= LOC_RANK[pol.location]) {
          expect(res.tripOnly).toBeUndefined();
          expect(applyTripOnly(res, false).location).toBe(ov.location);
        }
      }),
      { seed: SEED, numRuns: 500 },
    );
  });
});
