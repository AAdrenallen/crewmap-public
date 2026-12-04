import { describe, expect, it } from 'vitest';
import {
  ROAD_KNOWLEDGE as K, driverTag, mergeEntries, observe, prune, spots, storageBytes, tripEvents, warningsNear, type RoadEntries,
} from '../src/insight/roadKnowledge';

const P = { lat: 45.5017, lng: -73.5673 };
const D = 86_400_000;
const T0 = 20_000 * D;

describe('road knowledge', () => {
  it('needs two events or two crewmates', () => {
    const e: RoadEntries = observe({}, 'alex', 'brake', P, T0);
    expect(spots(e, T0)).toHaveLength(0);
    expect(spots(observe(e, 'alex', 'brake', P, T0), T0)).toHaveLength(1);
    const two = observe(e, 'sam', 'brake', P, T0);
    expect(spots(two, T0)[0]!.crewmates).toBe(2);
  });
  it('decays with a 14 day half-life and prunes', () => {
    const e = observe(observe({}, 'a', 'wait', P, T0), 'b', 'wait', P, T0);
    expect(spots(e, T0 + 14 * D)).toHaveLength(0);
    expect(Object.keys(prune(e, T0 + 60 * D))).toHaveLength(0);
  });
  it('merges replicas per key', () => {
    const a = observe({}, 'a', 'brake', P, T0);
    const b = observe(observe({}, 'a', 'brake', P, T0), 'a', 'brake', P, T0 + D);
    expect(Object.values(mergeEntries(a, b))[0]![1]).toBe(20_001);
  });
  it('warns once-able spots in range with weather flag', () => {
    const e = observe(observe({}, 'a', 'brake', P, T0), 'b', 'brake', P, T0);
    const s = spots(e, T0);
    const w = warningsNear(s, P, T0 + D, new Set(), true);
    expect(w[0]!.slippery).toBe(true);
    expect(w[0]!.daysAgo).toBe(1);
    expect(warningsNear(s, P, T0, new Set([s[0]!.id]), true)).toHaveLength(0);
    expect(warningsNear(s, { lat: 45.52, lng: -73.5673 }, T0, new Set(), false)).toHaveLength(0);
  });
  it('extracts trip events', () => {
    const ev = tripEvents({ hardBrakes: [P], stops: [{ at: P, durationS: 60 }, { at: P, durationS: 10 }], parking: { at: P, timeToParkS: 300 } });
    expect(ev.map((x) => x.kind)).toEqual(['brake', 'wait', 'park']);
  });
  it('stays under the byte budget at the cap', () => {
    let e: RoadEntries = {};
    for (let i = 0; i < K.maxEntries + 500; i++) {
      e = { ...e, [`${60000 + i}:${-90000 - i}:b:${(i % 4).toString(36)}${i % 7}`]: [Math.round(250 + (i % 50)), 20_000] };
    }
    const p = prune(e, T0);
    expect(Object.keys(p).length).toBe(K.maxEntries);
    expect(storageBytes(p)).toBeLessThan(K.budgetBytes);
  });
});

describe('road knowledge tags', () => {
  it('reports the newest driver tag', () => {
    const e = observe(observe(observe({}, 'a', 'brake', P, T0), 'b', 'brake', P, T0 + D), 'b', 'brake', P, T0 + D);
    expect(spots(e, T0 + D)[0]!.lastTag).toBe(driverTag('b'));
  });
});
