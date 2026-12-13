import { describe, expect, it } from 'vitest';
import { MAX_ENTRIES, scrub } from './errorScrub';

function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('errorScrub formal privacy invariants', () => {
  it('never leaks Mapbox tokens, emails, coordinates, or personal names across 250 fuzzed log strings', () => {
    const rng = makeRng(707);
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
    const randStr = (len: number) => Array.from({ length: len }, () => alpha[Math.floor(rng() * alpha.length)]!).join('');

    for (let i = 0; i < 250; i++) {
      const pkToken = `pk.${randStr(28)}.${randStr(18)}`;
      const skToken = `sk.${randStr(24)}.${randStr(16)}`;
      const email = `user${i}@example.org`;
      const lat = (45 + rng()).toFixed(4);
      const lng = (-73 - rng()).toFixed(4);
      const name = `Alex${i}Secret`;
      const raw = `Error loading ${pkToken} or ${skToken} for ${email} near [${lat}, ${lng}] owner=${name} payload=${randStr(60)}`;
      const out = scrub(raw, [name]);

      expect(out.length).toBeLessThanOrEqual(301);
      expect(out).not.toContain(pkToken);
      expect(out).not.toContain(skToken.slice(0, 20));
      expect(out).not.toContain(email);
      expect(out).not.toContain(lat);
      expect(out).not.toContain(lng);
      expect(out).not.toContain(name);
    }
    expect(MAX_ENTRIES).toBe(200);
  });
});
