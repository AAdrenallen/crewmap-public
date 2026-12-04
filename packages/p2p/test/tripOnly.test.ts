import { describe, expect, it } from 'vitest';
import { applyTripOnly, cleanOverride, customFromSummary, DEFAULT_SHARING, planPresence, resolveShare, shareSummary } from '../src';

const pol = (o = {}) => ({ ...DEFAULT_SHARING, ...o });

describe('trip-only location sharing', () => {
  it('hides the location off a trip, keeps the precision on one', () => {
    expect(applyTripOnly(pol({ tripOnly: true }), false).location).toBe('hidden');
    expect(applyTripOnly(pol({ tripOnly: true, location: 'approx' }), true).location).toBe('approx');
    expect(applyTripOnly(pol(), false).location).toBe('exact');
  });
  it('off a trip the broadcast is hidden and marked as off-trip', () => {
    const p = planPresence(['a', 'b'], pol({ tripOnly: true }), {}, undefined, false);
    expect(p.base.location).toBe('hidden');
    expect(p.offTrip).toBe(true);
    expect(planPresence(['a', 'b'], pol({ tripOnly: true }), {}, undefined, true)).toEqual({ base: expect.objectContaining({ location: 'exact' }), tiers: [] });
  });
  it('a per-friend trip-only hides only that friend', () => {
    const p = planPresence(['a', 'b'], pol(), { a: { tripOnly: true } }, undefined, false);
    expect(p.base.location).toBe('hidden');
    expect(p.offTrip).toBe(true);
    expect(p.tiers).toEqual([expect.objectContaining({ members: ['b'], view: expect.objectContaining({ location: 'exact' }) })]);
  });
  it('a friend hidden by policy never sees the off-trip reason', () => {
    const p = planPresence(['a', 'b'], pol({ tripOnly: true }), { a: { location: 'hidden' } }, undefined, false);
    expect(p.base.location).toBe('hidden');
    expect(p.offTrip).toBeUndefined();
  });
  it('overrides carry it, and Custom pins it', () => {
    expect(resolveShare(pol(), { tripOnly: true }).tripOnly).toBe(true);
    expect(cleanOverride({ tripOnly: false })).toEqual({ tripOnly: false });
    expect(customFromSummary(shareSummary([{ id: 'c', pol: pol({ tripOnly: true }) }], null)).tripOnly).toBe(true);
  });
});
