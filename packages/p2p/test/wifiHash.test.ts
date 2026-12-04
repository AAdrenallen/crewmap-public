import { describe, expect, it } from 'vitest';
import { ssidHash } from '../src/crypto/wifi';
import { sodium, utf8 } from '../src/crypto/sodium';

describe('D108 ssidHash', () => {
  const salt = new Uint8Array(16).fill(7);

  it('is the keyed BLAKE2b-128 hex the D105 store already uses', () => {
    const want = sodium().to_hex(sodium().crypto_generichash(16, utf8('Library Guest'), salt));
    expect(ssidHash('Library Guest', salt)).toBe(want);
    expect(ssidHash('Library Guest', salt)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('depends on the per-device salt and never contains the name', () => {
    const other = new Uint8Array(16).fill(9);
    expect(ssidHash('Library Guest', salt)).not.toBe(ssidHash('Library Guest', other));
    expect(ssidHash('Library Guest', salt)).not.toBe(ssidHash('Library Guest 5G', salt));
    expect(ssidHash('Library Guest', salt)).not.toContain(Buffer.from('Library').toString('hex'));
  });
});
