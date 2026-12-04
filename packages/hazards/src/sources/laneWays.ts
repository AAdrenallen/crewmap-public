import { laneWaysQuery, parseLaneWays, routeLaneTiles, type LaneTile, type NavRoute, type OsmLaneWay } from '@crewmap/shared/navigation';
import type { HttpGet } from '../types';
import { OSM_HEADERS, OSM_OVERPASS_ENDPOINTS, overpassUrl } from './overpass';

/**
 * Small Overpass client for lane markings (OSM `change:lanes`, ODbL; attribution is on the map). Only the ~1 km tiles
 * around maneuvers that have lane data are fetched, a few per request, once a month; tiles persist on the phone
 * (`snapshot` / `restore`), including empty ones. Each request has a timeout, mirrors are tried in turn, and after a
 * failed round the client backs off. It never throws: without data the lane strip simply has no divider styles.
 */
export const LANE_WAYS = {
  /** Re-download a tile at most this often. */
  refreshMs: 30 * 86_400_000,
  /** Cached tiles older than this are dropped. */
  maxAgeMs: 90 * 86_400_000,
  /** Tiles kept on the phone (oldest evicted). */
  maxTiles: 400,
  /** Tiles per Overpass request. */
  tilesPerRequest: 10,
  /** Requests per route. */
  maxRequestsPerRoute: 3,
  /** Client-side timeout per request (ms); the query's own server timeout is a little shorter. */
  timeoutMs: 15_000,
  queryTimeoutS: 12,
  backoffMinMs: 5 * 60_000,
  backoffMaxMs: 6 * 3600_000,
} as const;

export type LaneWaysLimits = Record<keyof typeof LANE_WAYS, number>;

export interface LaneTileRecord {
  at: number;
  ways: OsmLaneWay[];
}

/** Resolves with the request's result, or rejects after `ms` (the request itself is left to finish). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export class LaneWaysClient {
  private tiles = new Map<string, LaneTileRecord>();
  private failures = 0;
  private retryAt = 0;
  private endpoint = 0;

  constructor(
    private readonly http: HttpGet,
    private readonly opts: { endpoints?: readonly string[]; onRequest?: () => void; limits?: LaneWaysLimits } = {},
  ) {}

  private get lim(): LaneWaysLimits {
    return this.opts.limits ?? LANE_WAYS;
  }

  private get endpoints(): readonly string[] {
    return this.opts.endpoints ?? OSM_OVERPASS_ENDPOINTS;
  }

  snapshot(): Record<string, LaneTileRecord> {
    return Object.fromEntries(this.tiles);
  }

  restore(rec: Record<string, LaneTileRecord> | null | undefined, now: number): void {
    if (!rec || typeof rec !== 'object') return;
    for (const [k, v] of Object.entries(rec)) {
      if (v && Array.isArray(v.ways) && typeof v.at === 'number' && now - v.at <= this.lim.maxAgeMs) this.tiles.set(k, v);
    }
  }

  nextAttemptAt(): number {
    return this.retryAt;
  }

  /** Ways cached for `tiles` (no network), de-duplicated across tiles. */
  cached(tiles: readonly LaneTile[], now: number): OsmLaneWay[] {
    const out = new Map<number, OsmLaneWay>();
    for (const t of tiles) {
      const rec = this.tiles.get(t.key);
      if (!rec || now - rec.at > this.lim.maxAgeMs) continue;
      for (const w of rec.ways) out.set(w.id, w);
    }
    return [...out.values()];
  }

  /** One request for `tiles` across the mirrors; true when stored. */
  private async fetchTiles(tiles: readonly LaneTile[], now: number): Promise<boolean> {
    const q = laneWaysQuery(
      tiles.map((t) => t.bbox),
      this.lim.queryTimeoutS,
    );
    for (let k = 0; k < this.endpoints.length; k++) {
      const ep = this.endpoints[(this.endpoint + k) % this.endpoints.length]!;
      try {
        this.opts.onRequest?.();
        const res = await withTimeout(this.http(overpassUrl(ep, q), OSM_HEADERS), this.lim.timeoutMs);
        if (res.status !== 200) continue;
        const ways = parseLaneWays(await withTimeout(res.json(), this.lim.timeoutMs));
        if (!ways) continue;
        this.endpoint = (this.endpoint + k) % this.endpoints.length;
        this.store(tiles, ways, now);
        return true;
      } catch {
        // next mirror
      }
    }
    return false;
  }

  /** Each way goes to every requested tile its geometry touches; tiles with no way are stored empty. */
  private store(tiles: readonly LaneTile[], ways: readonly OsmLaneWay[], now: number): void {
    for (const t of tiles) {
      const b = t.bbox;
      const mine = ways.filter((w) => {
        let s = Infinity;
        let n = -Infinity;
        let we = Infinity;
        let e = -Infinity;
        for (const p of w.geometry) {
          s = Math.min(s, p.lat);
          n = Math.max(n, p.lat);
          we = Math.min(we, p.lng);
          e = Math.max(e, p.lng);
        }
        return s <= b.north && n >= b.south && we <= b.east && e >= b.west;
      });
      this.tiles.delete(t.key);
      this.tiles.set(t.key, { at: now, ways: mine });
    }
    while (this.tiles.size > this.lim.maxTiles) {
      let oldest: string | null = null;
      let at = Infinity;
      for (const [k, v] of this.tiles) {
        if (v.at < at) {
          at = v.at;
          oldest = k;
        }
      }
      if (oldest === null) break;
      this.tiles.delete(oldest);
    }
  }

  /**
   * Lane ways for the route's lane maneuvers: fetches the tiles that are missing or due (unless backing off), then
   * returns everything cached for them. Never throws; returns whatever is cached when offline.
   */
  async forRoute(route: NavRoute, now: number): Promise<OsmLaneWay[]> {
    const tiles = routeLaneTiles(route);
    if (tiles.length === 0) return [];
    const due = tiles.filter((t) => {
      const rec = this.tiles.get(t.key);
      return !rec || now - rec.at >= this.lim.refreshMs;
    });
    if (due.length > 0 && now >= this.retryAt) {
      let ok = true;
      for (let i = 0, n = 0; i < due.length && n < this.lim.maxRequestsPerRoute; i += this.lim.tilesPerRequest, n++) {
        if (!(await this.fetchTiles(due.slice(i, i + this.lim.tilesPerRequest), now))) {
          ok = false;
          break;
        }
      }
      if (ok) {
        this.failures = 0;
        this.retryAt = 0;
      } else {
        this.failures++;
        this.retryAt = now + Math.min(this.lim.backoffMaxMs, this.lim.backoffMinMs * 2 ** (this.failures - 1));
        this.endpoint = (this.endpoint + 1) % this.endpoints.length;
      }
    }
    return this.cached(tiles, now);
  }
}
