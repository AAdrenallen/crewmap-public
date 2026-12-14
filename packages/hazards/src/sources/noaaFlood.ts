import type { BBox } from '@crewmap/shared/geo';
import { HealthTracker } from '../health';
import { inUsBox } from '../roadWeather/nws';
import type { FetchContext, Hazard, HazardSource, HttpGet } from '../types';

/**
 * NOAA National Water Prediction Service (NWPS) live river flood gauges (zero-key, USA).
 * Only emits hazards when observed flood category is `minor`, `moderate`, or `major`.
 */
export const NOAA_NWPS_URL = 'https://api.water.noaa.gov/nwps/v1/gauges';
export const NOAA_NWPS_CREDIT = 'NOAA National Water Prediction Service';
export const NOAA_NWPS_MIN_INTERVAL_MS = 20 * 60_000;

const ACTIVE_FLOOD_CATS = new Set(['minor', 'moderate', 'major']);

export function noaaFloodUrl(b: BBox): string {
  const f = (n: number) => n.toFixed(3);
  return `${NOAA_NWPS_URL}?bbox.xmin=${f(b.west)}&bbox.ymin=${f(b.south)}&bbox.xmax=${f(b.east)}&bbox.ymax=${f(b.north)}&srid=EPSG_4326`;
}

export function parseNoaaFloodGauges(body: unknown, now: number): Hazard[] {
  if (!body || typeof body !== 'object') return [];
  const gauges = (body as { gauges?: unknown[] }).gauges;
  if (!Array.isArray(gauges)) return [];
  const out: Hazard[] = [];
  for (const raw of gauges) {
    if (!raw || typeof raw !== 'object') continue;
    const g = raw as {
      lid?: unknown;
      name?: unknown;
      latitude?: unknown;
      longitude?: unknown;
      status?: { observed?: { floodCategory?: unknown } };
    };
    const cat = typeof g.status?.observed?.floodCategory === 'string' ? g.status.observed.floodCategory.toLowerCase() : '';
    if (!ACTIVE_FLOOD_CATS.has(cat)) continue;
    const lat = typeof g.latitude === 'number' && Number.isFinite(g.latitude) ? g.latitude : null;
    const lng = typeof g.longitude === 'number' && Number.isFinite(g.longitude) ? g.longitude : null;
    if (lat === null || lng === null) continue;
    const lid = typeof g.lid === 'string' && g.lid ? g.lid : `${lat.toFixed(3)},${lng.toFixed(3)}`;
    const name = typeof g.name === 'string' && g.name.trim() ? g.name.trim() : lid;
    out.push({
      id: `noaaflood:${lid}`,
      source: 'noaaFlood',
      type: 'hazard',
      subtype: `flood_${cat}`,
      lat,
      lng,
      heading: null,
      street: name,
      reportedAt: now,
      expiresAt: now + 2 * 3600_000,
      reliability: 9,
      confirmations: 1,
      description: `${cat[0]!.toUpperCase()}${cat.slice(1)} river flooding`,
    });
  }
  return out;
}

export class NoaaFloodSource implements HazardSource {
  readonly id = 'noaaFlood' as const;
  readonly tracker = new HealthTracker('noaaFlood');
  private lastAt = 0;
  private lastKey = '';
  private cache: Hazard[] = [];

  constructor(private readonly http: HttpGet) {}

  health() {
    return this.tracker.get();
  }

  async fetch(ctx: FetchContext): Promise<Hazard[]> {
    if (!inUsBox(ctx.bbox)) return [];
    const key = [ctx.bbox.south, ctx.bbox.west, ctx.bbox.north, ctx.bbox.east].map((v) => Math.round(v * 2)).join(',');
    if (key === this.lastKey && ctx.now - this.lastAt < NOAA_NWPS_MIN_INTERVAL_MS) {
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
    this.tracker.attempt(ctx.now);
    try {
      const res = await this.http(noaaFloodUrl(ctx.bbox), { Accept: 'application/json' });
      if (res.status !== 200) {
        this.tracker.fail(ctx.now, 'degraded', `HTTP ${res.status}`, res.status);
        return this.cache.filter((h) => h.expiresAt > ctx.now);
      }
      const parsed = parseNoaaFloodGauges(await res.json(), ctx.now);
      this.cache = parsed;
      this.lastAt = ctx.now;
      this.lastKey = key;
      this.tracker.ok(ctx.now);
      return parsed;
    } catch (e) {
      this.tracker.fail(ctx.now, 'degraded', `network: ${(e as Error).message}`);
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
  }
}
