import {
  airAt,
  aqhiFeed,
  bixiFresh,
  bixiInfoFeed,
  bixiStatusFeed,
  nearestBixi,
  nearestSnowLots,
  snowLotsFeed,
  type AirReading,
  type BixiHit,
  type BixiStation,
  type CachedFeed,
  type FeedSnapshot,
  type HttpGet,
  type SnowLotList,
  type SourceHealth,
} from '@crewmap/hazards';
import type { LatLng } from '@crewmap/shared/geo';
import { countRequest } from './apiBudget';
import { kvGet, kvSet } from './db';
import { useApp } from './store';

const KV = { lots: 'openData.snowLots', bixi: 'openData.bixiInfo', air: 'openData.aqhi' } as const;

/**
 * Keyless open data for Montréal (D158). Lots and BIXI load only when their list is opened, air quality only while
 * navigating. Every request is the same for all users; the nearest entries are picked here, on the phone.
 */
export class OpenData {
  private readonly lots: CachedFeed<SnowLotList>;
  private readonly bixi: CachedFeed<BixiStation[]>;
  private readonly bixiStatus: ReturnType<typeof bixiStatusFeed>;
  private readonly air: CachedFeed<AirReading[]>;

  constructor(http: HttpGet) {
    this.lots = snowLotsFeed(http, () => countRequest('civic'));
    this.bixi = bixiInfoFeed(http, () => countRequest('bixi'));
    this.bixiStatus = bixiStatusFeed(http, () => countRequest('bixi'));
    this.air = aqhiFeed(http, () => countRequest('eccc'));
  }

  async start(): Promise<void> {
    const now = Date.now();
    // An unreadable row must not stop the hazard service from starting.
    const read = <T,>(key: string) => kvGet<T | null>(key, null).catch(() => null);
    const [l, b, a] = await Promise.all([
      read<FeedSnapshot<SnowLotList>>(KV.lots),
      read<FeedSnapshot<BixiStation[]>>(KV.bixi),
      read<FeedSnapshot<AirReading[]>>(KV.air),
    ]);
    this.lots.restore(l, now);
    this.bixi.restore(b, now);
    this.air.restore(a, now);
  }

  health(): SourceHealth[] {
    const status = this.bixiStatus.health();
    return [this.lots.health(), status.status === 'ok' ? this.bixi.health() : status, this.air.health()];
  }

  async refreshAir(now: number): Promise<void> {
    if (await this.air.refresh(now)) void kvSet(KV.air, this.air.snapshot());
  }

  airNear(p: LatLng, now: number): AirReading | null {
    return airAt(this.air.snapshot()?.data ?? [], p, now);
  }

  async loadLots(): Promise<void> {
    if (useApp.getState().online && (await this.lots.refresh(Date.now()))) void kvSet(KV.lots, this.lots.snapshot());
  }

  /** Null when no list was ever loaded. An older winter's list stays usable: the season is shown with it. */
  lotsNear(p: LatLng): { season: string; hits: ReturnType<typeof nearestSnowLots> } | null {
    const l = this.lots.snapshot()?.data;
    return l ? { season: l.season, hits: nearestSnowLots(l.lots, p) } : null;
  }

  async loadBixi(): Promise<void> {
    if (!useApp.getState().online) return;
    const now = Date.now();
    const [info] = await Promise.all([this.bixi.refresh(now), this.bixiStatus.refresh(now)]);
    if (info) void kvSet(KV.bixi, this.bixi.snapshot());
  }

  /** Null without live counts: a station list without them would send people to empty stations. */
  bixiNear(p: LatLng, now: number): { at: number; hits: BixiHit[] } | null {
    const counts = this.bixiStatus.snapshot()?.data;
    const stations = this.bixi.snapshot()?.data;
    return counts && stations && bixiFresh(counts, now) ? { at: counts.at, hits: nearestBixi(stations, counts.stations, p) } : null;
  }
}
