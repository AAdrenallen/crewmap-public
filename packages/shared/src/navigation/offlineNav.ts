import type { LatLng } from '../geo';
import { GpsLossEstimator, type NavPositionSource } from './gpsLoss';
import { RouteProgress, type Fix, type ProgressState } from './progress';
import type { NavRoute } from './route';

/**
 * Offline-safe turn-by-turn (D91). The whole route (geometry, maneuvers, voice, banners, lanes) is stored when
 * navigation starts, so progress, prompts and off-route detection need no network. Only a reroute needs it.
 * When GPS drops, positions come from the navigation position source (tunnel / GPS-loss estimator, D94).
 */
export const OFFLINE_NAV = {
  /** A stored route older than this is not resumed. */
  storedMaxAgeMs: 12 * 3_600_000,
} as const;

export interface StoredRoute {
  v: 1;
  savedAt: number;
  destination: LatLng;
  route: NavRoute;
  /** Last known progress along the route, for resuming after an app restart. */
  alongM: number;
}

export function serializeStoredRoute(route: NavRoute, destination: LatLng, now: number, alongM = 0): string {
  const s: StoredRoute = { v: 1, savedAt: now, destination, route, alongM };
  return JSON.stringify(s);
}

/** Parses and validates a stored route; null when corrupt, of another version, or stale. */
export function parseStoredRoute(json: string | null | undefined, now: number, cfg = OFFLINE_NAV): StoredRoute | null {
  if (!json) return null;
  let s: StoredRoute;
  try {
    s = JSON.parse(json) as StoredRoute;
  } catch {
    return null;
  }
  const r = s?.route;
  if (s?.v !== 1 || !r || !Array.isArray(r.geometry) || !Array.isArray(r.cum) || !Array.isArray(r.steps)) return null;
  if (r.geometry.length < 2 || r.cum.length !== r.geometry.length || r.steps.length === 0) return null;
  if (!s.destination || typeof s.savedAt !== 'number' || now - s.savedAt > cfg.storedMaxAgeMs || now < s.savedAt) return null;
  return { ...s, alongM: Number.isFinite(s.alongM) ? s.alongM : 0 };
}

export type PositionQuality = 'gps' | 'dead-reckoned' | 'lost';

export interface OfflineInput {
  /** Latest real fix (the same fix again, or null, when none is new: the position source then estimates). */
  fix: Fix | null;
  now: number;
  online: boolean;
}

export interface OfflineState extends ProgressState {
  quality: PositionQuality;
  /** Offline and off the stored route: ask the UI to show/speak the "off route, continuing to stored route" prompt. Set once per episode. */
  notice: 'offRouteStored' | null;
}

export class OfflineNav {
  private readonly progress: RouteProgress;
  private readonly source: NavPositionSource;
  private last: ProgressState | null = null;
  private lastFixT: number | null = null;
  private noticed = false;

  /** `source`: pass one shared across reroutes (`setRoute`) so the last fix and IMU levels survive a route switch. */
  constructor(readonly route: NavRoute, progress?: RouteProgress, source?: NavPositionSource) {
    this.progress = progress ?? new RouteProgress(route);
    this.source = source ?? new GpsLossEstimator(route);
  }

  get estimating(): boolean {
    return this.source.estimating;
  }

  update(inp: OfflineInput): OfflineState | null {
    let pos = null;
    if (inp.fix && inp.fix.t !== this.lastFixT) {
      this.lastFixT = inp.fix.t;
      pos = this.source.onFix(inp.fix, inp.now);
    }
    // No new usable fix: estimated while GPS is lost, else the last state again (nothing new to say).
    pos ??= this.source.sample(inp.now);
    if (!pos) return this.last ? { ...this.last, speak: [], quality: 'gps', notice: null } : null;
    const quality: PositionQuality = pos.source === 'gps' ? 'gps' : pos.frozen ? 'lost' : 'dead-reckoned';
    let st = this.progress.update(pos.fix);
    if (pos.source === 'estimated') st = { ...st, estimate: { fix: pos.fix, confidence: pos.confidence, frozen: pos.frozen } };
    else if (pos.recovered) st = { ...st, recoveredT: pos.fix.t };
    this.last = st;

    let notice: OfflineState['notice'] = null;
    let shouldReroute = st.shouldReroute;
    if (st.offRoute && !inp.online) {
      shouldReroute = false;
      if (!this.noticed) {
        this.noticed = true;
        notice = 'offRouteStored';
      }
    } else if (!st.offRoute) {
      this.noticed = false;
    }
    return { ...st, shouldReroute, quality, notice };
  }
}
