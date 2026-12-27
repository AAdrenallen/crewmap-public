import type { BBox } from '@crewmap/shared/geo';
import { inUsBox } from '../roadWeather/nws';
import type { Hazard } from '../types';

/**
 * API #4 (non-overlapping with Avalanche #7):
 * - NWS WPC Winter Storm Severity Index (`wpc_wssi`): macro snow/ice/blowing-snow travel disruption severity.
 * - NOAA SPC Convective Outlooks (`SPC_wx_outlks`): Day 1 tornado/hail/severe-wind risk corridors.
 * Both are zero-key, bbox-filtered GeoJSON (~5–25 KB), US-gated (`inUsBox`), 30-min refresh.
 */
export const WPC_WSSI_URL = 'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/wpc_wssi/MapServer/0/query';
export const SPC_OUTLOOK_URL = 'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/SPC_wx_outlks/FeatureServer/1/query';
export const NOAA_OUTLOOK_MIN_INTERVAL_MS = 30 * 60_000;

export function wpcWssiUrl(b: BBox): string {
  const geom = `${b.west.toFixed(3)},${b.south.toFixed(3)},${b.east.toFixed(3)},${b.north.toFixed(3)}`;
  const p = new URLSearchParams({
    where: '1=1',
    geometry: geom,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    outSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    f: 'geojson',
  });
  return `${WPC_WSSI_URL}?${p.toString()}`;
}

export function spcOutlookUrl(b: BBox): string {
  const geom = `${b.west.toFixed(3)},${b.south.toFixed(3)},${b.east.toFixed(3)},${b.north.toFixed(3)}`;
  const p = new URLSearchParams({
    where: '1=1',
    geometry: geom,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    outSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    f: 'geojson',
  });
  return `${SPC_OUTLOOK_URL}?${p.toString()}`;
}

function firstCoord(geometry: unknown): [number, number] | null {
  if (!geometry || typeof geometry !== 'object') return null;
  const g = geometry as { type?: unknown; coordinates?: unknown };
  const unwrap = (v: unknown): [number, number] | null => {
    if (!Array.isArray(v) || v.length === 0) return null;
    if (typeof v[0] === 'number' && typeof v[1] === 'number' && Number.isFinite(v[0]) && Number.isFinite(v[1])) {
      return [v[0], v[1]];
    }
    return unwrap(v[0]);
  };
  return unwrap(g.coordinates);
}

const SIGNIFICANT_WSSI = new Set(['minor', 'moderate', 'major', 'extreme']);
const SIGNIFICANT_SPC = new Set(['SLGT', 'ENH', 'MDT', 'HIGH']);

export function parseWpcWssi(body: unknown, now: number, bbox?: BBox): Hazard[] {
  if (bbox && !inUsBox(bbox)) return [];
  if (!body || typeof body !== 'object') return [];
  const features = (body as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];
  const out: Hazard[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i] as { id?: unknown; properties?: Record<string, unknown>; geometry?: unknown };
    const p = f?.properties ?? {};
    const impact = String(p.impact ?? p.IMPACT ?? p.label ?? '').trim();
    if (!SIGNIFICANT_WSSI.has(impact.toLowerCase())) continue;
    const pt = firstCoord(f.geometry);
    if (!pt) continue;
    const [lng, lat] = pt;
    out.push({
      id: `wssi:${String(f.id ?? p.OBJECTID ?? i)}`,
      source: 'awc',
      type: 'hazard',
      subtype: `winter_${impact.toLowerCase()}`,
      lat,
      lng,
      heading: null,
      street: null,
      reportedAt: now,
      expiresAt: now + 6 * 3600_000,
      reliability: 9,
      confirmations: 1,
      description: `Winter storm impact: ${impact}`,
    });
  }
  return out;
}

export function parseSpcOutlook(body: unknown, now: number, bbox?: BBox): Hazard[] {
  if (bbox && !inUsBox(bbox)) return [];
  if (!body || typeof body !== 'object') return [];
  const features = (body as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];
  const out: Hazard[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i] as { id?: unknown; properties?: Record<string, unknown>; geometry?: unknown };
    const p = f?.properties ?? {};
    const label = String(p.LABEL ?? p.label ?? '').trim().toUpperCase();
    const label2 = String(p.LABEL2 ?? p.label2 ?? '').trim();
    if (!SIGNIFICANT_SPC.has(label)) continue;
    const pt = firstCoord(f.geometry);
    if (!pt) continue;
    const [lng, lat] = pt;
    out.push({
      id: `spc:${label}:${String(f.id ?? p.OBJECTID ?? i)}`,
      source: 'awc',
      type: 'hazard',
      subtype: `convective_${label.toLowerCase()}`,
      lat,
      lng,
      heading: null,
      street: null,
      reportedAt: now,
      expiresAt: now + 6 * 3600_000,
      reliability: 9,
      confirmations: 1,
      description: `Severe storm risk: ${label2 || label}`,
    });
  }
  return out;
}
