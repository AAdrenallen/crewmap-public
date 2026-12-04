import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bearingDeg, destination, pointAlong, slicePolyline, type LatLng } from '../src/geo';
import {
  dividersFromChanges,
  estimateLane,
  LANE_MARKINGS,
  LANE_POSITION,
  laneManeuverSteps,
  laneProbabilities,
  laneWaysQuery,
  LateralSmoother,
  leftEdgeM,
  matchApproachWay,
  parseChangeLanes,
  parseLaneWays,
  parseMapboxRoute,
  RouteProgress,
  routeLaneMarkings,
  routeLaneTiles,
  signedOffsetM,
  stripDividers,
  type MbDirectionsResponse,
  type NavRoute,
} from '../src/navigation';

const fixture = (n: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', n), 'utf8')) as MbDirectionsResponse;
// Recorded Mapbox route (public Montréal landmarks); the exit onto Avenue Maple has 2 banner lanes, approached on a ramp.
const route: NavRoute = parseMapboxRoute(fixture('maple-store.directions.json').routes[0]!, 'r');
const turn = route.steps.findIndex((s) => s.name === 'Avenue Maple');
const at = route.steps[turn]!.startAlongM;
const bearingAt = (along: number) => bearingDeg(pointAlong(route.geometry, route.cum, along - 4), pointAlong(route.geometry, route.cum, along + 4));
/** Point `along` the route, shifted sideways (m, right positive). */
const shifted = (along: number, side: number): LatLng => destination(pointAlong(route.geometry, route.cum, along), bearingAt(along) + 90, side);

/** Synthetic Overpass `out tags geom` element (invented ids, no names): built from the fixture's own route line. */
const osmWay = (id: number, line: LatLng[], tags: Record<string, string>) => ({ type: 'way', id, bounds: {}, geometry: line.map((p) => ({ lat: p.lat, lon: p.lng })), tags });
const approachLine = (side = 0) => slicePolyline(route.geometry, route.cum, at - 150, at).map((_, i, a) => (side === 0 ? a[i]! : destination(a[i]!, bearingDeg(a[Math.max(0, i - 1)]!, a[Math.min(a.length - 1, i + 1)]!) + 90, side)));
const crossLine = () => {
  const c = pointAlong(route.geometry, route.cum, at);
  const b = bearingAt(at - 10);
  return [destination(c, b + 90, 80), destination(c, b - 90, 80)];
};
const overpass = (elements: unknown[]) => ({ version: 0.6, generator: 'synthetic test data', elements });

function driveTo(rp: RouteProgress, until: number, side: number, t0 = 0): { t: number; p: ReturnType<RouteProgress['update']> } {
  let t = t0;
  let p = rp.update({ t, lat: route.geometry[0]!.lat, lng: route.geometry[0]!.lng, speed: null, heading: null, accuracy: 4 });
  for (let a = 20; a <= until; a += 20) {
    t += 1000;
    const q = shifted(a, a > until - 60 ? side : 0);
    p = rp.update({ t, lat: q.lat, lng: q.lng, speed: null, heading: null, accuracy: 4 });
  }
  return { t, p };
}

describe('current lane (approximate)', () => {
  it('signed offset is positive to the right of travel', () => {
    const a = { lat: 45.5, lng: -73.6 };
    const north = { lat: 45.501, lng: -73.6 };
    expect(signedOffsetM(destination(a, 90, 3), a, north)).toBeCloseTo(3, 1);
    expect(signedOffsetM(destination(a, 270, 3), a, north)).toBeCloseTo(-3, 1);
  });

  it('places our lanes around the mapped line: one-way centred, two-way to the right of the middle', () => {
    expect(leftEdgeM({ count: 2, opposite: 0, widthM: 3.4 })).toBeCloseTo(-3.4);
    expect(leftEdgeM({ count: 2, opposite: 2, widthM: 3.4 })).toBeCloseTo(0);
    expect(leftEdgeM({ count: 2, opposite: 1, widthM: 3 })).toBeCloseTo(-1.5);
  });

  it('lane probabilities sum to 1 and peak under the offset', () => {
    const l = { count: 3, opposite: 0, widthM: 3.4 };
    const p = laneProbabilities(3.4, 2, l);
    expect(p.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 6);
    expect(p.indexOf(Math.max(...p))).toBe(2);
  });

  it('is shown only with good accuracy and a likely lane', () => {
    const l = { count: 3, opposite: 0, widthM: 3.4 };
    expect(estimateLane(-3.6, 3, l)).toMatchObject({ index: 0, approximate: true });
    expect(estimateLane(3.6, 3, l)).toMatchObject({ index: 2 });
    expect(estimateLane(3.6, LANE_POSITION.maxAccuracyM + 1, l)).toBeNull();
    // Between two lanes with ordinary phone accuracy: no lane is likely enough.
    expect(estimateLane(0, 6, { count: 4, opposite: 0, widthM: 3.4 })).toBeNull();
    expect(estimateLane(30, 3, l)).toBeNull();
  });

  it('smoothing follows a lane change within a few seconds and restarts per maneuver', () => {
    const s = new LateralSmoother();
    expect(s.update('a', -2, 0)).toBe(-2);
    let v = 0;
    for (let t = 1000; t <= 8000; t += 1000) v = s.update('a', 2, t);
    expect(v).toBeGreaterThan(1.5);
    expect(s.update('b', -3, 9000)).toBe(-3);
  });

  it('Avenue Maple exit (recorded route): fixes shifted right / left land in the right / left lane near the turn', () => {
    const right = driveTo(new RouteProgress(route), at - 100, 2.6).p;
    expect(right.next!.step.index).toBe(turn);
    expect(right.next!.lanes).toHaveLength(2);
    expect(right.next!.currentLane).toMatchObject({ index: 1, approximate: true });
    const left = driveTo(new RouteProgress(route), at - 100, -2.6).p;
    expect(left.next!.currentLane).toMatchObject({ index: 0 });
  });

  it('ordinary street without OSM layout (could be a divided boulevard): no estimate rather than a guess', () => {
    const target = turn + 1; // the left turn off Avenue Maple, approached on a street, not a ramp
    expect(route.steps[turn]!.isRamp).toBe(false);
    const p = driveTo(new RouteProgress(route), route.steps[target]!.startAlongM - 100, 2.6).p;
    expect(p.next!.step.index).toBe(target);
    expect(p.next!.lanes!.length).toBeGreaterThan(1);
    expect(p.next!.currentLane).toBeNull();
  });

  it('no estimate far from the maneuver or with poor GPS', () => {
    const rp = new RouteProgress(route);
    const { t, p } = driveTo(rp, at - 400, 2.6);
    expect(p.next!.step.index).toBe(turn);
    expect(p.next!.currentLane ?? null).toBeNull();
    const q = shifted(at - 100, 2.6);
    const coarse = rp.update({ t: t + 15_000, lat: q.lat, lng: q.lng, speed: null, heading: null, accuracy: 25 });
    expect(coarse.next!.currentLane).toBeNull();
  });
});

describe('lane dividers from OSM change:lanes', () => {
  it('parses change:lanes and maps each gap to a divider', () => {
    expect(parseChangeLanes('yes|not_left|no')).toEqual(['yes', 'not_left', 'no']);
    expect(parseChangeLanes('yes|maybe')).toBeNull();
    expect(parseChangeLanes(undefined)).toBeNull();
    expect(dividersFromChanges(['yes', 'yes']).map((d) => d.kind)).toEqual(['dashed']);
    expect(dividersFromChanges(['no', 'no']).map((d) => d.kind)).toEqual(['solid']);
    expect(dividersFromChanges(['not_left', 'not_left']).map((d) => d.kind)).toEqual(['dashed-solid']);
    expect(dividersFromChanges(['only_left', 'not_right']).map((d) => d.kind)).toEqual(['solid-dashed']);
    expect(dividersFromChanges(['yes', 'not_right', 'not_left']).map((d) => d.kind)).toEqual(['dashed', 'solid']);
  });

  it('query asks only for change:lanes ways in the tiles, with geometry', () => {
    const q = laneWaysQuery([{ south: 45.5, west: -73.6, north: 45.51, east: -73.59 }], 12);
    expect(q).toBe('[out:json][timeout:12];(way["highway"][~"^(turn|change):lanes"~"."](45.50000,-73.60000,45.51000,-73.59000););out tags geom;');
  });

  it('tiles cover only maneuvers with lane data', () => {
    const steps = laneManeuverSteps(route);
    expect(steps).toContain(turn);
    const tiles = routeLaneTiles(route);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThanOrEqual(LANE_MARKINGS.maxTilesPerRoute);
    const c = pointAlong(route.geometry, route.cum, at);
    expect(tiles.some((t) => c.lat >= t.bbox.south && c.lat < t.bbox.north && c.lng >= t.bbox.west && c.lng < t.bbox.east)).toBe(true);
  });

  it('matches the approach way by geometry, ignoring the crossing road and a parallel road 25 m away', () => {
    const ways = parseLaneWays(
      overpass([
        osmWay(1, crossLine(), { highway: 'secondary', oneway: 'yes', 'change:lanes': 'no|no' }),
        osmWay(2, approachLine(25), { highway: 'secondary', oneway: 'yes', 'change:lanes': 'no|no' }),
        osmWay(3, approachLine(), { highway: 'motorway_link', oneway: 'yes', lanes: '2', 'change:lanes': 'not_left|no', name: 'dropped' }),
        { type: 'node', id: 9, lat: 0, lon: 0 },
      ]),
    )!;
    expect(ways).toHaveLength(3);
    expect(ways[2]!.tags.name).toBeUndefined();
    expect(matchApproachWay(route, turn, ways)).toMatchObject({ way: { id: 3 }, forward: true });
    const m = routeLaneMarkings(route, ways).get(turn)!;
    expect(m).toMatchObject({ wayId: 3, changes: ['not_left', 'no'], opposite: 0 });
    expect(stripDividers(m, 2)!.map((d) => d.kind)).toEqual(['dashed-solid']);
    // OSM counts a different number of lanes than the strip: no dividers (plain look).
    expect(stripDividers(m, 3)).toBeNull();
  });

  it('two-way way drawn against our direction: reads the :backward tags and the opposite lane count', () => {
    const line = approachLine().reverse();
    const ways = parseLaneWays(overpass([osmWay(4, line, { highway: 'secondary', lanes: '3', 'lanes:forward': '1', 'change:lanes:forward': 'no', 'change:lanes:backward': 'yes|yes' })]))!;
    expect(routeLaneMarkings(route, ways).get(turn)).toMatchObject({ wayId: 4, changes: ['yes', 'yes'], opposite: 1 });
  });

  it('a one-way way pointing the other way is not our road', () => {
    const ways = parseLaneWays(overpass([osmWay(5, approachLine().reverse(), { highway: 'secondary', oneway: 'yes', 'change:lanes': 'yes|yes' })]))!;
    expect(routeLaneMarkings(route, ways).size).toBe(0);
  });

  it('progress exposes dividers for the next maneuver once markings are set', () => {
    const ways = parseLaneWays(overpass([osmWay(3, approachLine(), { highway: 'motorway_link', oneway: 'yes', 'change:lanes': 'no|no' })]))!;
    const rp = new RouteProgress(route);
    rp.setLaneMarkings(routeLaneMarkings(route, ways));
    const { p } = driveTo(rp, at - 100, 0);
    expect(p.next!.dividers!.map((d) => d.kind)).toEqual(['solid']);
    const plain = driveTo(new RouteProgress(route), at - 100, 0).p;
    expect(plain.next!.dividers).toBeNull();
  });

  it('a one-way way with only turn:lanes: no dividers, but the lane estimate uses its layout', () => {
    const ways = parseLaneWays(overpass([osmWay(6, approachLine(), { highway: 'secondary', oneway: 'yes', 'turn:lanes': 'through|right' })]))!;
    const m = routeLaneMarkings(route, ways);
    expect(m.get(turn)).toMatchObject({ wayId: 6, changes: null, opposite: 0 });
    const rp = new RouteProgress(route);
    rp.setLaneMarkings(m);
    const { p } = driveTo(rp, at - 100, 2.6);
    expect(p.next!.dividers).toBeNull();
    expect(p.next!.currentLane).toMatchObject({ index: 1 });
  });

  it('two-way way without per-direction lane counts: no lane estimate', () => {
    const ways = parseLaneWays(overpass([osmWay(8, approachLine(), { highway: 'secondary', 'turn:lanes:forward': 'through|right' })]))!;
    const m = routeLaneMarkings(route, ways);
    expect(m.get(turn)).toMatchObject({ wayId: 8, opposite: null });
    const rp = new RouteProgress(route);
    rp.setLaneMarkings(m);
    expect(driveTo(rp, at - 100, 2.6).p.next!.currentLane).toBeNull();
  });

  it('non-Overpass bodies parse to null', () => {
    expect(parseLaneWays({ remark: 'runtime error' })).toBeNull();
    expect(parseLaneWays(null)).toBeNull();
  });
});
