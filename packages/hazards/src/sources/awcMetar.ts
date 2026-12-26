import type { BBox } from '@crewmap/shared/geo';
import { HealthTracker } from '../health';
import type { FetchContext, Hazard, HazardSource, HttpGet } from '../types';

/**
 * Aviation Weather Center (NOAA / AWC) live METAR observations (zero-key, North America).
 * Only surfaces severe driving-weather hazards: dense fog (< 1.5 SM), freezing rain/drizzle, or high crosswind gusts (>= 40 kt).
 */
export const AWC_METAR_URL = 'https://aviationweather.gov/api/data/metar';
export const AWC_MIN_INTERVAL_MS = 15 * 60_000;

export function inNorthAmericaBox(b: BBox): boolean {
  return b.south <= 72.0 && b.north >= 24.0 && b.west <= -52.0 && b.east >= -170.0;
}

export function awcMetarUrl(b: BBox): string {
  const f = (n: number) => n.toFixed(3);
  return `${AWC_METAR_URL}?bbox=${f(b.south)},${f(b.west)},${f(b.north)},${f(b.east)}&format=json`;
}

function parseVisibSm(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const clean = v.replace('+', '').trim();
    const frac = /^(\d+)\s+(\d+)\/(\d+)$/.exec(clean) ?? /^()(\d+)\/(\d+)$/.exec(clean);
    if (frac) {
      const den = Number(frac[3]);
      if (den > 0) return (frac[1] ? Number(frac[1]) : 0) + Number(frac[2]) / den;
    }
    const n = Number(clean);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function parseAwcMetars(body: unknown, now: number): Hazard[] {
  if (!Array.isArray(body)) return [];
  const out: Hazard[] = [];
  for (const raw of body) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as {
      icaoId?: unknown;
      lat?: unknown;
      lon?: unknown;
      name?: unknown;
      visib?: unknown;
      wgst?: unknown;
      wxString?: unknown;
      obsTime?: unknown;
    };
    const id = typeof m.icaoId === 'string' && m.icaoId ? m.icaoId : null;
    const lat = typeof m.lat === 'number' && Number.isFinite(m.lat) ? m.lat : null;
    const lng = typeof m.lon === 'number' && Number.isFinite(m.lon) ? m.lon : null;
    if (!id || lat === null || lng === null) continue;

    const wx = typeof m.wxString === 'string' ? m.wxString : '';
    const visib = parseVisibSm(m.visib);
    const gustKt = typeof m.wgst === 'number' && Number.isFinite(m.wgst) ? m.wgst : 0;

    let subtype: string | null = null;
    let desc: string | null = null;
    if (/FZRA|FZDZ|PL|IC/.test(wx)) {
      subtype = 'freezing_rain';
      desc = `Freezing precipitation (${wx.trim()})`;
    } else if (visib !== null && visib >= 0 && visib < 1.5) {
      subtype = 'dense_fog';
      desc = `Low visibility (${visib} mi)`;
    } else if (gustKt >= 40) {
      subtype = 'high_wind';
      desc = `High wind gusts (${Math.round(gustKt * 1.852)} km/h)`;
    }
    if (!subtype) continue;

    const obsAt = typeof m.obsTime === 'number' && Number.isFinite(m.obsTime) ? m.obsTime * 1000 : now;
    const street = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id;
    out.push({
      id: `awc:${id}:${subtype}`,
      source: 'awc',
      type: 'hazard',
      subtype,
      lat,
      lng,
      heading: null,
      street,
      reportedAt: obsAt,
      expiresAt: now + 60 * 60_000,
      reliability: 9,
      confirmations: 1,
      ...(desc ? { description: desc } : {}),
    });
  }
  return out;
}

export class AwcMetarSource implements HazardSource {
  readonly id = 'awc' as const;
  readonly tracker = new HealthTracker('awc');
  private lastAt = 0;
  private lastKey = '';
  private cache: Hazard[] = [];

  constructor(private readonly http: HttpGet) {}

  health() {
    return this.tracker.get();
  }

  async fetch(ctx: FetchContext): Promise<Hazard[]> {
    if (!inNorthAmericaBox(ctx.bbox)) return [];
    const key = [ctx.bbox.south, ctx.bbox.west, ctx.bbox.north, ctx.bbox.east].map((v) => Math.round(v * 2)).join(',');
    if (key === this.lastKey && ctx.now - this.lastAt < AWC_MIN_INTERVAL_MS) {
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
    this.tracker.attempt(ctx.now);
    try {
      const res = await this.http(awcMetarUrl(ctx.bbox), {
        Accept: 'application/json',
        'User-Agent': 'CrewMap/1.0 (private P2P navigation)',
      });
      if (res.status === 204) {
        this.cache = [];
        this.lastAt = ctx.now;
        this.lastKey = key;
        this.tracker.ok(ctx.now);
        return [];
      }
      if (res.status !== 200) {
        this.tracker.fail(ctx.now, 'degraded', `HTTP ${res.status}`, res.status);
        return this.cache.filter((h) => h.expiresAt > ctx.now);
      }
      const parsed = parseAwcMetars(await res.json(), ctx.now);
      this.cache = parsed;
      this.lastAt = ctx.now;
      this.lastKey = key;
      this.tracker.ok(ctx.now);
      return parsed;
    } catch (e) {
      this.tracker.fail(ctx.now, 'degraded', `network: ${(e as Error).message}`);
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
  }
}
