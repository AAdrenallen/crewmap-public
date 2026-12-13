/**
 * Regression properties (chunk b): one fast-check property per past pure-logic bug fix (docs/fix-properties/b.md).
 * Each failed against the pre-fix source and passes now. Fixed seed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bearingDeg, destination, pointAlong } from '../src/geo';
import { sunTimes } from '../src/sun';
import { parseMapboxRoute, RouteProgress, type MbDirectionsResponse, type NavRoute } from '../src/navigation';

const SEED = 20261212;

describe('5b1e85c sunTimes: local solar day', () => {
  it('solar noon lies within half a day of t at any longitude', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 0, 1) }),
        fc.double({ min: -55, max: 55, noNaN: true }),
        fc.double({ min: -179.9, max: 179.9, noNaN: true }),
        (t, lat, lng) => {
          const s = sunTimes(t, lat, lng);
          if (!s) return true;
          const noon = (s.sunrise + s.sunset) / 2;
          return Math.abs(noon - t) <= 12.5 * 3_600_000;
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });
});

describe('6ef1d13 current lane needs a known road layout', () => {
  const res = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'maple-store.directions.json'), 'utf8')) as MbDirectionsResponse;
  const route: NavRoute = parseMapboxRoute(res.routes[0]!, 'r');
  const turn = route.steps.findIndex((s) => s.name === 'Avenue Maple');
  const target = turn + 1; // approached on an ordinary street (not ramp / motorway / trunk), no OSM markings
  const end = route.steps[target]!.startAlongM - 100;
  const shifted = (along: number, side: number) => {
    const b = bearingDeg(pointAlong(route.geometry, route.cum, along - 4), pointAlong(route.geometry, route.cum, along + 4));
    return destination(pointAlong(route.geometry, route.cum, along), b + 90, side);
  };

  it('an ordinary street without OSM layout never gets a lane estimate, whatever the sideways offset', () => {
    const cur = route.steps[turn]!;
    expect(cur.isRamp || cur.roadClass === 'motorway' || cur.roadClass === 'trunk').toBe(false);
    fc.assert(
      fc.property(fc.double({ min: -7, max: 7, noNaN: true }), fc.double({ min: 1, max: 5, noNaN: true }), (side, accuracy) => {
        const rp = new RouteProgress(route);
        let t = 0;
        let p = rp.update({ t, lat: route.geometry[0]!.lat, lng: route.geometry[0]!.lng, speed: null, heading: null, accuracy });
        for (let a = 20; a <= end; a += 20) {
          t += 1000;
          const q = shifted(a, a > end - 60 ? side : 0);
          p = rp.update({ t, lat: q.lat, lng: q.lng, speed: null, heading: null, accuracy });
        }
        return p.next?.step.index !== target || (p.next.currentLane ?? null) === null;
      }),
      { seed: SEED, numRuns: 25 },
    );
  });
});
