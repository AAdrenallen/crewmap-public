import { z } from 'zod';
import { haversineM, type LatLng } from '@crewmap/shared/geo';
import type { HttpGet } from '../types';
import { CachedFeed, FeedError } from './cachedFeed';

/**
 * Air Quality Health Index forecast (D158), Environment and Climate Change Canada, MSC GeoMet, no key. Observations are
 * not published for Québec, forecasts are. Every phone sends the same request (one fixed box: Ottawa to Québec City,
 * one hour); the nearest city is picked on the phone, so the request says nothing about the user.
 */
export const AQHI_CREDIT = 'Data Source: Environment and Climate Change Canada';

export const AQHI = {
  refreshMs: 60 * 60_000,
  retryMs: 10 * 60_000,
  /** An hourly value is not shown longer than this after its hour. */
  maxAgeMs: 2 * 3600_000,
  /** The index describes a city; farther away it says nothing. */
  cityRadiusM: 40_000,
  /** Health Canada's scale: 1-3 low, 4-6 moderate, 7-10 high, above 10 very high. */
  highAt: 7,
} as const;

const HOUR = 3600_000;

export function aqhiUrl(now: number): string {
  const hour = new Date(Math.round(now / HOUR) * HOUR).toISOString().replace('.000Z', 'Z');
  return (
    'https://api.weather.gc.ca/collections/aqhi-forecasts-realtime/items?f=json&lang=en&bbox=-76.5,45,-70.8,47.2&limit=60' +
    `&forecast_datetime=${hour}&sortby=-publication_datetime&properties=location_id,publication_datetime,forecast_datetime,aqhi`
  );
}

export interface AirReading {
  lat: number;
  lng: number;
  /** 1 to 10; 11 means "10+". */
  value: number;
  /** Hour the forecast is for (epoch ms). */
  at: number;
}

const FC = z.object({ type: z.literal('FeatureCollection'), features: z.array(z.unknown()) });
const Feature = z.object({
  geometry: z.object({ coordinates: z.array(z.number()).min(2) }),
  properties: z.object({ location_id: z.string(), publication_datetime: z.string(), forecast_datetime: z.string(), aqhi: z.number() }),
});

/** Newest forecast per city; null when the document is not a feature collection. */
export function parseAqhi(raw: unknown): AirReading[] | null {
  const fc = FC.safeParse(raw);
  if (!fc.success) return null;
  const best = new Map<string, { pub: number; r: AirReading }>();
  for (const f of fc.data.features) {
    const p = Feature.safeParse(f);
    if (!p.success) continue;
    const { location_id: id, publication_datetime, forecast_datetime, aqhi } = p.data.properties;
    const pub = Date.parse(publication_datetime);
    const at = Date.parse(forecast_datetime);
    if (!Number.isFinite(pub) || !Number.isFinite(at) || aqhi < 1) continue;
    const cur = best.get(id);
    if (cur && cur.pub >= pub) continue;
    best.set(id, { pub, r: { lat: p.data.geometry.coordinates[1]!, lng: p.data.geometry.coordinates[0]!, value: Math.min(11, Math.round(aqhi)), at } });
  }
  return [...best.values()].map((b) => b.r);
}

export function airAt(readings: readonly AirReading[], p: LatLng, now: number): AirReading | null {
  let best: AirReading | null = null;
  let bestM: number = AQHI.cityRadiusM;
  for (const r of readings) {
    if (now - r.at > AQHI.maxAgeMs || r.at - now > HOUR) continue;
    const d = haversineM(p, r);
    if (d <= bestM) {
      best = r;
      bestM = d;
    }
  }
  return best;
}

export const formatAqhi = (value: number): string => (value > 10 ? '10+' : String(value));

export function aqhiFeed(http: HttpGet, onRequest?: () => void): CachedFeed<AirReading[]> {
  return new CachedFeed<AirReading[]>(
    {
      id: 'aqhi',
      refreshMs: AQHI.refreshMs,
      retryMs: AQHI.retryMs,
      valid: Array.isArray,
      load: async (getJson, now) => {
        const r = parseAqhi(await getJson(aqhiUrl(now)));
        if (!r) throw new FeedError('shapeChanged', 'not a FeatureCollection');
        if (r.length === 0) throw new FeedError('degraded', 'no forecast for this hour');
        return r;
      },
    },
    http,
    onRequest,
  );
}
