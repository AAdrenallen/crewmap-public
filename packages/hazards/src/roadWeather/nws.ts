import type { BBox } from '@crewmap/shared/geo';
import { HealthTracker } from '../health';
import type { HttpGet } from '../types';
import { ROAD_WEATHER, type RoadWeatherCategory } from './thresholds';
import type { Rings, WeatherAlert } from './eccc';

/**
 * US National Weather Service active alerts (https://api.weather.gov/alerts/active).
 * Free, zero-key public domain GeoJSON API (requires a User-Agent header).
 * Strictly geo-gated: never probed unless the active route/view overlaps the US.
 */
export const NWS_ALERTS_URL = 'https://api.weather.gov/alerts/active';
export const NWS_CREDIT = 'Data Source: US National Weather Service (NOAA)';

/** Piecewise US–Canada northern latitude bound for CONUS longitude `lng` (excludes MTL, TOR, OTT, VAN). */
function usNorthBound(lng: number): number {
  if (lng <= -95.0) return 49.0; // 49th parallel (excludes Vancouver 49.28)
  if (lng <= -82.5) return 48.0; // MN / Lake Superior
  if (lng <= -75.0) return 43.2; // Lake Ontario / NY–ON (excludes Toronto 43.65, Ottawa 45.42)
  if (lng <= -71.5) return 45.0; // 45th parallel NY/VT–QC (excludes Montreal 45.5, Quebec City 46.81)
  return 47.4; // Maine
}

/** True only when `b` overlaps the US (CONUS, Alaska, or Hawaii) — excludes major Canadian border cities. */
export function inUsBox(b: BBox): boolean {
  const overlaps = (s: number, n: number, w: number, e: number) =>
    b.south <= n && b.north >= s && b.west <= e && b.east >= w;
  const midLng = (b.west + b.east) / 2;
  const inConus =
    b.west <= -66.9 &&
    b.east >= -125.0 &&
    b.north >= 24.4 &&
    b.south <= usNorthBound(Math.max(-125.0, Math.min(-66.9, midLng)));
  return (
    inConus ||
    overlaps(51.2, 71.5, -170.0, -141.0) || // Alaska mainland (east border at -141° excludes Yukon)
    overlaps(54.7, 60.0, -141.0, -130.0) || // Alaska Panhandle
    overlaps(18.8, 22.3, -160.3, -154.7) // Hawaii
  );
}

export function nwsPointUrl(lat: number, lng: number): string {
  return `${NWS_ALERTS_URL}?point=${lat.toFixed(4)},${lng.toFixed(4)}`;
}

function nwsCategory(event: string): RoadWeatherCategory | null {
  const e = event.toLowerCase();
  if (/freezing rain|ice storm|freezing drizzle|sleet/.test(e)) return 'freezing';
  if (/blizzard|winter storm|snow squall|heavy snow|lake effect snow|winter weather/.test(e)) return 'snow';
  if (/dense fog|freezing fog|dust storm|blowing dust/.test(e)) return 'fog';
  if (/tornado|severe thunderstorm|flash flood|flood warning|high wind|hurricane|tropical storm|black ice|slippery/.test(e)) return 'slippery';
  return null;
}

function sanitizePolygons(rawPolys: unknown[]): Rings[] {
  const out: Rings[] = [];
  for (const poly of rawPolys) {
    if (!Array.isArray(poly)) continue;
    const rings: Rings = [];
    for (const ring of poly) {
      if (!Array.isArray(ring)) continue;
      const pts: [number, number][] = [];
      for (const pt of ring) {
        if (Array.isArray(pt) && pt.length >= 2 && typeof pt[0] === 'number' && typeof pt[1] === 'number' && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
          pts.push([pt[0], pt[1]]);
        }
      }
      if (pts.length >= 3) rings.push(pts);
    }
    if (rings.length > 0) out.push(rings);
  }
  return out;
}

function bboxOfPolygons(polys: Rings[]): BBox | null {
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const rings of polys) {
    for (const ring of rings) {
      for (const [lng, lat] of ring) {
        if (lat < south) south = lat;
        if (lat > north) north = lat;
        if (lng < west) west = lng;
        if (lng > east) east = lng;
      }
    }
  }
  return Number.isFinite(south) ? { south, north, west, east } : null;
}

export function parseNwsAlerts(body: unknown, now: number): WeatherAlert[] {
  if (!body || typeof body !== 'object') return [];
  const features = (body as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];
  const out: WeatherAlert[] = [];
  for (const raw of features) {
    if (!raw || typeof raw !== 'object') continue;
    const f = raw as { id?: unknown; properties?: Record<string, unknown>; geometry?: { type?: string; coordinates?: unknown } | null };
    const p = f.properties;
    if (!p || typeof p.event !== 'string') continue;
    const category = nwsCategory(p.event);
    if (!category) continue;
    const geom = f.geometry;
    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon') || !Array.isArray(geom.coordinates)) continue;
    const rawPolys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    const polygons = sanitizePolygons(rawPolys);
    const bbox = bboxOfPolygons(polygons);
    if (!bbox) continue;
    const issuedAt = typeof p.sent === 'string' && Number.isFinite(Date.parse(p.sent)) ? Date.parse(p.sent) : now;
    const expiresRaw = typeof p.expires === 'string' ? Date.parse(p.expires) : NaN;
    const expiresAt = Number.isFinite(expiresRaw) ? expiresRaw : now + 3 * 3600_000;
    if (expiresAt <= now) continue;
    const id = typeof p.id === 'string' ? p.id : typeof f.id === 'string' ? f.id : `${p.event}:${issuedAt}`;
    out.push({
      key: `nws:${id}`,
      category,
      nameEn: p.event,
      nameFr: p.event,
      polygons,
      bbox,
      issuedAt,
      expiresAt,
    });
  }
  return out;
}

export class NwsAlertSource {
  readonly tracker = new HealthTracker('nws');
  private cache: WeatherAlert[] = [];
  private lastAt = 0;
  private triedAt = 0;
  private lastCell = '';

  constructor(private readonly http: HttpGet, private readonly onRequest?: () => void) {}

  health() {
    return this.tracker.get();
  }

  alerts(now: number): WeatherAlert[] {
    return this.cache.filter((a) => a.expiresAt > now);
  }

  /** Fetches NWS active alerts at up to 3 sample points along `box` (clipped to US), deduped by `key`. */
  async refresh(box: BBox, now: number): Promise<boolean> {
    if (!inUsBox(box)) return false;
    const cLat = (box.south + box.north) / 2;
    const cLng = (box.west + box.east) / 2;
    const rawPts: { lat: number; lng: number }[] = [{ lat: cLat, lng: cLng }];
    if (box.north - box.south > 0.25 || box.east - box.west > 0.25) {
      rawPts.push({ lat: box.south, lng: box.west }, { lat: box.north, lng: box.east });
    }
    const pts = rawPts.filter((p) => p.lat >= 24.5 && p.lat <= 49.4 && p.lng >= -125 && p.lng <= -66.9);
    const samplePts = pts.length ? pts : [{ lat: cLat, lng: cLng }];
    const cell = samplePts.map((p) => `${Math.round(p.lat * 2)},${Math.round(p.lng * 2)}`).join('|');
    if (cell === this.lastCell && now - this.lastAt < ROAD_WEATHER.refreshMs) return false;
    if (now - this.triedAt < 2 * 60_000) return false;
    this.triedAt = now;
    this.tracker.attempt(now);
    try {
      const byKey = new Map<string, WeatherAlert>();
      let anyOk = false;
      let lastStatus = 200;
      await Promise.allSettled(
        samplePts.map(async (pt) => {
          this.onRequest?.();
          const res = await this.http(nwsPointUrl(pt.lat, pt.lng), {
            Accept: 'application/geo+json',
            'User-Agent': 'CrewMap/1.0 (private P2P navigation)',
          });
          if (res.status !== 200) {
            lastStatus = res.status;
            return;
          }
          anyOk = true;
          for (const a of parseNwsAlerts(await res.json(), now)) byKey.set(a.key, a);
        }),
      );
      if (!anyOk) {
        this.tracker.fail(now, 'degraded', `HTTP ${lastStatus}`, lastStatus);
        return false;
      }
      this.cache = [...byKey.values()];
      this.lastAt = now;
      this.lastCell = cell;
      this.tracker.ok(now);
      return true;
    } catch (e) {
      this.tracker.fail(now, 'degraded', `network: ${(e as Error).message}`);
      return false;
    }
  }
}
