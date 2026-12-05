import { describe, expect, it } from 'vitest';
import { cumulativeDistances, destination, type LatLng } from '../src/geo';
import { corridorEndM, corridorPoints, nextCorridorStartM, leadDistanceM, limitDropWarnings, outageSignalWarnings, parseRoadFeatures, featureWarnings, roadFeaturesQuery, roadWarningsOf, RoadWarnAnnouncer, ROAD_WARN, type RoadFeature } from '../src/navigation/roadWarnings';

// Straight road north from a public landmark in Montréal, 10 m points.
const START: LatLng = { lat: 45.5017, lng: -73.5673 };
function line(lengthM: number): LatLng[] {
  const pts = [START];
  for (let s = 10; s <= lengthM; s += 10) pts.push(destination(pts[pts.length - 1]!, 0, 10));
  return pts;
}
function route(lengthM: number, limits?: (number | null)[]) {
  const geometry = line(lengthM);
  return { geometry, cum: cumulativeDistances(geometry), maxspeedKph: limits ?? geometry.slice(1).map(() => 50), steps: [{ startAlongM: 0 }] };
}
const at = (r: { geometry: LatLng[] }, m: number, offE = 0): LatLng => {
  const p = r.geometry[Math.round(m / 10)]!;
  return offE ? destination(p, 90, offE) : p;
};

describe('road feature query + parse', () => {
  it('one query holds every feature kind and is bounded for long routes', () => {
    const q = roadFeaturesQuery(route(500));
    for (const k of ['traffic_calming', 'toll_booth', 'toll_gantry', 'level_crossing', 'railway=crossing', 'maxspeed:conditional', 'school_zone']) expect(q).toContain(k);
    expect(q).toContain(`around:${ROAD_WARN.corridorM},`);
    const long = roadFeaturesQuery(route(100_000));
    expect(long.match(/around:/g)).toHaveLength(1);
    expect(long.split(',').length).toBeLessThan(ROAD_WARN.maxPoints * 2 + 20);
  });

  it('parses node tags, skips malformed and non-result answers', () => {
    const f = parseRoadFeatures({
      elements: [
        { type: 'node', id: 1, lat: 1, lon: 2, tags: { traffic_calming: 'bump' } },
        { type: 'node', id: 2, lat: 1, lon: 2, tags: { traffic_calming: 'no' } },
        { type: 'node', id: 3, lat: 1, lon: 2, tags: { barrier: 'toll_booth' } },
        { type: 'node', id: 4, lat: 1, lon: 2, tags: { highway: 'toll_gantry' } },
        { type: 'node', id: 5, lat: 1, lon: 2, tags: { railway: 'level_crossing' } },
        { type: 'node', id: 6, tags: { railway: 'crossing' } },
        { type: 'way', id: 7 },
      ],
    });
    expect(f!.map((x) => [x.id, x.kind])).toEqual([['n1', 'bump'], ['n3', 'toll'], ['n4', 'toll'], ['n5', 'crossing']]);
    expect(parseRoadFeatures({ remark: 'timeout' })).toBeNull();
  });
});

describe('placing features and limit drops', () => {
  const r = route(1000);
  it('keeps features on the route, drops far ones, merges bump trains', () => {
    const feats: RoadFeature[] = [
      { id: 'a', kind: 'bump', ...at(r, 300) },
      { id: 'b', kind: 'bump', ...at(r, 320) },
      { id: 'c', kind: 'bump', ...at(r, 600, 200) },
      { id: 'd', kind: 'toll', ...at(r, 700, 10) },
    ];
    const w = featureWarnings(r, feats);
    expect(w.map((x) => x.id)).toEqual(['a', 'd']);
    expect(w[0]!.alongM).toBeGreaterThan(290);
    expect(w[0]!.alongM).toBeLessThan(310);
  });

  it('a lasting limit drop warns at its start; a short dip, a rise and unknowns do not', () => {
    const lim = (i: number) => (i < 30 ? 90 : i < 60 ? 50 : 90);
    const geo = line(1000);
    const full = limitDropWarnings({ cum: cumulativeDistances(geo), maxspeedKph: geo.slice(1).map((_, i) => lim(i)) });
    expect(full).toHaveLength(1);
    expect(full[0]!.speedKph).toBe(50);
    expect(Math.round(full[0]!.alongM)).toBe(300);
    const dip = limitDropWarnings({ cum: cumulativeDistances(geo), maxspeedKph: geo.slice(1).map((_, i) => (i >= 30 && i < 35 ? 50 : 90)) });
    expect(dip).toHaveLength(0);
    const unknown = limitDropWarnings({ cum: cumulativeDistances(geo), maxspeedKph: geo.slice(1).map((_, i) => (i < 30 ? 90 : null)) });
    expect(unknown).toHaveLength(0);
  });

  it('roadWarningsOf merges all sources in route order', () => {
    const geo = line(1000);
    const rr = { geometry: geo, cum: cumulativeDistances(geo), maxspeedKph: geo.slice(1).map((_, i) => (i < 50 ? 90 : 50)), steps: [{ startAlongM: 0 }] };
    const w = roadWarningsOf(rr, [{ id: 'x', kind: 'crossing', ...at(rr, 200) }]);
    expect(w.map((x) => x.kind)).toEqual(['crossing', 'limitDrop']);
  });
});

describe('announcer', () => {
  const warns = [
    { id: 'a', kind: 'bump' as const, alongM: 1000 },
    { id: 'b', kind: 'toll' as const, alongM: 1100 },
  ];
  it('lead distance scales with speed and is clamped', () => {
    expect(leadDistanceM('bump', 0)).toBe(ROAD_WARN.minLeadM);
    expect(leadDistanceM('bump', 14)).toBeCloseTo(14 * ROAD_WARN.leadS.bump);
    expect(leadDistanceM('toll', 100)).toBe(ROAD_WARN.maxLeadM);
  });

  it('speaks each warning once, at its lead distance', () => {
    const a = new RoadWarnAnnouncer();
    expect(a.update(warns, 0, 14, {}, 0)).toBeNull();
    const first = a.update(warns, 900, 14, {}, 1000);
    expect(first?.id).toBe('a');
    expect(first?.distanceM).toBe(100);
    expect(a.update(warns, 905, 14, {}, 2000)).toBeNull();
    expect(a.update(warns, 950, 14, {}, 7000)?.id).toBe('b');
    expect(a.update(warns, 960, 14, {}, 20_000)).toBeNull();
  });

  it('a faster driver is warned earlier', () => {
    expect(new RoadWarnAnnouncer().update(warns, 850, 14, {}, 0)).toBeNull();
    expect(new RoadWarnAnnouncer().update(warns, 850, 30, {}, 0)?.id).toBe('a');
  });

  it('disabled kinds stay silent; passed warnings are never announced late', () => {
    const a = new RoadWarnAnnouncer();
    expect(a.update(warns.slice(0, 1), 950, 14, { bump: false }, 0)).toBeNull();
    expect(a.update(warns.slice(0, 1), 1050, 14, { bump: true }, 10_000)).toBeNull();
    expect(a.update(warns, 1080, 14, {}, 20_000)?.id).toBe('b');
  });
});

describe('corridor re-query trigger', () => {
  const cover = (ROAD_WARN.maxPoints - 1) * ROAD_WARN.sampleM;
  it('a short route is covered whole, a long one only to maxPoints samples', () => {
    expect(corridorEndM(20_000)).toBe(20_000);
    expect(corridorEndM(200_000)).toBe(cover);
    expect(corridorEndM(200_000, cover)).toBe(2 * cover);
    expect(corridorEndM(100_000, cover)).toBe(100_000);
  });
  it('asks for the next segment only when < requeryAheadM of coverage is left and the route is not fully covered', () => {
    expect(nextCorridorStartM(200_000, cover, 0)).toBeNull();
    expect(nextCorridorStartM(200_000, cover, cover - ROAD_WARN.requeryAheadM - 1)).toBeNull();
    expect(nextCorridorStartM(200_000, cover, cover - ROAD_WARN.requeryAheadM + 1)).toBe(cover);
    expect(nextCorridorStartM(60_000, 60_000, 59_000)).toBeNull();
  });
  it('a segment query samples from its start', () => {
    const r = route(2000);
    const first = corridorPoints(r, 1000)[0]!;
    expect(first.lat).toBeCloseTo(at(r, 1000).lat, 4);
    expect(roadFeaturesQuery(r, 20, 1000)).not.toBe(roadFeaturesQuery(r, 20));
  });
});

describe('wildlife crossings (D120)', () => {
  it('parses animal crossing signs and queries them', () => {
    const json = { elements: [
      { type: 'node', id: 1, lat: 46.8, lon: -71.2, tags: { hazard: 'animal_crossing' } },
      { type: 'node', id: 2, lat: 46.8, lon: -71.2, tags: { hazard: 'moose_crossing' } },
      { type: 'node', id: 3, lat: 46.8, lon: -71.2, tags: { 'hazard:animal': 'deer' } },
      { type: 'node', id: 4, lat: 46.8, lon: -71.2, tags: { hazard: 'curve' } },
    ] };
    expect(parseRoadFeatures(json)!.map((f) => f.kind)).toEqual(['wildlife', 'wildlife', 'wildlife']);
    const q = roadFeaturesQuery({ geometry: [{ lat: 46.8, lng: -71.2 }, { lat: 46.81, lng: -71.2 }], cum: [0, 1100] });
    expect(q).toContain('animal');
  });
});

describe('traffic lights in power outages (D121)', () => {
  const r = route(3000);
  const sig = (id: string, m: number): RoadFeature => ({ id, kind: 'signals', ...at(r, m) });
  it('signals alone never warn; inside a live outage they do, merged when close', () => {
    const feats = [sig('a', 500), sig('b', 520), sig('c', 2500)];
    expect(roadWarningsOf(r, feats).filter((w) => w.kind === 'signalsOut')).toHaveLength(0);
    const out = { ...at(r, 500), radiusM: 300, restoreAt: null };
    const w = roadWarningsOf(r, feats, [out], 0).filter((x) => x.kind === 'signalsOut');
    expect(w.map((x) => x.id)).toEqual(['a']);
  });
  it('an outage restored more than 30 min ago is ignored', () => {
    const out = { ...at(r, 500), radiusM: 300, restoreAt: 1_000 };
    expect(outageSignalWarnings(r, [sig('a', 500)], [out], 1_000 + 31 * 60_000)).toHaveLength(0);
    expect(outageSignalWarnings(r, [sig('a', 500)], [out], 1_000 + 29 * 60_000)).toHaveLength(1);
  });
  it('the query asks for traffic signals', () => {
    expect(roadFeaturesQuery(r)).toContain('highway=traffic_signals');
  });
});
