import type { BBox } from '@crewmap/shared/geo';
import { HealthTracker } from '../health';
import { inUsBox } from '../roadWeather/nws';
import type { FetchContext, Hazard, HazardSource, HttpGet } from '../types';

/**
 * Active North American wildfires (zero-key):
 * - USA: NIFC WFIGS Interagency Perimeters ArcGIS REST (centroids only — tiny JSON payload).
 * - Canada: Natural Resources Canada CWFIS WFS `public:activefires_current`.
 */
export const NIFC_WFIGS_URL =
  'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query';
export const CWFIS_WFS_URL = 'https://cwfis.cfs.nrcan.gc.ca/geoserver/public/ows';
export const WILDFIRE_CREDIT = 'NIFC WFIGS / NRCan CWFIS';
export const WILDFIRE_MIN_INTERVAL_MS = 30 * 60_000;

export function inCanadaBox(b: BBox): boolean {
  return b.south <= 72.0 && b.north >= 41.7 && b.west <= -52.0 && b.east >= -141.0;
}

export function nifcWildfireUrl(b: BBox): string {
  const geom = `${b.west.toFixed(3)},${b.south.toFixed(3)},${b.east.toFixed(3)},${b.north.toFixed(3)}`;
  const p = new URLSearchParams({
    where: '1=1',
    geometry: geom,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: 'OBJECTID,poly_IncidentName,poly_PercentContained',
    returnCentroid: 'true',
    returnGeometry: 'false',
    f: 'json',
  });
  return `${NIFC_WFIGS_URL}?${p.toString()}`;
}

export function cwfisWildfireUrl(b: BBox): string {
  const bbox = `${b.south.toFixed(3)},${b.west.toFixed(3)},${b.north.toFixed(3)},${b.east.toFixed(3)},urn:ogc:def:crs:EPSG::4326`;
  const p = new URLSearchParams({
    service: 'WFS',
    version: '2.0.0',
    request: 'GetFeature',
    typeName: 'public:activefires_current',
    outputFormat: 'application/json',
    srsName: 'EPSG:4326',
    count: '80',
    bbox,
  });
  return `${CWFIS_WFS_URL}?${p.toString()}`;
}

export function parseNifcWildfires(body: unknown, now: number): Hazard[] {
  if (!body || typeof body !== 'object') return [];
  const features = (body as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];
  const out: Hazard[] = [];
  for (const raw of features) {
    if (!raw || typeof raw !== 'object') continue;
    const f = raw as {
      attributes?: { OBJECTID?: unknown; poly_IncidentName?: unknown; poly_PercentContained?: unknown };
      centroid?: { x?: unknown; y?: unknown };
    };
    const lng = typeof f.centroid?.x === 'number' && Number.isFinite(f.centroid.x) ? f.centroid.x : null;
    const lat = typeof f.centroid?.y === 'number' && Number.isFinite(f.centroid.y) ? f.centroid.y : null;
    if (lat === null || lng === null) continue;
    const oid = f.attributes?.OBJECTID ?? `${lat.toFixed(3)},${lng.toFixed(3)}`;
    const name = typeof f.attributes?.poly_IncidentName === 'string' && f.attributes.poly_IncidentName.trim()
      ? f.attributes.poly_IncidentName.trim()
      : 'Wildfire';
    const pct = typeof f.attributes?.poly_PercentContained === 'number' ? `${Math.round(f.attributes.poly_PercentContained)}% contained` : null;
    out.push({
      id: `wildfire:nifc:${String(oid)}`,
      source: 'wildfire',
      type: 'hazard',
      subtype: 'wildfire',
      lat,
      lng,
      heading: null,
      street: name,
      reportedAt: now,
      expiresAt: now + 3 * 3600_000,
      reliability: 9,
      confirmations: 1,
      description: pct ? `Active wildfire (${pct})` : 'Active wildfire',
    });
  }
  return out;
}

export function parseCwfisWildfires(body: unknown, now: number): Hazard[] {
  if (!body || typeof body !== 'object') return [];
  const features = (body as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];
  const out: Hazard[] = [];
  for (const raw of features) {
    if (!raw || typeof raw !== 'object') continue;
    const f = raw as {
      id?: unknown;
      properties?: { firename?: unknown; stage_of_control?: unknown };
      geometry?: { type?: string; coordinates?: unknown };
    };
    const coords = f.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : null;
    const lng = coords && typeof coords[0] === 'number' && Number.isFinite(coords[0]) ? coords[0] : null;
    const lat = coords && typeof coords[1] === 'number' && Number.isFinite(coords[1]) ? coords[1] : null;
    if (lat === null || lng === null) continue;
    const id = typeof f.id === 'string' || typeof f.id === 'number' ? String(f.id) : `${lat.toFixed(3)},${lng.toFixed(3)}`;
    const name = typeof f.properties?.firename === 'string' && f.properties.firename.trim() ? f.properties.firename.trim() : 'Wildfire';
    const stage = typeof f.properties?.stage_of_control === 'string' ? f.properties.stage_of_control.trim() : '';
    out.push({
      id: `wildfire:cwfis:${id}`,
      source: 'wildfire',
      type: 'hazard',
      subtype: 'wildfire',
      lat,
      lng,
      heading: null,
      street: name,
      reportedAt: now,
      expiresAt: now + 3 * 3600_000,
      reliability: 9,
      confirmations: 1,
      description: stage ? `Active wildfire (${stage})` : 'Active wildfire',
    });
  }
  return out;
}

export class WildfireSource implements HazardSource {
  readonly id = 'wildfire' as const;
  readonly tracker = new HealthTracker('wildfire');
  private lastAt = 0;
  private lastKey = '';
  private cache: Hazard[] = [];

  constructor(private readonly http: HttpGet) {}

  health() {
    return this.tracker.get();
  }

  async fetch(ctx: FetchContext): Promise<Hazard[]> {
    const wantUs = inUsBox(ctx.bbox);
    const wantCa = inCanadaBox(ctx.bbox);
    if (!wantUs && !wantCa) return [];
    const key = [ctx.bbox.south, ctx.bbox.west, ctx.bbox.north, ctx.bbox.east].map((v) => Math.round(v)).join(',');
    if (key === this.lastKey && ctx.now - this.lastAt < WILDFIRE_MIN_INTERVAL_MS) {
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
    this.tracker.attempt(ctx.now);
    try {
      const tasks: Promise<Hazard[]>[] = [];
      if (wantUs) {
        tasks.push(
          this.http(nifcWildfireUrl(ctx.bbox), { Accept: 'application/json' }).then(async (r) => {
            if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
            return parseNifcWildfires(await r.json(), ctx.now);
          }),
        );
      }
      if (wantCa) {
        tasks.push(
          this.http(cwfisWildfireUrl(ctx.bbox), { Accept: 'application/json' }).then(async (r) => {
            if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
            return parseCwfisWildfires(await r.json(), ctx.now);
          }),
        );
      }
      const results = (await Promise.all(tasks)).flat();
      this.cache = results;
      this.lastAt = ctx.now;
      this.lastKey = key;
      this.tracker.ok(ctx.now);
      return results;
    } catch (e) {
      this.tracker.fail(ctx.now, 'degraded', `network: ${(e as Error).message}`);
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
  }
}
