import type { BBox } from '@crewmap/shared/geo';
import { HealthTracker } from '../health';
import type { FetchContext, Hazard, HazardSource, HazardType, HttpGet } from '../types';

/**
 * DriveBC Open511 active road events (https://api.open511.gov.bc.ca/events).
 * Free, zero-key public Open511 JSON API (Open Government Licence - British Columbia).
 * Strictly geo-gated: never probed unless the active viewport/route overlaps British Columbia.
 */
export const DRIVEBC_URL = 'https://api.open511.gov.bc.ca/events';
export const DRIVEBC_CREDIT = 'DriveBC Open511 (Open Government Licence – British Columbia)';
export const DRIVEBC_MIN_INTERVAL_MS = 5 * 60_000;

/** True only when `b` overlaps British Columbia (excludes Calgary/Banff AB and northern WA). */
export function inBcBox(b: BBox): boolean {
  if (b.south > 60.0 || b.west > -114.07 || b.east < -139.1) return false;
  // South border is 48.3° only over Vancouver Island (west of -122.7°); 49.0° on mainland.
  const minLat = b.west < -122.7 ? 48.3 : 49.0;
  if (b.north < minLat) return false;
  // East border follows the Rockies NW from -114.07 at 49°N to -120.0 at 54°N, then -120.0 north of 54°N.
  const midLat = Math.max(49.0, Math.min(60.0, (b.south + b.north) / 2));
  const eastBound = midLat >= 54.0 ? -120.0 : -114.07 - ((midLat - 49.0) / 5.0) * 5.93;
  return b.west <= eastBound;
}

export function driveBcUrl(b: BBox): string {
  const f = (n: number) => n.toFixed(4);
  return `${DRIVEBC_URL}?status=ACTIVE&format=json&limit=150&bbox=${f(b.west)},${f(b.south)},${f(b.east)},${f(b.north)}`;
}

function mapEventType(eventType: string, subtype: string, desc: string): HazardType {
  const t = eventType.toUpperCase();
  const s = `${subtype} ${desc}`.toLowerCase();
  if (/closed|closure/.test(s)) return 'closure';
  if (t === 'CONSTRUCTION') return 'construction';
  if (t === 'INCIDENT') return /collision|crash|accident|vehicle/.test(s) ? 'accident' : 'hazard';
  return 'hazard';
}

export function parseDriveBcEvents(body: unknown, now: number): Hazard[] {
  if (!body || typeof body !== 'object') return [];
  const events = (body as { events?: unknown[] }).events;
  if (!Array.isArray(events)) return [];
  const out: Hazard[] = [];
  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as {
      id?: unknown;
      event_type?: unknown;
      event_subtypes?: unknown[];
      headline?: unknown;
      description?: unknown;
      created?: unknown;
      updated?: unknown;
      roads?: { name?: string }[];
      geography?: { type?: string; coordinates?: unknown };
    };
    const id = typeof e.id === 'string' ? e.id : null;
    const geom = e.geography;
    if (!id || !geom || !Array.isArray(geom.coordinates)) continue;
    let lat: number | null = null;
    let lng: number | null = null;
    let line: [number, number][] | undefined;
    if (geom.type === 'Point' && geom.coordinates.length >= 2) {
      const [x, y] = geom.coordinates as [number, number];
      if (Number.isFinite(x) && Number.isFinite(y)) {
        lng = x;
        lat = y;
      }
    } else if (geom.type === 'LineString' && geom.coordinates.length >= 2) {
      const pts = (geom.coordinates as [number, number][]).filter(
        (c) => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]),
      );
      if (pts.length >= 2) {
        line = pts;
        const mid = pts[Math.floor(pts.length / 2)]!;
        lng = mid[0];
        lat = mid[1];
      }
    }
    if (lat === null || lng === null) continue;
    const eventType = typeof e.event_type === 'string' ? e.event_type : 'INCIDENT';
    const subtype = Array.isArray(e.event_subtypes) && typeof e.event_subtypes[0] === 'string' ? e.event_subtypes[0] : '';
    const desc = typeof e.description === 'string' ? e.description : typeof e.headline === 'string' ? e.headline : '';
    const reportedRaw = typeof e.updated === 'string' ? Date.parse(e.updated) : typeof e.created === 'string' ? Date.parse(e.created) : NaN;
    const reportedAt = Number.isFinite(reportedRaw) ? reportedRaw : now;
    const street = Array.isArray(e.roads) && typeof e.roads[0]?.name === 'string' ? e.roads[0].name : null;
    const type = mapEventType(eventType, subtype, desc);
    out.push({
      id: `drivebc:${id}`,
      source: 'drivebc',
      type,
      subtype: subtype || eventType,
      lat,
      lng,
      heading: null,
      street,
      reportedAt,
      expiresAt: now + (type === 'construction' ? 4 * 3600_000 : 2 * 3600_000),
      reliability: 9,
      confirmations: 1,
      ...(line ? { line } : {}),
      ...(desc ? { description: desc.slice(0, 200) } : {}),
    });
  }
  return out;
}

export class DriveBcSource implements HazardSource {
  readonly id = 'drivebc' as const;
  readonly tracker = new HealthTracker('drivebc');
  private lastAt = 0;
  private lastKey = '';
  private cache: Hazard[] = [];

  constructor(private readonly http: HttpGet) {}

  health() {
    return this.tracker.get();
  }

  async fetch(ctx: FetchContext): Promise<Hazard[]> {
    // Strictly geo-gated: never probe DriveBC unless the bbox overlaps British Columbia.
    if (!inBcBox(ctx.bbox)) return [];
    const key = [ctx.bbox.south, ctx.bbox.west, ctx.bbox.north, ctx.bbox.east].map((v) => Math.round(v * 5)).join(',');
    if (key === this.lastKey && ctx.now - this.lastAt < DRIVEBC_MIN_INTERVAL_MS) {
      return this.cache.filter((h) => h.expiresAt > ctx.now);
    }
    this.tracker.attempt(ctx.now);
    try {
      const res = await this.http(driveBcUrl(ctx.bbox), { Accept: 'application/json' });
      if (res.status !== 200) {
        this.tracker.fail(ctx.now, 'degraded', `HTTP ${res.status}`, res.status);
        return this.cache.filter((h) => h.expiresAt > ctx.now);
      }
      const parsed = parseDriveBcEvents(await res.json(), ctx.now);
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
