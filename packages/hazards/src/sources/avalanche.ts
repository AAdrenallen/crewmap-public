import type { BBox } from '@crewmap/shared/geo';
import type { Hazard } from '../types';

/**
 * API #7 (non-overlapping with NWS WPC/SPC #4):
 * - Mountain snowpack avalanche danger ratings — completely distinct hazard physics from storm-severity outlooks.
 * - US: Avalanche.org v2 (`api.avalanche.org/v2/public/products/map-layer`)
 * - Canada: Avalanche Canada (`avcan-services-api.prod.avalanche.ca/forecasts/{en|fr}/areas`)
 * Strictly gated to winter months (Nov–May) AND mountain corridors, cached 6 h. Zero-key.
 */
export const AVALANCHE_US_URL = 'https://api.avalanche.org/v2/public/products/map-layer';
export const avalancheCanadaUrl = (lang: 'en' | 'fr' = 'en') =>
  `https://avcan-services-api.prod.avalanche.ca/forecasts/${lang}/areas`;
export const AVALANCHE_CACHE_MS = 6 * 3600_000;

/** Mountain pass regions: Western NA (Rockies/Cascades/Sierra/Wasatch/Coast) + Eastern NA (Chic-Chocs/Gaspé/Adirondacks/White Mtns). */
const MOUNTAIN_BOXES: readonly BBox[] = [
  { south: 33.0, north: 61.5, west: -135.0, east: -103.5 },
  { south: 43.0, north: 50.0, west: -75.0, east: -64.0 },
];

export function isAvalancheSeason(nowMs: number): boolean {
  const m = new Date(nowMs).getUTCMonth(); // 0 = Jan, 10 = Nov, 4 = May
  return m >= 10 || m <= 4;
}

export function inAvalancheRegion(b: BBox): boolean {
  return MOUNTAIN_BOXES.some(
    (m) => b.north >= m.south && b.south <= m.north && b.east >= m.west && b.west <= m.east,
  );
}

export function shouldFetchAvalanche(b: BBox, nowMs: number): boolean {
  return isAvalancheSeason(nowMs) && inAvalancheRegion(b);
}

function centerOfGeom(geometry: unknown): [number, number] | null {
  if (!geometry || typeof geometry !== 'object') return null;
  const g = geometry as { coordinates?: unknown };
  const unwrap = (v: unknown): [number, number] | null => {
    if (!Array.isArray(v) || v.length === 0) return null;
    if (typeof v[0] === 'number' && typeof v[1] === 'number' && Number.isFinite(v[0]) && Number.isFinite(v[1])) {
      return [v[0], v[1]];
    }
    return unwrap(v[0]);
  };
  return unwrap(g.coordinates);
}

export interface AvalancheForecast {
  id: string;
  region: string;
  danger: 'considerable' | 'high' | 'extreme';
  lat: number;
  lng: number;
  advice?: string;
}

/** Parses Avalanche.org v2 map-layer GeoJSON; keeps Considerable/High/Extreme regions only. */
export function parseAvalancheUs(body: unknown, now: number): Hazard[] {
  if (!body || typeof body !== 'object') return [];
  const features = (body as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];
  const out: Hazard[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i] as { id?: unknown; properties?: Record<string, unknown>; geometry?: unknown };
    const p = f?.properties ?? {};
    const dangerNum = typeof p.danger_level === 'number' ? p.danger_level : -1;
    const dangerStr = typeof p.danger === 'string' ? p.danger.toLowerCase() : '';
    const high = dangerNum >= 3 || dangerStr === 'considerable' || dangerStr === 'high' || dangerStr === 'extreme';
    if (!high) continue;
    const pt = centerOfGeom(f.geometry);
    if (!pt) continue;
    const [lng, lat] = pt;
    const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Avalanche zone';
    const label = dangerStr ? `${dangerStr[0]!.toUpperCase()}${dangerStr.slice(1)}` : `Level ${dangerNum}`;
    out.push({
      id: `avalanche-us:${String(f.id ?? i)}`,
      source: 'awc',
      type: 'hazard',
      subtype: `avalanche_${dangerStr || dangerNum}`,
      lat,
      lng,
      heading: null,
      street: name,
      reportedAt: now,
      expiresAt: now + AVALANCHE_CACHE_MS,
      reliability: 9,
      confirmations: 1,
      description: `Avalanche danger: ${label}`,
    });
  }
  return out;
}

/** Parses Avalanche Canada forecast areas JSON; keeps Considerable/High/Extreme regions only. */
export function parseAvalancheCanada(body: unknown, now: number): Hazard[] {
  const list = Array.isArray(body) ? body : (body as { features?: unknown[] } | null)?.features;
  if (!Array.isArray(list)) return [];
  const out: Hazard[] = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i] as { id?: unknown; properties?: Record<string, unknown>; geometry?: unknown };
    const p = f?.properties ?? (f as unknown as Record<string, unknown>);
    const rating = String(p.dangerRating ?? p.danger_rating ?? p.rating ?? '').toLowerCase();
    if (!rating.includes('considerable') && !rating.includes('high') && !rating.includes('extreme') && !rating.includes('marqué') && !rating.includes('élevé') && !rating.includes('extrême')) {
      continue;
    }
    const pt = centerOfGeom(f.geometry);
    if (!pt) continue;
    const [lng, lat] = pt;
    const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Avalanche zone';
    out.push({
      id: `avalanche-ca:${String(f.id ?? p.id ?? i)}`,
      source: 'awc',
      type: 'hazard',
      subtype: 'avalanche_ca',
      lat,
      lng,
      heading: null,
      street: name,
      reportedAt: now,
      expiresAt: now + AVALANCHE_CACHE_MS,
      reliability: 9,
      confirmations: 1,
      description: `Avalanche: ${String(p.dangerRating ?? p.danger_rating ?? rating)}`,
    });
  }
  return out;
}
