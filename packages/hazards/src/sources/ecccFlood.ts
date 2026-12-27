import type { BBox } from '@crewmap/shared/geo';
import { withConditionalGet } from '../conditional';
import { HealthTracker } from '../health';
import type { FetchContext, Hazard, HazardSource, HttpGet } from '../types';
import { inCanadaBox } from './wildfires';

/**
 * API #2: ECCC MSC GeoMet Hydrometric real-time water-level gauges (zero-key, Open Gov Licence – Canada).
 * Parallel Canadian twin to `noaaFlood.ts`: surfaces elevated/abnormal river levels near highway crossings.
 */
export const ECCC_HYDRO_URL = 'https://api.weather.gc.ca/collections/hydrometric-realtime/items';
export const ECCC_HYDRO_MIN_INTERVAL_MS = 20 * 60_000;
/** Flag stations whose instantaneous reading exceeds this conservative threshold (metres) when no datum warning is set. */
export const ECCC_HIGH_LEVEL_M = 5.0;

export function ecccHydrometricUrl(b: BBox, limit = 100): string {
  const bbox = `${b.west.toFixed(3)},${b.south.toFixed(3)},${b.east.toFixed(3)},${b.north.toFixed(3)}`;
  return `${ECCC_HYDRO_URL}?f=json&bbox=${bbox}&limit=${Math.max(1, Math.min(200, Math.round(limit)))}`;
}

export function parseEcccHydrometric(body: unknown, now: number): Hazard[] {
  if (!body || typeof body !== 'object') return [];
  const features = (body as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];
  const out: Hazard[] = [];
  for (const raw of features) {
    if (!raw || typeof raw !== 'object') continue;
    const f = raw as {
      id?: unknown;
      geometry?: { type?: unknown; coordinates?: unknown };
      properties?: {
        STATION_NUMBER?: unknown;
        STATION_NAME?: unknown;
        LEVEL?: unknown;
        DISCHARGE?: unknown;
        PROVISIONAL?: unknown;
        WATER_LEVEL_QUALIFIER?: unknown;
      };
    };
    const coords = f.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : null;
    if (!coords || coords.length < 2) continue;
    const lng = typeof coords[0] === 'number' && Number.isFinite(coords[0]) ? coords[0] : null;
    const lat = typeof coords[1] === 'number' && Number.isFinite(coords[1]) ? coords[1] : null;
    if (lat === null || lng === null) continue;
    const p = f.properties;
    const level = typeof p?.LEVEL === 'number' && Number.isFinite(p.LEVEL) ? p.LEVEL : null;
    const qual = typeof p?.WATER_LEVEL_QUALIFIER === 'string' ? p.WATER_LEVEL_QUALIFIER.toLowerCase() : '';
    const flagged = qual.includes('flood') || qual.includes('high') || (level !== null && level >= ECCC_HIGH_LEVEL_M);
    if (!flagged) continue;
    const stId = typeof p?.STATION_NUMBER === 'string' && p.STATION_NUMBER ? p.STATION_NUMBER : String(f.id ?? `${lat.toFixed(3)},${lng.toFixed(3)}`);
    const name = typeof p?.STATION_NAME === 'string' && p.STATION_NAME.trim() ? p.STATION_NAME.trim() : stId;
    const detail = level !== null ? `High river level (${level.toFixed(1)} m)` : 'Elevated river level';
    out.push({
      id: `eccchydro:${stId}`,
      source: 'noaaFlood',
      type: 'hazard',
      subtype: 'flood_minor',
      lat,
      lng,
      heading: null,
      street: name,
      reportedAt: now,
      expiresAt: now + 2 * 3600_000,
      reliability: 8,
      confirmations: 1,
      description: detail,
    });
  }
  return out;
}

export class EcccFloodSource implements HazardSource {
  readonly id = 'noaaFlood' as const;
  readonly tracker = new HealthTracker('noaaFlood');
  private lastAt = 0;
  private lastKey = '';
  private cache: Hazard[] = [];
  private readonly http: HttpGet;

  constructor(http: HttpGet) {
    this.http = withConditionalGet(http);
  }

  health() {
    return this.tracker.get();
  }

  async fetch(ctx: FetchContext): Promise<Hazard[]> {
    if (!inCanadaBox(ctx.bbox)) return [];
    const key = [ctx.bbox.south, ctx.bbox.west, ctx.bbox.north, ctx.bbox.east].map((v) => Math.round(v * 2)).join(',');
    if (key === this.lastKey && ctx.now - this.lastAt < ECCC_HYDRO_MIN_INTERVAL_MS) {
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
    this.tracker.attempt(ctx.now);
    try {
      const res = await this.http(ecccHydrometricUrl(ctx.bbox), { Accept: 'application/json' });
      if (res.status !== 200) {
        this.tracker.fail(ctx.now, 'degraded', `HTTP ${res.status}`, res.status);
        return this.cache.filter((h) => h.expiresAt > ctx.now);
      }
      const parsed = parseEcccHydrometric(await res.json(), ctx.now);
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
