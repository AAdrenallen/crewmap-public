import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fuse } from './confidence';
import { mergeHazards } from './merge';
import type { Hazard, HazardSourceId, HazardType } from './types';

// Deterministic: fixed seed. Public landmark origin (Montréal, Place Ville Marie), synthetic offsets only.
const SEED = 0x1c3e;
const RUNS = 300;
const NOW = 1_780_000_000_000;
const SOURCES: HazardSourceId[] = ['waze', 'waze-paid', 'quebec', 'montreal', 'osm', 'mapbox', 'friends', 'anon'];
const TYPES: HazardType[] = ['police', 'speedTrap', 'camera', 'accident', 'hazard', 'pothole', 'closure', 'construction', 'jam'];

const hazardArb = (id: string) =>
  fc.record({
    source: fc.constantFrom(...SOURCES),
    type: fc.constantFrom(...TYPES),
    dLat: fc.integer({ min: -40, max: 40 }),
    dLng: fc.integer({ min: -40, max: 40 }),
    heading: fc.option(fc.integer({ min: 0, max: 359 }), { nil: null }),
    ageMin: fc.integer({ min: 0, max: 600 }),
    ttlMin: fc.integer({ min: -30, max: 600 }),
    reliability: fc.integer({ min: 0, max: 10 }),
    confirmations: fc.integer({ min: 0, max: 5 }),
    by: fc.option(fc.constantFrom('dA', 'dB', 'dC'), { nil: undefined }),
  }).map(
    (r): Hazard => ({
      id: `${r.source}:${id}`,
      source: r.source,
      type: r.type,
      subtype: null,
      lat: 45.5017 + r.dLat * 0.0001,
      lng: -73.5673 + r.dLng * 0.0001,
      heading: r.heading,
      street: null,
      reportedAt: NOW - r.ageMin * 60_000,
      expiresAt: NOW + r.ttlMin * 60_000,
      reliability: r.reliability,
      confirmations: r.confirmations,
      ...(r.source === 'friends' && r.by ? { by: r.by } : {}),
    }),
  );

const listArb = fc
  .integer({ min: 0, max: 12 })
  .chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => hazardArb(`h${i}`))))
  .map((xs) => xs as Hazard[]);

const canon = (ms: ReturnType<typeof mergeHazards>) => JSON.stringify(ms.map((m) => ({ ...m })).sort((a, b) => a.id.localeCompare(b.id)));

describe('mergeHazards invariants (fast-check, seed fixed)', () => {
  it('H1 order-independent for unique ids: any permutation gives the same clusters', () => {
    fc.assert(
      fc.property(listArb, fc.integer(), (xs, s) => {
        const shuffled = [...xs].sort((a, b) => ((hash(a.id + s) - hash(b.id + s)) | 0));
        expect(canon(mergeHazards(shuffled, NOW))).toBe(canon(mergeHazards(xs, NOW)));
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it('H2 partition: every live, unique id lands in exactly one cluster; expired ids in none', () => {
    fc.assert(
      fc.property(listArb, (xs) => {
        const out = mergeHazards(xs, NOW);
        const all = out.flatMap((m) => m.memberIds);
        expect(new Set(all).size).toBe(all.length);
        const live = xs.filter((h) => h.expiresAt > NOW).map((h) => h.id).sort();
        expect([...all].sort()).toEqual(live);
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it('H3 bounded outputs: confidence in [0,1], fade in [0.3,1], independent >= 1, sources unique', () => {
    fc.assert(
      fc.property(listArb, (xs) => {
        for (const m of mergeHazards(xs, NOW)) {
          expect(m.confidence).toBeGreaterThanOrEqual(0);
          expect(m.confidence).toBeLessThanOrEqual(1);
          expect(m.fade).toBeGreaterThanOrEqual(0.3 - 1e-9);
          expect(m.fade).toBeLessThanOrEqual(1);
          expect(m.independent).toBeGreaterThanOrEqual(1);
          expect(new Set(m.sources).size).toBe(m.sources.length);
          expect(m.latestReportAt).toBeLessThanOrEqual(NOW);
        }
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  it('H4 idempotent on duplicates: feeding the same list twice gives the same clusters', () => {
    fc.assert(
      fc.property(listArb, (xs) => {
        expect(canon(mergeHazards([...xs, ...xs], NOW))).toBe(canon(mergeHazards(xs, NOW)));
      }),
      { seed: SEED, numRuns: RUNS },
    );
  });

  // Same alert id arriving from two friends' phones with different confirmation counts: higher count wins regardless of order.
  it('H5 order-independent with duplicate ids carrying different confirmations', () => {
    const a: Hazard = {
      id: 'waze:x', source: 'waze', type: 'police', subtype: null, lat: 45.5017, lng: -73.5673, heading: null, street: null,
      reportedAt: NOW, expiresAt: NOW + 60_000, reliability: 5, confirmations: 0,
    };
    const b: Hazard = { ...a, confirmations: 3 };
    expect(mergeHazards([a, b], NOW)[0]!.confirmations).toBe(mergeHazards([b, a], NOW)[0]!.confirmations);
  });

  it('F1 fuse() always keeps confidence in [0, 1] and fade in [0.3, 1] even with negative/NaN reliability or clock skew', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SOURCES),
        fc.integer({ min: -1e9, max: 1e9 }),
        fc.double({ min: -100, max: 100, noNaN: false }),
        fc.integer({ min: -5, max: 100 }),
        (source, ageMs, reliability, confirmations) => {
          const h: Hazard = {
            id: `${source}:1`, source, type: 'police', subtype: null, lat: 45.5, lng: -73.5, heading: null, street: null,
            reportedAt: NOW - ageMs, expiresAt: NOW + 60_000, reliability, confirmations,
          };
          const r = fuse([h], 'police', h.reportedAt, NOW);
          expect(Number.isFinite(r.confidence) && r.confidence >= 0 && r.confidence <= 1).toBe(true);
          expect(Number.isFinite(r.fade) && r.fade >= 0.3 - 1e-9 && r.fade <= 1).toBe(true);
        },
      ),
      { seed: 20261212, numRuns: 500 },
    );
  });
});

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h;
}
