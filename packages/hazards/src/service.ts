import type { BBox } from '@crewmap/shared/geo';
import { alertCoverage, type AlertCoverage } from './fallback';
import type { HealthLogEntry } from './health';
import { DEFAULT_HAZARD_CONFIG, type HazardConfig } from './killSwitch';
import { mergeHazards, type MergedHazard } from './merge';
import type { AwcMetarSource } from './sources/awcMetar';
import type { DriveBcSource } from './sources/drivebc';
import type { MontrealSource } from './sources/montreal';
import type { NoaaFloodSource } from './sources/noaaFlood';
import type { OsmCameraSource } from './sources/osm';
import type { QuebecSource } from './sources/quebec';
import type { WazeLiveMapSource } from './sources/waze';
import type { WazePaidSource } from './sources/wazePaid';
import type { WildfireSource } from './sources/wildfires';
import type { FetchContext, Hazard, SourceHealth } from './types';

/** Official feeds refresh interval (MTMD WFS is near-real-time; Montréal is daily but cheap). */
export const OFFICIAL_REFRESH_MS = 15 * 60_000;
/** While someone drives, events are due every 5 min (per-layer intervals: qcLayerIntervalMs). */
export const OFFICIAL_REFRESH_DRIVING_MS = 5 * 60_000;

export interface HazardServiceDeps {
  paid: WazePaidSource;
  /** Waze Live Map JSON (owner decision D62, supersedes D40): throttled, kill-switchable, falls back to the paid API. */
  waze?: WazeLiveMapSource;
  quebec: QuebecSource;
  /** Ville de Montréal entraves (optional: only useful when the circle drives on the island). */
  montreal?: MontrealSource;
  /** DriveBC Open511 active events (strictly geo-gated to British Columbia). */
  drivebc?: DriveBcSource;
  /** NOAA AWC METAR severe driving weather (fog, freezing rain, high winds; North America). */
  awc?: AwcMetarSource;
  /** Active wildfires (NIFC WFIGS USA + NRCan CWFIS Canada). */
  wildfire?: WildfireSource;
  /** NOAA NWPS active river flood gauges (strictly geo-gated to USA). */
  noaaFlood?: NoaaFloodSource;
  /** OpenStreetMap fixed cameras via Overpass (cached per 0.5° cell for a week; D61). */
  osm?: OsmCameraSource;
}

/**
 * Orchestrates sources with graceful degradation: the Waze Live Map (D62; kill switch + health check, no evasion) and, when that is blocked or off,
 * the paid Waze API only if the owner enabled it and it is under its cap; Québec feeds on the chore peer; Mapbox incidents, crew reports and
 * the anonymous public network always. Shared hazards from friends' phones are mixed in via `ingestShared`.
 */
export class HazardService {
  private config: HazardConfig = { ...DEFAULT_HAZARD_CONFIG };
  private shared = new Map<string, Hazard>();
  private quebecCache: Hazard[] = [];
  private quebecAt = 0;
  readonly log: HealthLogEntry[] = [];

  constructor(private readonly d: HazardServiceDeps) {
    for (const t of [
      d.paid.tracker,
      d.quebec.tracker,
      ...(d.waze ? [d.waze.tracker] : []),
      ...(d.montreal ? [d.montreal.tracker] : []),
      ...(d.drivebc ? [d.drivebc.tracker] : []),
      ...(d.awc ? [d.awc.tracker] : []),
      ...(d.wildfire ? [d.wildfire.tracker] : []),
      ...(d.noaaFlood ? [d.noaaFlood.tracker] : []),
      ...(d.osm ? [d.osm.tracker] : []),
    ]) {
      t.onTransition((e) => {
        this.log.push(e);
        if (this.log.length > 200) this.log.shift();
      });
    }
  }

  setConfig(c: HazardConfig, _now: number): void {
    this.config = c;
  }

  getConfig(): HazardConfig {
    return { ...this.config };
  }

  health(): SourceHealth[] {
    return [
      ...(this.d.waze ? [this.d.waze.health()] : []),
      this.d.paid.health(),
      this.d.quebec.health(),
      ...(this.d.montreal ? [this.d.montreal.health()] : []),
      ...(this.d.drivebc ? [this.d.drivebc.health()] : []),
      ...(this.d.awc ? [this.d.awc.health()] : []),
      ...(this.d.wildfire ? [this.d.wildfire.health()] : []),
      ...(this.d.noaaFlood ? [this.d.noaaFlood.health()] : []),
      ...(this.d.osm ? [this.d.osm.health()] : []),
    ];
  }

  /** Police-alert coverage: while Waze is down, official feeds refresh at the driving cadence until it recovers. */
  coverage(): AlertCoverage {
    return alertCoverage(this.health());
  }

  /** Fetch the paid Waze API for the route/viewport bbox when enabled. Returns what this phone fetched, to share. */
  async fetchWaze(ctx: FetchContext): Promise<Hazard[]> {
    const live = this.d.waze;
    if (live) {
      live.setEnabled(this.config.wazeEnabled, ctx.now);
      if (this.config.wazeEnabled) {
        const got = await live.fetch(ctx);
        if (got.length > 0 || live.usable(ctx.now)) return got;
      }
    }
    if (this.config.paidEnabled && this.d.paid.enabled()) return this.d.paid.fetch(ctx);
    return [];
  }

  /** Epoch ms of the most recent live official-feed fetch (0 if never fetched). */
  get officialFetchedAt(): number {
    return this.quebecAt;
  }

  /**
   * Official feeds (MTMD + Ville de Montréal) and OSM cameras: run by the elected chore peer, at most every 15 min. A failed fetch
   * keeps the previous records, which still expire on their own TTL (feedExpiry), so nothing stale outlives 2 h.
   */
  async fetchOfficial(bbox: BBox, now: number, driving = false): Promise<Hazard[]> {
    const fast = driving || this.coverage().wazeDown;
    if (now - this.quebecAt < (fast ? OFFICIAL_REFRESH_DRIVING_MS : OFFICIAL_REFRESH_MS)) return this.quebecCache.filter((h) => h.expiresAt > now);
    this.quebecAt = now;
    const ctx: FetchContext = { bbox, now, reason: fast ? 'driving' : 'chore' };
    const [qc, mtl, bc, awc, wf, fl, osm] = await Promise.all([
      this.d.quebec.fetch(ctx).catch(() => []),
      this.d.montreal ? this.d.montreal.fetch(ctx).catch(() => []) : Promise.resolve([]),
      this.d.drivebc ? this.d.drivebc.fetch(ctx).catch(() => []) : Promise.resolve([]),
      this.d.awc ? this.d.awc.fetch(ctx).catch(() => []) : Promise.resolve([]),
      this.d.wildfire ? this.d.wildfire.fetch(ctx).catch(() => []) : Promise.resolve([]),
      this.d.noaaFlood ? this.d.noaaFlood.fetch(ctx).catch(() => []) : Promise.resolve([]),
      this.d.osm ? this.d.osm.fetch(ctx).catch(() => []) : Promise.resolve([]),
    ]);
    const keep = (src: Hazard['source'], got: Hazard[], ok: boolean) => (ok ? got : this.quebecCache.filter((h) => h.source === src && h.expiresAt > now));
    this.quebecCache = [
      ...keep('quebec', qc, this.d.quebec.health().status === 'ok' || qc.length > 0),
      ...keep('montreal', mtl, !this.d.montreal || this.d.montreal.health().status === 'ok' || mtl.length > 0),
      ...keep('drivebc', bc, !this.d.drivebc || this.d.drivebc.health().status === 'ok' || bc.length > 0),
      ...keep('awc', awc, !this.d.awc || this.d.awc.health().status === 'ok' || awc.length > 0),
      ...keep('wildfire', wf, !this.d.wildfire || this.d.wildfire.health().status === 'ok' || wf.length > 0),
      ...keep('noaaFlood', fl, !this.d.noaaFlood || this.d.noaaFlood.health().status === 'ok' || fl.length > 0),
      ...keep('osm', osm, !this.d.osm || this.d.osm.health().status === 'ok' || osm.length > 0),
    ];
    return this.quebecCache;
  }
  /** Normalised hazards received from circle members (their paid-API fetches, Québec chore results). */
  ingestShared(hs: Hazard[], now: number): void {
    for (const h of hs) if (h.expiresAt > now) this.shared.set(h.id, h);
    for (const [id, h] of this.shared) if (h.expiresAt <= now) this.shared.delete(id);
  }

  merged(local: Hazard[], now: number): MergedHazard[] {
    return mergeHazards([...local, ...this.quebecCache, ...this.shared.values()], now);
  }
}
