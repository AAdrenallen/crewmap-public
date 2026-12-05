import { HydroOutages, RoadFeaturesClient, ROAD_FEATURES, type Hazard, type HttpGet, type RoadFeaturesRecord } from '@crewmap/hazards';
import { RoadWarnAnnouncer, crossingBriefing, type CrossingBrief, corridorEndM, nextCorridorStartM, roadWarningsOf, deviceTzOffsetMin, type NavRoute, type RoadFeature, type RoadWarnPrefs, type RoadAhead } from '@crewmap/shared/navigation';
import { countRequest } from './apiBudget';
import { kvGet, kvSet } from './db';

const KV = 'nav.roadFeatures';

/** What the drive banner shows (spoken text is built by the navigator in the voice language). */
export type RoadWarnNotice = RoadAhead & { distanceM: number };

/** GET with a hard timeout: a hanging Overpass mirror is aborted rather than left open. */
const http: HttpGet = async (url, headers) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ROAD_FEATURES.timeoutMs);
  try {
    const res = await fetch(url, { headers: headers ?? {}, signal: ctl.signal });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: async () => JSON.parse(text) as unknown, text: async () => text };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Road warnings ahead while navigating (D83): one cached Overpass corridor query per route (bumps, tolls, level
 * crossings; counted as `overpass`), plus curves and limit drops from the route itself. Each warning is announced once.
 */
class RoadWarnings {
  private reqCount = 0;
  private readonly client = new RoadFeaturesClient(http, {
    onRequest: () => {
      this.reqCount++;
      countRequest('overpass');
    },
  });
  /** Power outages (D121): refreshed while navigating, every 5 min, only if the warning is on. */
  private readonly hydro = new HydroOutages(http, () => countRequest('hydro'));
  private hydroBusy = false;
  private loaded: Promise<void> | null = null;
  private announcer = new RoadWarnAnnouncer();
  private readonly crossingsSaid = new Set<string>();
  private route: NavRoute | null = null;
  private warnings: RoadAhead[] = [];
  private features: RoadFeature[] = [];
  private coveredToM = 0;
  private pendingFromM: number | null = null;
  readonly listeners = new Set<(n: RoadWarnNotice) => void>();

  private load(): Promise<void> {
    this.loaded ??= kvGet<Record<string, RoadFeaturesRecord> | null>(KV, null)
      .then((rec) => this.client.restore(rec, Date.now()))
      .catch(() => undefined);
    return this.loaded;
  }

  /** New navigation (`fresh`) or a reroute: warnings from the route's own geometry now, OSM features when they arrive. */
  start(route: NavRoute, fresh: boolean): void {
    if (fresh) {
      this.announcer = new RoadWarnAnnouncer();
      this.crossingsSaid.clear();
    }
    this.route = route;
    this.features = this.client.cached(route, Date.now());
    this.coveredToM = corridorEndM(route.cum[route.cum.length - 1] ?? 0);
    this.pendingFromM = null;
    this.rebuild(route);
    const before = this.reqCount;
    void this.load()
      .then(() => this.client.forRoute(route, Date.now()))
      .then(async (features) => {
        if (this.route !== route) return;
        this.features = features;
        this.rebuild(route);
        if (this.reqCount > before) await kvSet(KV, this.client.snapshot()).catch(() => undefined);
      })
      .catch(() => undefined);
  }

  /** Long route: when less than ROAD_WARN.requeryAheadM of covered route is left ahead, fetch the next segment (cached, budgeted). */
  private extend(alongM: number): void {
    const route = this.route;
    if (!route || this.pendingFromM !== null) return;
    const total = route.cum[route.cum.length - 1] ?? 0;
    const from = nextCorridorStartM(total, this.coveredToM, alongM);
    if (from === null) return;
    this.pendingFromM = from;
    void this.load()
      .then(() => this.client.forRoute(route, Date.now(), from))
      .then(async (features) => {
        if (this.route !== route) return;
        const seen = new Set(this.features.map((f) => f.id));
        this.features = [...this.features, ...features.filter((f) => !seen.has(f.id))];
        this.rebuild(route);
        this.coveredToM = corridorEndM(total, from);
        await kvSet(KV, this.client.snapshot()).catch(() => undefined);
      })
      .catch(() => undefined)
      .finally(() => {
        // A failed query leaves coveredToM, so the next fix retries (the client backs off on its own).
        if (this.route === route) this.pendingFromM = null;
      });
  }

  stop(): void {
    this.route = null;
    this.warnings = [];
    this.features = [];
  }

  /** Bridge / tunnel briefing (D102): once per trip per crossing, from the already-fetched Québec feed (0 requests). */
  crossing(alongM: number, hazards: readonly Hazard[]): CrossingBrief | null {
    const route = this.route;
    if (!route) return null;
    const events = hazards.filter((h) => h.source === 'quebec');
    const b = crossingBriefing(alongM, route, events, this.crossingsSaid);
    if (b) this.crossingsSaid.add(b.id);
    return b;
  }

  private rebuild(route: NavRoute): void {
    const now = Date.now();
    this.warnings = roadWarningsOf(route, this.features, this.hydro.current(now), now);
  }

  private outages(prefs: RoadWarnPrefs, now: number): void {
    const route = this.route;
    if (!route || prefs.signalsOut === false || this.hydroBusy) return;
    this.hydroBusy = true;
    void this.hydro
      .refresh(now)
      .then((changed) => {
        if (changed && this.route === route) this.rebuild(route);
      })
      .finally(() => {
        this.hydroBusy = false;
      });
  }

  /** Per fix: the warning to speak now, if any (the banner listeners are notified too). */
  update(alongM: number, speedMps: number, prefs: RoadWarnPrefs, now: number): RoadWarnNotice | null {
    this.extend(alongM);
    this.outages(prefs, now);
    const n = this.announcer.update(this.warnings, alongM, speedMps, prefs, now, deviceTzOffsetMin(now));
    if (n) for (const l of this.listeners) l(n);
    return n;
  }
}

export const roadWarnings = new RoadWarnings();
