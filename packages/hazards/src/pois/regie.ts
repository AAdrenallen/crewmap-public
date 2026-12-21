import { z } from 'zod';
import type { BBox } from '@crewmap/shared/geo';
import { HealthTracker } from '../health';
import type { HttpGet } from '../types';
import type { FuelGrade, FuelPrice, Poi } from './types';

/**
 * Régie essence Québec (D64): the Régie de l'énergie's official station-level pump prices. Since 2026-04-01 every
 * Québec retailer must report each regular / super / diesel price change to the Régie (Loi sur les produits
 * pétroliers, art. 67.1), and the Régie publishes all ~2 500 stations as one GeoJSON file that its public map reads
 * (CORS open, ETag, regenerated every few minutes). No licence text is published; the Régie said third parties may
 * reuse the downloadable data. Fetched on the chore peer with a conditional GET, cached on the phone, shared with the
 * crew as a small subset around them. Records carry no per-station change time: the age shown is the feed's
 * `generated_at` ("as of").
 */
export const REGIE_URL = 'https://regieessencequebec.ca/stations.geojson.gz';
export const REGIE_ATTRIBUTION = 'Régie de l’énergie du Québec — Régie essence Québec';
/** Poll interval while someone drives or has the map open (the file is ~130 kB gzipped; a 304 costs ~nothing). */
export const REGIE_REFRESH_MS = 10 * 60_000;
/** Prices older than this are not shown. */
export const REGIE_MAX_AGE_MS = 48 * 3600_000;

const GRADE: Record<string, FuelGrade> = {
  'Régulier': 'regular',
  Regulier: 'regular',
  Ordinaire: 'regular',
  Regular: 'regular',
  'Sans plomb': 'regular',
  Super: 'premium',
  'Suprême': 'premium',
  Supreme: 'premium',
  Premium: 'premium',
  Diesel: 'diesel',
  'Diésel': 'diesel',
};

const PriceRow = z.object({
  GasType: z.string().nullish(),
  FuelType: z.string().nullish(),
  Price: z.union([z.string(), z.number()]).nullish(),
  IsAvailable: z.boolean().nullish(),
});
const Feature = z.object({
  geometry: z.object({ type: z.literal('Point'), coordinates: z.array(z.number()).min(2) }),
  properties: z.object({
    Name: z.string().nullish(),
    brand: z.string().nullish(),
    Brand: z.string().nullish(),
    Status: z.string().nullish(),
    Address: z.string().nullish(),
    PostalCode: z.string().nullish(),
    Prices: z.array(PriceRow).nullish(),
    Fuels: z.array(PriceRow).nullish(),
  }),
});
const FC = z.object({
  type: z.literal('FeatureCollection'),
  metadata: z.object({ generated_at: z.string() }).partial().optional(),
  features: z.array(z.unknown()),
});

/** "166.4¢" / 166.4 / "1,664 $" → 1664 tenths of a cent; null for junk or implausible values. */
export function parseCents(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v <= 0) return null;
    const c10 = v < 10 ? Math.round(v * 1000) : Math.round(v * 10);
    return c10 >= 500 && c10 <= 5000 ? c10 : null;
  }
  const clean = v.replace(/\s/g, '');
  const dollar = /^\$?(\d)[.,](\d{2,3})\$?$/.exec(clean);
  if (dollar) {
    const frac = dollar[2]!.length === 2 ? Number(dollar[2]) * 10 : Number(dollar[2]);
    const c10 = Number(dollar[1]) * 1000 + frac;
    return c10 >= 500 && c10 <= 5000 ? c10 : null;
  }
  const m = /(\d{2,3})(?:[.,](\d))?/.exec(clean);
  if (!m) return null;
  const c10 = Number(m[1]) * 10 + Number(m[2] ?? 0);
  return c10 >= 500 && c10 <= 5000 ? c10 : null;
}

const CLOSED_RE = /ferm|clos|inact|hors\s+service|temporairement/i;

export function normaliseRegie(raw: unknown, fallbackAt: number): { at: number; stations: Poi[] } | null {
  const fc = FC.safeParse(raw);
  if (!fc.success) return null;
  const gen = fc.data.metadata?.generated_at ? Date.parse(fc.data.metadata.generated_at) : NaN;
  const at = Number.isFinite(gen) ? gen : fallbackAt;
  const stations: Poi[] = [];
  for (const f of fc.data.features) {
    const p = Feature.safeParse(f);
    if (!p.success) continue;
    const pr = p.data.properties;
    if (pr.Status && CLOSED_RE.test(pr.Status)) continue;
    const lng = p.data.geometry.coordinates[0]!;
    const lat = p.data.geometry.coordinates[1]!;
    const prices: Partial<Record<FuelGrade, FuelPrice>> = {};
    for (const row of pr.Prices ?? pr.Fuels ?? []) {
      const rawType = (row.GasType ?? row.FuelType)?.trim();
      const g = rawType ? GRADE[rawType] : undefined;
      const c10 = row.IsAvailable !== false ? parseCents(row.Price) : null;
      if (g && c10 !== null) prices[g] = { c10, at, source: 'regie' };
    }
    const brandRaw = (pr.brand ?? pr.Brand)?.trim();
    const key = `${(pr.PostalCode ?? '').replace(/\s/g, '')}:${lat.toFixed(4)},${lng.toFixed(4)}`;
    stations.push({
      id: `regie:${key}`,
      kind: 'fuel',
      source: 'regie',
      lat,
      lng,
      name: pr.Name?.trim() || null,
      ...(brandRaw ? { brand: brandRaw } : {}),
      ...(pr.Address?.trim() ? { address: pr.Address.trim() } : {}),
      prices,
      at,
    });
  }
  return { at, stations };
}

export interface RegieSnapshot {
  at: number;
  fetchedAt: number;
  etag: string | null;
  stations: Poi[];
}

export class RegieFuelSource {
  readonly id = 'regie' as const;
  readonly tracker = new HealthTracker('regie');
  private stations: Poi[] = [];
  private at = 0;
  private fetchedAt = 0;
  private etag: string | null = null;

  constructor(
    private readonly http: HttpGet,
    private readonly onRequest?: () => void,
    private readonly url: string = REGIE_URL,
  ) {}

  health() {
    return this.tracker.get();
  }

  /** Stations held (Diagnostics). */
  count(): number {
    return this.stations.length;
  }

  /** Time of the prices held (feed generation time), 0 if none. */
  asOf(): number {
    return this.at;
  }

  due(now: number, maxAgeMs = REGIE_REFRESH_MS): boolean {
    return now - this.fetchedAt >= maxAgeMs;
  }

  snapshot(): RegieSnapshot {
    return { at: this.at, fetchedAt: this.fetchedAt, etag: this.etag, stations: this.stations };
  }

  restore(s: RegieSnapshot | null, now: number): void {
    if (!s || !Array.isArray(s.stations) || typeof s.at !== 'number' || now - s.at > REGIE_MAX_AGE_MS) return;
    this.stations = s.stations;
    this.at = s.at;
    this.fetchedAt = s.fetchedAt ?? 0;
    this.etag = s.etag ?? null;
  }

  private triedAt = 0;

  /** Download the province file if due; returns true when new prices were stored. */
  async refresh(now: number, maxAgeMs = REGIE_REFRESH_MS): Promise<boolean> {
    if (!this.due(now, maxAgeMs) || now - this.triedAt < 60_000) return false;
    this.triedAt = now;
    this.tracker.attempt(now);
    this.onRequest?.();
    try {
      const res = await this.http(this.url, this.etag && this.stations.length ? { 'If-None-Match': this.etag } : undefined);
      if (res.status === 304) {
        this.fetchedAt = now;
        this.tracker.ok(now);
        return false;
      }
      if (res.status !== 200) {
        this.tracker.fail(now, res.status === 403 ? 'blocked' : 'degraded', `HTTP ${res.status}`, res.status);
        return false;
      }
      const got = normaliseRegie(await res.json(), now);
      if (!got || got.stations.length === 0) {
        this.tracker.fail(now, 'shapeChanged', 'not a Régie stations FeatureCollection');
        return false;
      }
      this.fetchedAt = now;
      this.stations = got.stations;
      this.at = got.at;
      this.etag = res.headers?.get('etag') ?? null;
      this.tracker.ok(now);
      return true;
    } catch (e) {
      this.tracker.fail(now, 'degraded', (e as Error).message);
      return false;
    }
  }

  /** Stations inside `b` (no network). */
  within(b: BBox, now: number): Poi[] {
    if (now - this.at > REGIE_MAX_AGE_MS) return [];
    return this.stations.filter((s) => s.lat >= b.south && s.lat <= b.north && s.lng >= b.west && s.lng <= b.east);
  }
}
