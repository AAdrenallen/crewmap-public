import { describe, expect, it } from 'vitest';
import { CAPS, capMask, LOCAL_CAPS, peerSupports } from '../src/protocol';
import { KINDS } from '../src/router';

describe('walkie-horn wire (D110)', () => {
  it('is its own capability bit, advertised by this build', () => {
    expect(LOCAL_CAPS).toContain('walkie');
    expect(Object.values(CAPS).filter((b) => b === CAPS.walkie)).toHaveLength(1);
    expect(peerSupports({ pv: 15, cp: capMask(LOCAL_CAPS.filter((c) => c !== 'walkie')) }, 'walkie')).toBe(false);
    expect(peerSupports({ pv: 15, cp: capMask(LOCAL_CAPS) }, 'walkie')).toBe(true);
  });

  it('is ephemeral: never stored, acked or kept on relays', () => {
    expect(KINDS.walkie).toEqual({ fn: 'presence', durable: false, ttlS: 0, ack: false });
  });
});
