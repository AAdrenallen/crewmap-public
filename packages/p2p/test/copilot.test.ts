import { describe, expect, it } from 'vitest';
import { BASELINE_CAPS, CAPS, capMask, LOCAL_CAPS, peerSupports } from '../src/protocol';
import { companionKindAllowed, DEFAULT_SHARING, type LocationShare } from '../src';

describe('same-car co-pilot capability (D107)', () => {
  it('is its own bit, advertised by this build', () => {
    expect(LOCAL_CAPS).toContain('copilot');
    expect(Object.values(CAPS).filter((b) => b === CAPS.copilot)).toHaveLength(1);
  });

  it('gates on the peer: older builds and unknown peers are not offered', () => {
    const oldMask = capMask(LOCAL_CAPS.filter((c) => c !== 'copilot'));
    expect(peerSupports({ pv: 13, cp: oldMask }, 'copilot')).toBe(false);
    expect(peerSupports({ pv: 13, cp: capMask(LOCAL_CAPS) }, 'copilot')).toBe(true);
    expect(peerSupports({}, 'copilot')).toBe(BASELINE_CAPS.includes('copilot'));
    expect(peerSupports(null, 'copilot')).toBeNull();
  });

  it('rides the drive-along kind: exact location only', () => {
    const allowed = (location: LocationShare) => companionKindAllowed('drive-along', { ...DEFAULT_SHARING, location });
    expect(allowed('exact')).toBe(true);
    for (const l of ['approx', 'city', 'hidden'] as LocationShare[]) expect(allowed(l)).toBe(false);
  });
});
