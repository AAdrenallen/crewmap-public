import { describe, expect, it } from 'vitest';
import { CAPS, LOCAL_CAPS, KINDS, isCompanionKind, companionKindAllowed, DEFAULT_SHARING, capMask, peerSupports } from '../src';

describe('regroup wire', () => {
  it('is a sealed, acked, additive kind with its own cap bit', () => {
    expect(KINDS.regroup).toMatchObject({ durable: true, ack: true, ttlS: 7200 });
    expect(isCompanionKind('regroup')).toBe(true);
    expect(companionKindAllowed('regroup', { ...DEFAULT_SHARING, location: 'hidden' })).toBe(true);
    expect(LOCAL_CAPS).toContain('regroup');
    expect(Object.values(CAPS).filter((b) => b === CAPS.regroup)).toHaveLength(1);
    expect(peerSupports({ pv: 12, cp: capMask(LOCAL_CAPS.filter((c) => c !== 'regroup')) }, 'regroup')).toBe(false);
    expect(peerSupports({ pv: 13, cp: capMask(LOCAL_CAPS) }, 'regroup')).toBe(true);
  });
});
