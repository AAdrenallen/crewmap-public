import type { LatLng } from '@crewmap/shared/geo';
import { OSM_HEADERS, OSM_OVERPASS_ENDPOINTS } from './osm';

/**
 * Zero-key Overpass OSM `maxspeed` fallback for posted speed limits when no Mapbox token is set or
 * Mapbox Map Matching budget is exhausted. Never called when Mapbox `matchLimits` is available.
 */
const NAMED_LIMITS_KPH: Record<string, number> = {
  'ca:urban': 50,
  'ca:rural': 80,
  'ca:motorway': 100,
  'us:urban': 40,
  'us:rural': 89,
  'us:motorway': 105,
  'us:interstate': 110,
  'fr:urban': 50,
  'fr:rural': 80,
  'fr:motorway': 130,
};

/** Parses an OSM `maxspeed` tag string (e.g. "50", "55 mph", "80 km/h", "CA:urban") into km/h, or null. */
export function parseOsmMaxspeed(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (Object.prototype.hasOwnProperty.call(NAMED_LIMITS_KPH, s)) return NAMED_LIMITS_KPH[s]!;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(mph|km\/h|kph)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const kph = m[2] === 'mph' ? Math.round(n * 1.60934) : Math.round(n);
  return kph >= 10 && kph <= 150 ? kph : null;
}

export function osmMaxspeedQuery(p: LatLng, radiusM = 30): string {
  return `[out:json][timeout:6];way(around:${Math.round(radiusM)},${p.lat.toFixed(5)},${p.lng.toFixed(5)})["highway"]["maxspeed"];out tags 3;`;
}

export function parseOsmMaxspeedResponse(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null;
  const els = (body as { elements?: { tags?: Record<string, unknown> }[] }).elements;
  if (!Array.isArray(els)) return null;
  for (const el of els) {
    const kph = parseOsmMaxspeed(el?.tags?.maxspeed);
    if (kph !== null) return kph;
  }
  return null;
}

/** One-shot Overpass speed-limit lookup (bounded by caller's 60 s throttle + LimitCache). Throws on HTTP/network errors so callers don't cache misses. */
export async function fetchOsmMaxspeed(p: LatLng): Promise<number | null> {
  const url = `${OSM_OVERPASS_ENDPOINTS[0]}?data=${encodeURIComponent(osmMaxspeedQuery(p))}`;
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 7000);
  try {
    const res = await fetch(url, { headers: OSM_HEADERS, signal: ctl.signal });
    if (!res.ok) throw new Error(`overpass HTTP ${res.status}`);
    return parseOsmMaxspeedResponse(await res.json());
  } finally {
    clearTimeout(to);
  }
}
