import { describe, expect, it } from 'vitest';
import { cumulativeDistances, destination, type LatLng } from '@crewmap/shared/geo';
import { RoadFeaturesClient } from '../src/sources/roadFeatures';
import type { HttpGet } from '../src/types';

const geometry: LatLng[] = [{ lat: 45.5017, lng: -73.5673 }];
for (let i = 0; i < 50; i++) geometry.push(destination(geometry[geometry.length - 1]!, 0, 10));
const route = { geometry, cum: cumulativeDistances(geometry) };
const body = { elements: [{ type: 'node', id: 9, lat: 45.5019, lon: -73.5673, tags: { traffic_calming: 'hump' } }] };
const A = 'https://a.example/i';
const B = 'https://b.example/i';
const ok = (json: unknown) => ({ status: 200, json: async () => json, text: async () => '' });
const bad = { status: 504, json: async () => ({}), text: async () => '' };

describe('RoadFeaturesClient', () => {
  it('one request per route, then the cache serves it (empty answers too)', async () => {
    const urls: string[] = [];
    const http: HttpGet = async (u) => (urls.push(u), ok(body));
    let counted = 0;
    const c = new RoadFeaturesClient(http, { endpoints: [A, B], onRequest: () => counted++ });
    expect((await c.forRoute(route, 1000)).map((f) => f.id)).toEqual(['n9']);
    expect((await c.forRoute(route, 2000)).length).toBe(1);
    expect(urls).toHaveLength(1);
    expect(counted).toBe(1);
    const c2 = new RoadFeaturesClient(async () => ok({ elements: [] }), { endpoints: [A] });
    c2.restore(JSON.parse(JSON.stringify(c.snapshot())), 3000);
    expect(c2.cached(route, 3000)).toHaveLength(1);
  });

  it('tries the next mirror, then backs off after a failed round', async () => {
    const urls: string[] = [];
    const down: HttpGet = async (u) => (urls.push(u), u.startsWith(A) ? bad : ok(body));
    const c = new RoadFeaturesClient(down, { endpoints: [A, B] });
    expect(await c.forRoute(route, 0)).toHaveLength(1);
    expect(urls).toHaveLength(2);
    const dead = new RoadFeaturesClient(async () => bad, { endpoints: [A] });
    expect(await dead.forRoute(route, 0)).toEqual([]);
    expect(dead.snapshot()).toEqual({});
    let n = 0;
    const counting = new RoadFeaturesClient(async () => (n++, bad), { endpoints: [A] });
    await counting.forRoute(route, 0);
    await counting.forRoute(route, 1000);
    expect(n).toBe(1);
  });
});
