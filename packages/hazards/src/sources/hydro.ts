import type { LatLng } from '@crewmap/shared/geo';
import type { HttpGet } from '../types';

/**
 * Hydro-Québec Info-pannes (D121): current power outages as points (open, no key). Two small GETs: the version, then
 * the markers file for that version (~3 KB). Fetched only while navigating, at most every 5 min; never throws.
 * Used to warn that traffic lights on the route may be dark (treat as an all-way stop).
 */
export const HYDRO = {
  base: 'https://pannes.hydroquebec.com/pannes/donnees/v3_0/',
  refreshMs: 5 * 60_000,
  timeoutMs: 10_000,
  /** Affected radius from the customer count: r = base + k·√customers, clamped (a point stands for an area). */
  radiusBaseM: 100,
  radiusK: 15,
  radiusMinM: 200,
  radiusMaxM: 2_500,
  /** Ignore outages this small (one house: not a street's signals). */
  minCustomers: 2,
} as const;

export interface Outage extends LatLng {
  customers: number;
  radiusM: number;
  /** Estimated restore time (epoch ms), null when unknown. */
  restoreAt: number | null;
}

export const outageRadiusM = (customers: number) =>
  Math.min(HYDRO.radiusMaxM, Math.max(HYDRO.radiusMinM, HYDRO.radiusBaseM + HYDRO.radiusK * Math.sqrt(Math.max(0, customers))));

/** "2026-12-05 20:15:00" in Québec local time → epoch ms (the device runs in the same zone). */
function localTime(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  return new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!).getTime();
}

/** `bismarkers{version}.json` → outages. Row: [customers, start, restore, type, "[lng, lat]", status, cause, …]. */
export function parseOutages(json: unknown): Outage[] | null {
  const rows = (json as { pannes?: unknown })?.pannes;
  if (!Array.isArray(rows)) return null;
  const out: Outage[] = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const customers = Number(r[0]);
    if (!Number.isFinite(customers) || customers < HYDRO.minCustomers) continue;
    let pt: unknown;
    try {
      pt = typeof r[4] === 'string' ? JSON.parse(r[4]) : r[4];
    } catch {
      continue;
    }
    if (!Array.isArray(pt) || typeof pt[0] !== 'number' || typeof pt[1] !== 'number') continue;
    const [lng, lat] = pt as [number, number];
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    out.push({ lat, lng, customers, radiusM: outageRadiusM(customers), restoreAt: localTime(r[2]) });
  }
  return out;
}

export class HydroOutages {
  private list: Outage[] = [];
  private at = -Infinity;
  private version = '';

  constructor(
    private readonly http: HttpGet,
    private readonly onRequest?: () => void,
  ) {}

  current(now: number): Outage[] {
    return now - this.at <= 3 * HYDRO.refreshMs ? this.list : [];
  }

  /** True when the list changed. */
  async refresh(now: number): Promise<boolean> {
    if (now - this.at < HYDRO.refreshMs) return false;
    this.at = now;
    try {
      this.onRequest?.();
      const vr = await this.http(`${HYDRO.base}bisversion.json`);
      if (vr.status !== 200) return false;
      const v = String(await vr.json()).replace(/[^0-9]/g, '');
      if (!v) return false;
      if (v === this.version) return false;
      this.onRequest?.();
      const mr = await this.http(`${HYDRO.base}bismarkers${v}.json`);
      if (mr.status !== 200) return false;
      const list = parseOutages(await mr.json());
      if (!list) return false;
      this.version = v;
      this.list = list;
      return true;
    } catch {
      return false;
    }
  }
}
