import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pointAlong } from '@crewmap/shared/geo';
import { parseMapboxRoute, routeLaneTiles, type MbDirectionsResponse } from '@crewmap/shared/navigation';
import { LANE_WAYS, LaneWaysClient } from '../src/sources/laneWays';
import type { HttpGet } from '../src/types';

// Recorded Mapbox route around public Montréal landmarks (shared fixture).
const route = parseMapboxRoute(
  (JSON.parse(readFileSync(join(__dirname, '../../shared/test/fixtures/maple-store.directions.json'), 'utf8')) as MbDirectionsResponse).routes[0]!,
  'r',
);
const tiles = routeLaneTiles(route);
const turn = route.steps.findIndex((s) => s.name === 'Avenue Maple');
const near = pointAlong(route.geometry, route.cum, route.steps[turn]!.startAlongM - 30);
/** Synthetic Overpass answer: one invented way next to the Avenue Maple exit. */
const body = { elements: [{ type: 'way', id: 7, tags: { highway: 'motorway_link', oneway: 'yes', 'change:lanes': 'yes|no' }, geometry: [near, { lat: near.lat + 0.0005, lng: near.lng }].map((p) => ({ lat: p.lat, lon: p.lng })) }] };

const A = 'https://a.example/api/interpreter';
const B = 'https://b.example/api/interpreter';
const ok = (json: unknown) => ({ status: 200, json: async () => json, text: async () => JSON.stringify(json) });
const fail = (status: number) => ({ status, json: async () => ({}), text: async () => '' });

function recorder(answer: (url: string) => Promise<ReturnType<typeof ok>> | ReturnType<typeof ok>): { http: HttpGet; urls: string[] } {
  const urls: string[] = [];
  const http: HttpGet = async (url) => {
    urls.push(url);
    return answer(url);
  };
  return { http, urls };
}

describe('LaneWaysClient', () => {
  it('fetches the route tiles once, then serves them from the on-device cache', async () => {
    const r = recorder(() => ok(body));
    let counted = 0;
    const c = new LaneWaysClient(r.http, { endpoints: [A, B], onRequest: () => counted++ });
    const ways = await c.forRoute(route, 1000);
    expect(ways.map((w) => w.id)).toEqual([7]);
    expect(r.urls.length).toBe(Math.ceil(tiles.length / LANE_WAYS.tilesPerRequest));
    expect(decodeURIComponent(r.urls[0]!)).toContain('[~"^(turn|change):lanes"~"."]');
    expect(counted).toBe(r.urls.length);
    const again = await c.forRoute(route, 2000);
    expect(again.map((w) => w.id)).toEqual([7]);
    expect(r.urls.length).toBe(Math.ceil(tiles.length / LANE_WAYS.tilesPerRequest));
  });

  it('tries the next mirror when one fails, and caches empty tiles too', async () => {
    const r = recorder((u) => (u.startsWith(A) ? fail(504) : ok({ elements: [] })));
    const c = new LaneWaysClient(r.http, { endpoints: [A, B] });
    expect(await c.forRoute(route, 0)).toEqual([]);
    expect(r.urls[0]!.startsWith(A)).toBe(true);
    expect(r.urls[1]!.startsWith(B)).toBe(true);
    const n = r.urls.length;
    await c.forRoute(route, 10);
    expect(r.urls.length).toBe(n);
  });

  it('times out a hanging mirror, never throws, and backs off after a failed round', async () => {
    const r = recorder(() => new Promise(() => undefined));
    const c = new LaneWaysClient(r.http, { endpoints: [A, B], limits: { ...LANE_WAYS, timeoutMs: 20 } });
    await expect(c.forRoute(route, 0)).resolves.toEqual([]);
    expect(r.urls).toHaveLength(2);
    expect(c.nextAttemptAt()).toBe(LANE_WAYS.backoffMinMs);
    await c.forRoute(route, 1000);
    expect(r.urls).toHaveLength(2);
  });

  it('rejects non-Overpass bodies and thrown errors as failures', async () => {
    const r = recorder((u) => {
      if (u.startsWith(A)) throw new Error('offline');
      return ok({ remark: 'runtime error: out of memory' });
    });
    const c = new LaneWaysClient(r.http, { endpoints: [A, B] });
    await expect(c.forRoute(route, 0)).resolves.toEqual([]);
    expect(c.nextAttemptAt()).toBeGreaterThan(0);
  });

  it('snapshot / restore keeps tiles across restarts and drops expired ones', async () => {
    const c = new LaneWaysClient(recorder(() => ok(body)).http, { endpoints: [A] });
    await c.forRoute(route, 0);
    const snap = c.snapshot();
    const r = recorder(() => ok({ elements: [] }));
    const d = new LaneWaysClient(r.http, { endpoints: [A] });
    d.restore(snap, 1000);
    expect((await d.forRoute(route, 2000)).map((w) => w.id)).toEqual([7]);
    expect(r.urls).toHaveLength(0);
    const e = new LaneWaysClient(r.http, { endpoints: [A] });
    e.restore(snap, LANE_WAYS.maxAgeMs + 1);
    expect(e.cached(tiles, LANE_WAYS.maxAgeMs + 1)).toEqual([]);
  });
});
