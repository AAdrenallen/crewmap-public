import { z } from 'zod';
import { haversineM, type BBox } from '@crewmap/shared/geo';
import { HealthTracker } from '../health';
import { easternClock, easternOffsetH } from '../time';
import { feedExpiry, type FetchContext, type Hazard, type HazardSource, type HazardType, type HttpGet } from '../types';

/**
 * Ville de Montréal open data "Entraves et travaux en cours" (dataset vmtl-info-travaux, CC-BY 4.0, refreshed daily),
 * read through the portal's CKAN datastore API (JSON; the CSV download refuses requests without a browser UA).
 *  - permits: one row per permit (dates, weekly schedule, reason, point).
 *  - impacts: one row per affected street segment (`id_request` → permit id), with the street impact type.
 * Only permits that obstruct a traffic lane or close the street become hazards; parking-only impacts are dropped.
 * Attribution: "Source : Ville de Montréal — Entraves et travaux en cours".
 */
export const MTL_DATASTORE = 'https://donnees.montreal.ca/api/3/action/datastore_search';
export const MTL_PERMITS_RESOURCE = 'cc41b532-f12d-40fb-9f55-eb58c9a2b12b';
export const MTL_IMPACTS_RESOURCE = 'a2bc8014-488c-495d-941b-e7ae1999d1bd';
export const MTL_ATTRIBUTION = 'Ville de Montréal, CC-BY 4.0';
/** Island of Montréal; skip the fetch when the circle's area doesn't touch it. */
export const MTL_BBOX: BBox = { south: 45.40, west: -73.98, north: 45.71, east: -73.47 };
/** Rows per page (≈ 1 900 rows exist; the API caps a page at 32 000). */
export const MTL_PAGE = 5000;
/** The portal reloads the dataset once a day (~07:00 UTC); re-download at most this often (~200 kB gzipped). */
export const MTL_REFRESH_MS = 6 * 3600_000;
/** Past this, a cached copy (failed refreshes) is too old to trust. */
export const MTL_MAX_CACHE_AGE_MS = 36 * 3600_000;

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const PERMIT_FIELDS = [
  'id',
  'currentstatus',
  'duration_start_date',
  'duration_end_date',
  'reason_category',
  'occupancy_name',
  'load_date',
  'longitude',
  'latitude',
  ...DAYS.flatMap((d) => [`duration_days_${d}_active`, `duration_days_${d}_all_day_round`, `duration_days_${d}_start_time`, `duration_days_${d}_end_time`]),
];
const IMPACT_FIELDS = ['id_request', 'streetimpacttype', 'name'];

export function mtlUrl(resource: string, fields: string[], offset = 0): string {
  return `${MTL_DATASTORE}?resource_id=${resource}&limit=${MTL_PAGE}&offset=${offset}&fields=${fields.join(',')}`;
}
export const mtlPermitsUrl = (offset = 0) => mtlUrl(MTL_PERMITS_RESOURCE, PERMIT_FIELDS, offset);
export const mtlImpactsUrl = (offset = 0) => mtlUrl(MTL_IMPACTS_RESOURCE, IMPACT_FIELDS, offset);

const Rec = z.record(z.string(), z.unknown());
const Resp = z.object({
  success: z.literal(true),
  result: z.object({ records: z.array(Rec), total: z.number().optional() }),
});

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** Street impact → hazard type; null = no effect on traffic. Unknown future values count as a lane obstruction. */
export function mtlImpactType(impact: string | null): HazardType | null {
  const s = (impact ?? '').toLowerCase();
  if (!s || s.startsWith('aucun')) return null;
  if (s.includes('barrée') || s.includes('fermée')) return 'closure';
  if (s.includes('circulation')) return 'construction';
  if (s.includes('stationnement')) return null;
  return 'construction';
}

const hm = (v: unknown): number | null => {
  const m = /^(\d{2}):(\d{2})/.exec(str(v) ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * When the permit's weekly schedule stops being active (epoch ms; Infinity = all day), or null if it isn't active at
 * `now` (Montréal local time). Handles overnight windows ("20:00 → 05:00").
 */
export function mtlActiveUntil(p: Record<string, unknown>, now: number): number | null {
  const { weekday, minutes } = easternClock(now);
  const today = DAYS[weekday]!;
  const yesterday = DAYS[(weekday + 6) % 7]!;
  const window = (d: string) => {
    if (p[`duration_days_${d}_active`] !== 't') return null;
    if (p[`duration_days_${d}_all_day_round`] === 't') return { all: true as const };
    const s = hm(p[`duration_days_${d}_start_time`]);
    const e = hm(p[`duration_days_${d}_end_time`]);
    return s === null || e === null ? { all: true as const } : { all: false as const, s, e };
  };
  const at = (endMin: number) => now + (endMin - minutes) * 60_000;
  const w = window(today);
  if (w?.all) return Infinity;
  if (w && w.s <= w.e && minutes >= w.s && minutes < w.e) return at(w.e);
  if (w && w.s > w.e && minutes >= w.s) return at(w.e + 1440);
  // Yesterday's overnight window spilling past midnight.
  const y = window(yesterday);
  if (y && !y.all && y.s > y.e && minutes < y.e) return at(y.e);
  return null;
}

export interface MtlImpact {
  type: HazardType;
  streets: string[];
}

/** Worst traffic impact per permit id (closure > lane obstruction). */
export function mtlImpacts(rows: Record<string, unknown>[]): Map<string, MtlImpact> {
  const out = new Map<string, MtlImpact>();
  for (const r of rows) {
    const id = str(r.id_request);
    const type = mtlImpactType(str(r.streetimpacttype));
    if (!id || !type) continue;
    const cur = out.get(id) ?? { type, streets: [] };
    if (type === 'closure') cur.type = 'closure';
    const name = str(r.name);
    if (name && !cur.streets.includes(name)) cur.streets.push(name);
    out.set(id, cur);
  }
  return out;
}

export function normaliseMtl(p: Record<string, unknown>, impacts: Map<string, MtlImpact>, bbox: BBox, now: number): Hazard | null {
  const id = str(p.id);
  const lat = Number(p.latitude);
  const lng = Number(p.longitude);
  if (!id || !Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0) return null;
  if (lat < bbox.south || lat > bbox.north || lng < bbox.west || lng > bbox.east) return null;
  const impact = impacts.get(id);
  if (!impact) return null;
  const status = (str(p.currentstatus) ?? '').toLowerCase();
  if (status && !status.includes('émis') && !status.includes('emis')) return null;
  const start = Date.parse(str(p.duration_start_date) ?? '');
  const end = Date.parse(str(p.duration_end_date) ?? '');
  if (Number.isFinite(end) && end <= now) return null;
  if (Number.isFinite(start) && start > now) return null;
  const until = mtlActiveUntil(p, now);
  if (until === null) return null;
  const loaded = Date.parse(str(p.load_date) ?? '');
  const endsAt = Number.isFinite(end) ? end : null;
  const expiresAt = Math.min(feedExpiry(now, endsAt), until);
  return {
    id: `montreal:${id}`,
    source: 'montreal',
    type: impact.type,
    subtype: str(p.reason_category),
    lat,
    lng,
    heading: null,
    street: str(p.occupancy_name) ?? impact.streets[0] ?? null,
    reportedAt: Number.isFinite(loaded) ? loaded : Number.isFinite(start) ? start : now,
    expiresAt,
    ...(endsAt !== null ? { endsAt } : {}),
    reliability: 9,
    confirmations: 0,
    ...(impact.streets.length ? { description: impact.streets.join(' · ') } : {}),
  };
}

export class MontrealSource implements HazardSource {
  readonly id = 'montreal' as const;
  readonly tracker = new HealthTracker('montreal');
  private cache: { at: number; permits: Record<string, unknown>[]; impacts: Map<string, MtlImpact> } | null = null;

  constructor(private readonly http: HttpGet) {}

  health() {
    return this.tracker.get();
  }

  /** All pages of one datastore resource; null on failure (already recorded in health). */
  private async all(url: (offset: number) => string, now: number): Promise<Record<string, unknown>[] | null> {
    const rows: Record<string, unknown>[] = [];
    for (let offset = 0; offset < 100_000; offset += MTL_PAGE) {
      const res = await this.http(url(offset));
      if (res.status !== 200) {
        this.tracker.fail(now, res.status === 403 || res.status === 429 ? 'blocked' : 'degraded', `HTTP ${res.status}`, res.status);
        return null;
      }
      const r = Resp.safeParse(await res.json());
      if (!r.success) {
        this.tracker.fail(now, 'shapeChanged', 'not a datastore_search result');
        return null;
      }
      rows.push(...r.data.result.records);
      const total = r.data.result.total ?? 0;
      if (r.data.result.records.length < MTL_PAGE || rows.length >= total) break;
    }
    return rows;
  }

  async fetch(ctx: FetchContext): Promise<Hazard[]> {
    const b = ctx.bbox;
    if (b.north < MTL_BBOX.south || b.south > MTL_BBOX.north || b.east < MTL_BBOX.west || b.west > MTL_BBOX.east) return [];
    if (!this.cache || ctx.now - this.cache.at >= MTL_REFRESH_MS) {
      this.tracker.attempt(ctx.now);
      try {
        const [impactRows, permits] = await Promise.all([this.all(mtlImpactsUrl, ctx.now), this.all(mtlPermitsUrl, ctx.now)]);
        if (permits && permits.length && !('latitude' in permits[0]! && 'duration_end_date' in permits[0]!)) {
          this.tracker.fail(ctx.now, 'shapeChanged', 'permit fields missing');
        } else if (impactRows && permits) {
          this.cache = { at: ctx.now, permits, impacts: mtlImpacts(impactRows) };
          this.tracker.ok(ctx.now);
        }
      } catch (e) {
        this.tracker.fail(ctx.now, 'degraded', (e as Error).message);
      }
    }
    // The dataset is daily: a cached copy is still valid for dates/schedules, re-evaluated at every call.
    if (!this.cache || ctx.now - this.cache.at > MTL_MAX_CACHE_AGE_MS) return [];
    const out: Hazard[] = [];
    for (const p of this.cache.permits) {
      const h = normaliseMtl(p, this.cache.impacts, b, ctx.now);
      if (h) out.push(h);
    }
    return out;
  }
}

/**
 * Parked-car guard (D101): the on-street parking signs within MTL_SIGN_RADIUS_M of the spot, read from the keyless
 * "Signalisation (stationnement sur rue)" CKAN datastore (all-text columns; only `q` with a latitude prefix narrows).
 * No keyless real-time snow-clearing feed exists (Planif-Neige needs a registered token), so 'clearing' and 'towing'
 * are part of the type for a future source but never produced here.
 */
export const MTL_SIGNS_RESOURCE = '7f1d4ae9-1a12-46d7-953e-6b9c18c78680';
export const MTL_SIGN_RADIUS_M = 25;
export const MTL_GUARD_TIMEOUT_MS = 8000;
export const MTL_GUARD_CACHE_MS = 30 * 60_000;
/** A restriction that starts within this is reported as 'scheduled'. */
export const MTL_GUARD_LOOKAHEAD_MS = 12 * 3600_000;
export type ParkGuardStatus = 'scheduled' | 'clearing' | 'towing' | 'restricted' | 'clear';
export interface ParkGuard {
  status: ParkGuardStatus;
  /** The sign's schedule ("08H-12H LUN AU VEN"), null when it applies at all times or the status is 'clear'. */
  window: string | null;
  /** Sign text as printed (RPA description), null when 'clear'. */
  sign: string | null;
}
export interface GuardCache {
  get(key: string): Promise<{ at: number; value: ParkGuard } | null | undefined>;
  set(key: string, v: { at: number; value: ParkGuard }): Promise<void>;
}

export function isMontrealIsland(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= MTL_BBOX.south && lat <= MTL_BBOX.north && lng >= MTL_BBOX.west && lng <= MTL_BBOX.east;
}

const MONTHS = ['JAN', 'FEV', 'MARS', 'AVR', 'MAI', 'JUIN', 'JUIL', 'AOUT', 'SEPT', 'OCT', 'NOV', 'DEC'];
const WD = ['DIM', 'LUN', 'MAR', 'MER', 'JEU', 'VEN', 'SAM'];
const MONTH_RE = MONTHS.join('|');
const WD_RE = WD.join('|');

export interface SignRule {
  window: string | null;
  /** [start, end] minutes since midnight. */
  hours: [number, number] | null;
  days: number[] | null;
  /** [month0, day] from/to, inclusive; may wrap the year. */
  dates: [[number, number], [number, number]] | null;
}

/** A "\P ..." (no parking) sign's schedule; null for any other sign or one with exceptions we can't evaluate. */
export function parseNoParkingSign(desc: string): SignRule | null {
  const raw = desc.trim();
  if (!raw.startsWith('\\P')) return null;
  const s = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  if (/EXCEPT|SAUF|PERMIS|RESERV|VIGNETTE|\bP\s*\d/.test(s.slice(2))) return null;
  const window = raw.slice(2).trim().replace(/^EN TOUT TEMPS$/i, '') || null;
  let rest = s.slice(2);
  let dates: SignRule['dates'] = null;
  const dm = new RegExp(`(\\d{1,2})\\s*(${MONTH_RE})[A-Z]*\\.?\\s*(?:AU|-|A)\\s*(\\d{1,2})\\s*(${MONTH_RE})`).exec(rest);
  if (dm) {
    dates = [[MONTHS.indexOf(dm[2]!), Number(dm[1])], [MONTHS.indexOf(dm[4]!), Number(dm[3])]];
    rest = rest.replace(dm[0], ' ');
  }
  let hours: SignRule['hours'] = null;
  const hm2 = /(\d{1,2})\s*H\s*(\d{2})?\s*(?:-|A)\s*(\d{1,2})\s*H\s*(\d{2})?/.exec(rest);
  if (hm2) {
    hours = [Number(hm2[1]) * 60 + Number(hm2[2] ?? 0), Number(hm2[3]) * 60 + Number(hm2[4] ?? 0)];
    rest = rest.replace(hm2[0], ' ');
  }
  let days: number[] | null = null;
  const range = new RegExp(`\\b(${WD_RE})\\.?\\s*(?:AU|-)\\s*(${WD_RE})\\b`).exec(rest);
  if (range) {
    days = [];
    for (let d = WD.indexOf(range[1]!); ; d = (d + 1) % 7) {
      days.push(d);
      if (d === WD.indexOf(range[2]!)) break;
    }
  } else {
    const found = [...rest.matchAll(new RegExp(`\\b(${WD_RE})\\b`, 'g'))].map((m) => WD.indexOf(m[1]!));
    if (found.length) days = found;
  }
  return { window, hours, days, dates };
}

function localParts(now: number): { weekday: number; minutes: number; month0: number; day: number } {
  const { weekday, minutes } = easternClock(now);
  const local = new Date(now - easternOffsetH(now) * 3600_000);
  return { weekday, minutes, month0: local.getUTCMonth(), day: local.getUTCDate() };
}

export function signActiveAt(r: SignRule, now: number): boolean {
  const { weekday, minutes, month0, day } = localParts(now);
  if (r.dates) {
    const v = month0 * 100 + day;
    const a = r.dates[0][0] * 100 + r.dates[0][1];
    const b = r.dates[1][0] * 100 + r.dates[1][1];
    if (a <= b ? v < a || v > b : v < a && v > b) return false;
  }
  if (r.days && !r.days.includes(weekday)) {
    // An overnight window spilling past midnight still belongs to yesterday's day.
    const y = (weekday + 6) % 7;
    return !!r.hours && r.hours[0] > r.hours[1] && minutes < r.hours[1] && r.days.includes(y);
  }
  if (!r.hours) return true;
  const [s, e] = r.hours;
  return s <= e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}

const RANK: Record<ParkGuardStatus, number> = { clear: 0, scheduled: 1, clearing: 2, towing: 3, restricted: 4 };

/** Worst status among the given sign descriptions at `now`. */
export function guardFromSigns(descs: readonly string[], now: number): ParkGuard {
  let best: ParkGuard = { status: 'clear', window: null, sign: null };
  for (const d of descs) {
    const r = parseNoParkingSign(d);
    if (!r) continue;
    let status: ParkGuardStatus = 'clear';
    if (signActiveAt(r, now)) status = 'restricted';
    else for (let t = 30 * 60_000; t <= MTL_GUARD_LOOKAHEAD_MS; t += 30 * 60_000) if (signActiveAt(r, now + t)) { status = 'scheduled'; break; }
    if (RANK[status] > RANK[best.status]) best = { status, window: r.window, sign: d.trim() };
  }
  return best;
}

export const guardCellKey = (lat: number, lng: number): string => `${(Math.round(lat / 0.0007) * 0.0007).toFixed(4)},${(Math.round(lng / 0.001) * 0.001).toFixed(4)}`;

export function mtlSignsUrl(latPrefix: number): string {
  const q = JSON.stringify({ Latitude: `${latPrefix.toFixed(4)}:*` });
  return `${MTL_DATASTORE}?resource_id=${MTL_SIGNS_RESOURCE}&limit=500&include_total=false&fields=DESCRIPTION_RPA,Latitude,Longitude&q=${encodeURIComponent(q)}`;
}

/**
 * Parking signs at a parked spot, once per park (D101). null = outside Montréal (no call made), offline, timeout or an
 * unexpected answer. Cached per ~80 m cell for 30 min when `cache` is given.
 */
export async function fetchMontrealParkGuard(
  lat: number,
  lng: number,
  http: HttpGet,
  opts: { cache?: GuardCache; now?: number; timeoutMs?: number; onRequest?: () => void } = {},
): Promise<ParkGuard | null> {
  if (!isMontrealIsland(lat, lng)) return null;
  const now = opts.now ?? Date.now();
  const key = guardCellKey(lat, lng);
  const hit = await opts.cache?.get(key).catch(() => null);
  if (hit && now - hit.at < MTL_GUARD_CACHE_MS) return hit.value;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? MTL_GUARD_TIMEOUT_MS);
  try {
    const base = Math.floor(lat * 1e4) / 1e4;
    const settled = await Promise.allSettled(
      [base - 0.0001, base, base + 0.0001].map(async (b) => {
        opts.onRequest?.();
        const res = await http(mtlSignsUrl(b), undefined, { signal: ctl.signal });
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        const r = Resp.safeParse(await res.json());
        if (!r.success) throw new Error('shape');
        return r.data.result.records;
      }),
    );
    const ok = settled.filter((s): s is PromiseFulfilledResult<z.infer<typeof Resp>['result']['records']> => s.status === 'fulfilled');
    if (ok.length === 0) return null;
    const rows = ok.map((s) => s.value);
    const near = rows
      .flat()
      .filter((r) => haversineM({ lat, lng }, { lat: Number(r.Latitude), lng: Number(r.Longitude) }) <= MTL_SIGN_RADIUS_M)
      .map((r) => str(r.DESCRIPTION_RPA))
      .filter((d): d is string => d !== null);
    const value = guardFromSigns(near, now);
    await opts.cache?.set(key, { at: now, value }).catch(() => undefined);
    return value;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
