import { describe, expect, it } from 'vitest';
import { CONFIDENCE, fuse } from './confidence';
import type { Hazard, HazardSourceId } from './types';

function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SOURCES: readonly HazardSourceId[] = ['waze', 'quebec', 'osm', 'friends', 'anon'];
const T0 = 1_780_000_000_000;

describe('Hazard confidence fusion formal invariants', () => {
  it('keeps confidence in [0, 1], fade >= minFade, caps uncorroborated anon bursts, and decays monotonically with age', () => {
    const rng = makeRng(808);
    for (let trial = 0; trial < 200; trial++) {
      const count = 1 + Math.floor(rng() * 8);
      const latestAt = T0 - Math.floor(rng() * 1800_000);
      const members: Hazard[] = Array.from({ length: count }, (_, idx) => {
        const source = SOURCES[Math.floor(rng() * SOURCES.length)]!;
        return {
          id: `${source}:${trial}-${idx}`,
          source,
          type: trial % 2 === 0 ? 'pothole' : 'hazard',
          subtype: null,
          lat: 45.5,
          lng: -73.57,
          heading: 0,
          street: 'Test',
          reportedAt: latestAt - Math.floor(rng() * 30_000),
          expiresAt: T0 + 3600_000,
          reliability: Math.floor(rng() * 11),
          confirmations: Math.floor(rng() * 2),
          by: `dev-${idx % 3}`,
        };
      });

      const fresh = fuse(members, 'hazard', latestAt, latestAt);
      const older = fuse(members, 'hazard', latestAt, latestAt + 3600_000);

      expect(fresh.confidence).toBeGreaterThanOrEqual(0);
      expect(fresh.confidence).toBeLessThanOrEqual(1);
      expect(fresh.fade).toBeGreaterThanOrEqual(CONFIDENCE.minFade);
      expect(fresh.fade).toBeLessThanOrEqual(1);
      expect(older.confidence).toBeLessThanOrEqual(fresh.confidence);
      expect(older.fade).toBeLessThanOrEqual(fresh.fade);

      if (members.every((m) => m.source === 'anon')) {
        expect(fresh.confidence).toBeLessThanOrEqual(CONFIDENCE.anonOnlyCap + 0.01);
      }
    }
  });
});
