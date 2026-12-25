import { z } from 'zod';
import { haversineM, type LatLng } from '@crewmap/shared/geo';
import type { HttpGet } from '../types';
import { CachedFeed, FeedError } from './cachedFeed';
import { inMontrealArea } from './nearby';

/**
 * Montréal lots open to residents during snow removal (D158): "Stationnements gratuits et payants (déneigement)",
 * Ville de Montréal open data, CC BY 4.0, no key. One list per winter, each a new CKAN resource, so the newest season
 * is looked up first. The whole list is fetched and searched on the phone: the city never learns where the car is.
 */
const CKAN = 'https://donnees.montreal.ca/api/3/action';
export const SNOW_LOTS_PACKAGE_URL = `${CKAN}/package_show?id=stationnements-deneigement`;
export const snowLotsUrl = (resourceId: string) => `${CKAN}/datastore_search?resource_id=${encodeURIComponent(resourceId)}&limit=1000`;
export const SNOW_LOTS_CREDIT = 'Ville de Montréal, CC BY 4.0';

export const SNOW_LOTS = {
  /** The list changes about once a year; a new winter shows up within a week. */
  refreshMs: 7 * 86_400_000,
  retryMs: 5 * 60_000,
  radiusM: 8000,
  maxRows: 8,
} as const;

export interface SnowLot {
  id: string;
  lat: number;
  lng: number;
  spaces: number | null;
  free: boolean;
  /** Published text, French and English. Hours are shown as written, never turned into "open now". */
  nameFr: string;
  nameEn: string;
  hoursFr: string;
  hoursEn: string;
  /** Extra limits as published ("3 h maximum…", where the entrance is), empty when none. */
  noteFr: string;
  noteEn: string;
}

export interface SnowLotList {
  /** Winter the list was published for, e.g. "2025-2026". */
  season: string;
  lots: SnowLot[];
}

/** NAD83 / MTM zone 8 (EPSG:32188, metres) to WGS84; inverse transverse Mercator on GRS80. */
export function mtm8ToLatLng(x: number, y: number): LatLng {
  const a = 6378137;
  const f = 1 / 298.257222101;
  const k0 = 0.9999;
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const mu = y / k0 / (a * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu);
  const s = Math.sin(p1);
  const c = Math.cos(p1);
  const t = Math.tan(p1) ** 2;
  const c1 = ep2 * c * c;
  const n = a / Math.sqrt(1 - e2 * s * s);
  const r = (a * (1 - e2)) / (1 - e2 * s * s) ** 1.5;
  const d = (x - 304800) / (n * k0);
  const lat = p1 - ((n * Math.tan(p1)) / r) * (d ** 2 / 2 - ((5 + 3 * t + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4) / 24);
  const lng = (d - ((1 + 2 * t + c1) * d ** 3) / 6) / c;
  return { lat: (lat * 180) / Math.PI, lng: -73.5 + (lng * 180) / Math.PI };
}

const Package = z.object({
  result: z.object({
    resources: z.array(z.object({ id: z.string(), name: z.string().nullish(), datastore_active: z.boolean().nullish() })),
  }),
});

/** Resource of the newest winter that can be queried, null when none looks like a season list. */
export function newestSeason(raw: unknown): { id: string; season: string } | null {
  const p = Package.safeParse(raw);
  if (!p.success) return null;
  let best: { id: string; season: string } | null = null;
  for (const r of p.data.result.resources) {
    const m = /(20\d{2})\s*[-–]\s*(20\d{2})/.exec(r.name ?? '');
    if (!m || !r.datastore_active) continue;
    const season = `${m[1]}-${m[2]}`;
    if (!best || season > best.season) best = { id: r.id, season };
  }
  return best;
}

const cell = z.union([z.string(), z.number()]).nullish();
const Row = z.object({ ID_STA: cell, NBR_PLA: cell, X: cell, Y: cell, EMPLACEMENT: cell, LOCATION: cell, HEURES: cell, HOURS: cell, NOTE_FR: cell, NOTE_EN: cell, TYPE_PAY: cell });
const Rows = z.object({ result: z.object({ records: z.array(z.unknown()) }) });

const num = (v: string | number | null | undefined): number => (v === null || v === undefined || v === '' ? NaN : Number(String(v).replace(/\s/g, '').replace(',', '.')));
const text = (v: string | number | null | undefined): string => String(v ?? '').replace(/\s+/g, ' ').trim();
/** Drops the "Montréal (Québec) H2M 2E7" tail so the street stays readable on one line. */
const place = (v: string | number | null | undefined): string => text(v).replace(/,?\s*Montr[ée]al,?\s*\(?Qu[ée]bec\)?,?\s*H\d[A-Z]\s?\d[A-Z]\d/i, '').trim();

export function parseSnowLots(raw: unknown): SnowLot[] | null {
  const r = Rows.safeParse(raw);
  if (!r.success) return null;
  const out: SnowLot[] = [];
  for (const rec of r.data.result.records) {
    const p = Row.safeParse(rec);
    if (!p.success) continue;
    const v = p.data;
    const id = text(v.ID_STA);
    const at = mtm8ToLatLng(num(v.X), num(v.Y));
    const pay = text(v.TYPE_PAY);
    // Free or paid is the point of the list: a row that does not say is not guessed.
    if (!id || !inMontrealArea(at) || (pay !== '0' && pay !== '1')) continue;
    const spaces = num(v.NBR_PLA);
    const nameFr = place(v.EMPLACEMENT);
    const nameEn = place(v.LOCATION);
    const hoursFr = text(v.HEURES);
    const hoursEn = text(v.HOURS);
    if (!nameFr && !nameEn) continue;
    out.push({
      id,
      lat: at.lat,
      lng: at.lng,
      spaces: Number.isFinite(spaces) && spaces > 0 ? spaces : null,
      free: pay === '0',
      nameFr: nameFr || nameEn,
      nameEn: nameEn || nameFr,
      hoursFr: hoursFr || hoursEn,
      hoursEn: hoursEn || hoursFr,
      noteFr: text(v.NOTE_FR) || text(v.NOTE_EN),
      noteEn: text(v.NOTE_EN) || text(v.NOTE_FR),
    });
  }
  return out;
}

/** True when `season` ("2025-2026") is over: hours and lots change between winters, so the list is only a hint. */
export function pastWinter(season: string, now: number): boolean {
  const d = new Date(now);
  return Number(season.slice(-4)) < d.getFullYear() + (d.getMonth() >= 6 ? 1 : 0);
}

export function nearestSnowLots(lots: readonly SnowLot[], at: LatLng): { lot: SnowLot; distanceM: number }[] {
  return lots
    .map((lot) => ({ lot, distanceM: haversineM(at, lot) }))
    .filter((h) => h.distanceM <= SNOW_LOTS.radiusM)
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, SNOW_LOTS.maxRows);
}

export function snowLotsFeed(http: HttpGet, onRequest?: () => void): CachedFeed<SnowLotList> {
  return new CachedFeed<SnowLotList>(
    {
      id: 'snowLots',
      refreshMs: SNOW_LOTS.refreshMs,
      retryMs: SNOW_LOTS.retryMs,
      valid: (d) => typeof d.season === 'string' && Array.isArray(d.lots),
      load: async (getJson) => {
        const newest = newestSeason(await getJson(SNOW_LOTS_PACKAGE_URL));
        if (!newest) throw new FeedError('shapeChanged', 'no season list in the package');
        const lots = parseSnowLots(await getJson(snowLotsUrl(newest.id)));
        if (!lots || lots.length === 0) throw new FeedError('shapeChanged', 'no usable lots');
        return { season: newest.season, lots };
      },
    },
    http,
    onRequest,
  );
}
