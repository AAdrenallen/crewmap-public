import { parseRoadFeatures, roadFeaturesQuery, type NavRoute, type RoadFeature } from '@crewmap/shared/navigation';
import type { HttpGet } from '../types';
import { withTimeout } from './laneWays';
import { OSM_HEADERS, OSM_OVERPASS_ENDPOINTS, overpassUrl } from './overpass';

/**
 * Overpass client for road warnings (D83, OSM ODbL): ONE query per route corridor (bumps, toll booths, level
 * crossings), answer cached on the phone per route fingerprint (empty answers too), mirrors tried in turn, backoff
 * after a failed round. Never throws: without data only the geometry-based warnings (curves, limit drops) remain.
 */
export const ROAD_FEATURES = {
  /** Re-download a route's corridor at most this often. */
  refreshMs: 30 * 86_400_000,
  /** Cached corridors older than this are dropped. */
  maxAgeMs: 90 * 86_400_000,
  /** Corridors kept (oldest evicted). */
  maxRoutes: 30,
  timeoutMs: 15_000,
  queryTimeoutS: 12,
  backoffMinMs: 5 * 60_000,
  backoffMaxMs: 6 * 3600_000,
  /** Bump when the query gains a kind: older cached answers lack it and are dropped (2: wildlife D120, 3: traffic signals D121). */
  schema: 3,
} as const;

export interface RoadFeaturesRecord {
  at: number;
  v?: number;
  features: RoadFeature[];
}

/** Same route geometry → same key, so a re-opened or re-ranked identical route reuses the answer. */
export function routeFingerprint(route: Pick<NavRoute, 'geometry' | 'cum'>): string {
  const g = route.geometry;
  const a = g[0]!;
  const b = g[g.length - 1]!;
  const mid = g[g.length >> 1]!;
  const f = (n: number) => n.toFixed(4);
  return [g.length, Math.round(route.cum[route.cum.length - 1] ?? 0), f(a.lat), f(a.lng), f(mid.lat), f(mid.lng), f(b.lat), f(b.lng)].join(':');
}

/** Cache key of one corridor segment; the first segment (fromM 0) keeps the plain fingerprint. */
export function segmentKey(route: Pick<NavRoute, 'geometry' | 'cum'>, fromM: number): string {
  return fromM > 0 ? `${routeFingerprint(route)}@${Math.round(fromM)}` : routeFingerprint(route);
}

export class RoadFeaturesClient {
  private routes = new Map<string, RoadFeaturesRecord>();
  private failures = 0;
  private retryAt = 0;
  private endpoint = 0;

  constructor(
    private readonly http: HttpGet,
    private readonly opts: { endpoints?: readonly string[]; onRequest?: () => void } = {},
  ) {}

  private get endpoints(): readonly string[] {
    return this.opts.endpoints ?? OSM_OVERPASS_ENDPOINTS;
  }

  snapshot(): Record<string, RoadFeaturesRecord> {
    return Object.fromEntries(this.routes);
  }

  restore(rec: Record<string, RoadFeaturesRecord> | null | undefined, now: number): void {
    if (!rec || typeof rec !== 'object') return;
    for (const [k, v] of Object.entries(rec)) {
      if (v && v.v === ROAD_FEATURES.schema && Array.isArray(v.features) && typeof v.at === 'number' && now - v.at <= ROAD_FEATURES.maxAgeMs) this.routes.set(k, v);
    }
  }

  cached(route: Pick<NavRoute, 'geometry' | 'cum'>, now: number, fromM = 0): RoadFeature[] {
    const rec = this.routes.get(segmentKey(route, fromM));
    return rec && now - rec.at <= ROAD_FEATURES.maxAgeMs ? rec.features : [];
  }

  /** Features along the route: cached when fresh, else one request (unless backing off). Never throws. */
  async forRoute(route: Pick<NavRoute, 'geometry' | 'cum'>, now: number, fromM = 0): Promise<RoadFeature[]> {
    if (route.geometry.length < 2) return [];
    const key = segmentKey(route, fromM);
    const rec = this.routes.get(key);
    if (rec && now - rec.at < ROAD_FEATURES.refreshMs) return rec.features;
    if (now < this.retryAt) return this.cached(route, now, fromM);
    const q = roadFeaturesQuery(route, ROAD_FEATURES.queryTimeoutS, fromM);
    for (let k = 0; k < this.endpoints.length; k++) {
      const ep = this.endpoints[(this.endpoint + k) % this.endpoints.length]!;
      try {
        this.opts.onRequest?.();
        const res = await withTimeout(this.http(overpassUrl(ep, q), OSM_HEADERS), ROAD_FEATURES.timeoutMs);
        if (res.status !== 200) continue;
        const features = parseRoadFeatures(await withTimeout(res.json(), ROAD_FEATURES.timeoutMs));
        if (!features) continue;
        this.endpoint = (this.endpoint + k) % this.endpoints.length;
        this.failures = 0;
        this.retryAt = 0;
        this.routes.delete(key);
        this.routes.set(key, { at: now, v: ROAD_FEATURES.schema, features });
        while (this.routes.size > ROAD_FEATURES.maxRoutes) this.routes.delete(this.routes.keys().next().value as string);
        return features;
      } catch {
        // next mirror
      }
    }
    this.failures++;
    this.retryAt = now + Math.min(ROAD_FEATURES.backoffMaxMs, ROAD_FEATURES.backoffMinMs * 2 ** (this.failures - 1));
    this.endpoint = (this.endpoint + 1) % this.endpoints.length;
    return this.cached(route, now, fromM);
  }
}
