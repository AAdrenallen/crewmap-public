import { z } from 'zod';
import { haversineM, type LatLng } from '@crewmap/shared/geo';
import type { HttpGet } from '../types';
import { CachedFeed, FeedError } from './cachedFeed';

/**
 * BIXI Montréal live stations (D158): the public GBFS 2.2 feed linked from bixi.com/en/open-data, no key. Fetched only
 * while someone has the BIXI list open. Both files cover the whole network, so the request does not say where the user is.
 */
const GBFS = 'https://gbfs.velobixi.com/gbfs/2-2/en';
export const BIXI_INFO_URL = `${GBFS}/station_information.json`;
export const BIXI_STATUS_URL = `${GBFS}/station_status.json`;
export const BIXI_CREDIT = 'BIXI Montréal';

export const BIXI = {
  infoRefreshMs: 86_400_000,
  /** The feed allows 10 s; once a minute is plenty for a list. */
  statusRefreshMs: 60_000,
  retryMs: 30_000,
  /** Bike counts older than this are not shown. */
  statusMaxAgeMs: 5 * 60_000,
  radiusM: 3000,
  maxRows: 8,
} as const;

export interface BixiStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

export interface BixiStatus {
  /** All bikes, electric ones included. */
  bikes: number;
  ebikes: number;
  docks: number;
}

export interface BixiCounts {
  /** When BIXI last updated the feed (epoch ms). */
  at: number;
  stations: Record<string, BixiStatus>;
}

const List = z.object({ last_updated: z.number().optional(), data: z.object({ stations: z.array(z.unknown()) }) });
const Info = z.object({ station_id: z.string(), name: z.string(), lat: z.number(), lon: z.number() });
const flag = z.union([z.boolean(), z.number()]);
const Status = z.object({
  station_id: z.string(),
  num_bikes_available: z.number(),
  num_ebikes_available: z.number().nullish(),
  num_docks_available: z.number().nullish(),
  is_installed: flag,
  is_renting: flag,
  is_returning: flag,
});

export function parseBixiInfo(raw: unknown): BixiStation[] | null {
  const l = List.safeParse(raw);
  if (!l.success) return null;
  return l.data.data.stations.flatMap((s) => {
    const p = Info.safeParse(s);
    return p.success ? [{ id: p.data.station_id, name: p.data.name.trim(), lat: p.data.lat, lng: p.data.lon }] : [];
  });
}

/** Counts per station in service. A station that does not rent has no bikes to offer, one that takes none back no docks. */
export function parseBixiStatus(raw: unknown): BixiCounts | null {
  const l = List.safeParse(raw);
  if (!l.success || l.data.last_updated === undefined) return null;
  const out: Record<string, BixiStatus> = {};
  for (const s of l.data.data.stations) {
    const p = Status.safeParse(s);
    if (!p.success || !p.data.is_installed || (!p.data.is_renting && !p.data.is_returning)) continue;
    const v = p.data;
    out[v.station_id] = {
      bikes: v.is_renting ? v.num_bikes_available : 0,
      ebikes: v.is_renting ? (v.num_ebikes_available ?? 0) : 0,
      docks: v.is_returning ? (v.num_docks_available ?? 0) : 0,
    };
  }
  return { at: l.data.last_updated * 1000, stations: out };
}

/** Counts young enough to show; a clock a little behind the feed is fine. */
export const bixiFresh = (c: BixiCounts, now: number): boolean => Math.abs(now - c.at) <= BIXI.statusMaxAgeMs;

export interface BixiHit {
  station: BixiStation;
  status: BixiStatus;
  distanceM: number;
}

export function nearestBixi(stations: readonly BixiStation[], status: Readonly<Record<string, BixiStatus>>, at: LatLng): BixiHit[] {
  const hits: BixiHit[] = [];
  for (const station of stations) {
    const st = status[station.id];
    const distanceM = haversineM(at, station);
    if (st && distanceM <= BIXI.radiusM) hits.push({ station, status: st, distanceM });
  }
  return hits.sort((a, b) => a.distanceM - b.distanceM).slice(0, BIXI.maxRows);
}

export function bixiInfoFeed(http: HttpGet, onRequest?: () => void): CachedFeed<BixiStation[]> {
  return new CachedFeed<BixiStation[]>(
    {
      id: 'bixi',
      refreshMs: BIXI.infoRefreshMs,
      retryMs: BIXI.retryMs,
      valid: Array.isArray,
      load: async (getJson) => {
        const d = parseBixiInfo(await getJson(BIXI_INFO_URL));
        if (!d || d.length === 0) throw new FeedError('shapeChanged', 'no GBFS stations');
        return d;
      },
    },
    http,
    onRequest,
  );
}

export function bixiStatusFeed(http: HttpGet, onRequest?: () => void): CachedFeed<BixiCounts> {
  return new CachedFeed<BixiCounts>(
    {
      id: 'bixi',
      refreshMs: BIXI.statusRefreshMs,
      retryMs: BIXI.retryMs,
      valid: (d) => typeof d.at === 'number' && !!d.stations,
      load: async (getJson, now) => {
        const d = parseBixiStatus(await getJson(BIXI_STATUS_URL));
        if (!d) throw new FeedError('shapeChanged', 'no GBFS status');
        if (!bixiFresh(d, now)) throw new FeedError('degraded', 'counts are not being updated');
        return d;
      },
    },
    http,
    onRequest,
  );
}
