import { AppState } from 'react-native';
import Constants from 'expo-constants';
import { platform } from '@crewmap/platform';
import {
  ANON,
  AnonHazardStore,
  AnonRateLimit,
  trustVerified,
  anonFilter,
  applySignedConfig,
  buildAnonReport,
  buildAnonVote,
  geohashEncode,
  geohashesAlong,
  decodeBodyText,
  withConditionalGet,
  type AnonEvent,
  AwcMetarSource,
  canonicalConfig,
  DEFAULT_HAZARD_CONFIG,
  DriveBcSource,
  hazardsFromReports,
  hazardsFromRoute,
  HazardService,
  MontrealSource,
  NoaaFloodSource,
  OsmCameraSource,
  QuebecSource,
  reportAlive,
  WazeLiveMapSource,
  WazePaidSource,
  WildfireSource,
  type FriendReport,
  type FriendReportType,
  type Hazard,
  type MergedHazard,
  type HazardConfig,
  type HttpGet,
  type OsmSnapshot,
  type SpendLedger,
} from '@crewmap/hazards';
import { b64, DEFAULT_PUBLIC_RELAYS, fromUtf8, sodium, unb64, utf8, type DeviceIdentity, type NostrEvent, type NostrFilter } from '@crewmap/p2p';
import { bboxOf, haversineM, projectOnPolyline, type BBox } from '@crewmap/shared/geo';
import { lang, t, type I18nKey } from '@crewmap/shared/i18n';
import { formatDistance } from '@crewmap/shared/units';
import { countRequest } from './apiBudget';
import { kvGet, kvSet } from './db';
import type { Crews } from './crews';
import { isMuted } from './friendPrefs';
import { notify } from './notify';
import { bubbleAlert } from './alertBubble';
import { Pois } from './pois';
import { OpenData } from './openData';
import { wiki } from './placeInfo';
import { useApp } from './store';
import { roadWeather } from './roadWeather';
import { routeWeather } from './routeWeather';
import { isCopilotPassenger } from './copilotGate';

const HTTP_TIMEOUT_MS = 12_000;
const http: HttpGet = async (url, headers) => {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: headers ?? {}, signal: ctl.signal });
    // Body read has its own hard deadline: an abort does not always reject a pending body read in RN, and a read that
    // never settles left the Régie refresh (and every later viewport refresh) stuck with no prices and no error.
    // With Content-Encoding set, OkHttp has already decompressed: read text. Otherwise read bytes and gunzip raw `.gz`.
    let cachedText: Promise<string> | null = null;
    const readText = () => {
      if (!cachedText) {
        const decoded = res.headers?.get('content-encoding') ? res.text() : res.arrayBuffer().then((buf) => decodeBodyText(new Uint8Array(buf)));
        let bodyTo: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<never>((_, reject) => {
          bodyTo = setTimeout(() => reject(new Error('body read timeout')), HTTP_TIMEOUT_MS * 2);
        });
        cachedText = Promise.race([decoded, deadline]).finally(() => {
          clearTimeout(to);
          clearTimeout(bodyTo);
        });
      }
      return cachedText;
    };
    if (res.status !== 200) clearTimeout(to);
    return {
      status: res.status,
      headers: res.headers,
      text: readText,
      json: async () => JSON.parse(await readText()) as unknown,
    };
  } catch (e) {
    clearTimeout(to);
    throw e;
  }
};
/** Official feeds go through conditional GET (ETag / Last-Modified; D44). */
const feedHttp = withConditionalGet(http);
const CELLULAR_CHORE_EVERY_MS = 10 * 60_000;
const HAZARD_SHARE_MAX_BYTES = 28_000;

/** Pack hazards under the Nostr relay payload limit (dropping verbose lines if needed so relays never reject). */
const q5 = (v: number): number => Math.round(v * 1e5) / 1e5;

/** Quantize coordinates to 5 decimals (~1.1 m) and heading to integer degrees to cut relay/cellular bytes. */
function quantizeHazard(h: Hazard): Hazard {
  return {
    ...h,
    lat: q5(h.lat),
    lng: q5(h.lng),
    heading: h.heading === null ? null : Math.round(h.heading),
    ...(h.line ? { line: h.line.map(([a, b]) => [q5(a), q5(b)] as [number, number]) } : {}),
  };
}

function packHazards(list: Hazard[]): Uint8Array {
  const parts: string[] = [];
  let bytes = 2;
  for (const h of list) {
    let item = quantizeHazard(h);
    let raw = JSON.stringify(item);
    if (raw.length > 1200 && item.line) {
      const { line: _line, ...slim } = item;
      item = slim;
      raw = JSON.stringify(item);
    }
    const n = utf8(raw).length + 1;
    if (bytes + n > HAZARD_SHARE_MAX_BYTES) break;
    parts.push(raw);
    bytes += n;
  }
  return utf8(`[${parts.join(',')}]`);
}

/** Paid-fallback spend persisted per calendar month. */
class KvLedger implements SpendLedger {
  private cache: Record<string, number> = {};
  async load(): Promise<void> {
    this.cache = await kvGet<Record<string, number>>('wazePaidSpend', {});
  }
  spent(now: number): number {
    return this.cache[new Date(now).toISOString().slice(0, 7)] ?? 0;
  }
  add(now: number, usd: number): void {
    const k = new Date(now).toISOString().slice(0, 7);
    this.cache[k] = (this.cache[k] ?? 0) + usd;
    void kvSet('wazePaidSpend', this.cache);
  }
}

/** A friend's new hazard is announced when it lies this far ahead on the route, and at most this often. */
const NOTIFY_AHEAD_M = 2000;
const NOTIFY_OFF_ROUTE_M = 150;
const NOTIFY_EVERY_MS = 60_000;
const HZ_KEYS = new Set(['police', 'speedTrap', 'camera', 'accident', 'hazard', 'closure', 'construction', 'jam', 'pothole']);

const WAZE_EVERY_MS = 2 * 60_000;
/** Cycle period while nobody drives and the map is closed (battery). */
const IDLE_CYCLE_MS = 5 * 60_000;

/** Who this device is and when it last reported, so the announcer never reads our own reports back to us. */
export const ownReports: { selfId: string | undefined; lastAt: number | null; anonIds: Set<string> } = { selfId: undefined, lastAt: null, anonIds: new Set() };

/** Anonymous network topic cells: along the active route, else around the position / viewport (gh4 ≈ 40 × 20 km). */
function anonTopics(): string[] {
  const s = useApp.getState();
  if (s.nav?.route) return geohashesAlong(s.nav.route.geometry, ANON.topicPrecision).slice(0, 12);
  return s.fix ? [geohashEncode(s.fix, ANON.topicPrecision)] : [];
}

/** Map points are only listed for a drive-sized area (a zoomed-out province view would mean thousands of pins). */
const poiArea = (b: BBox | null): boolean => !!b && b.north - b.south <= 1 && b.east - b.west <= 1.5;

export class Hazards {
  readonly service: HazardService;
  private readonly ledger = new KvLedger();
  private local: Hazard[] = [];
  private lastWaze = 0;
  private readonly osm = new OsmCameraSource(http, undefined, () => countRequest('overpass'));
  readonly pois: Pois;
  readonly openData = new OpenData(http);
  private readonly anon = new AnonHazardStore();
  private readonly anonLimit = new AnonRateLimit();
  private anonSub: { close(): void } | null = null;
  private anonKey = '';
  private readonly seenAnon = new Set<string>();
  private lastIdleCycle = 0;
  private lastCellularChore = 0;
  private readonly mapboxFirstSeen = new Map<string, number>();
  private readonly notified = new Set<string>();
  private notifyPrimed = false;
  private lastNotifyAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private viewportTimer: ReturnType<typeof setTimeout> | null = null;
  private lastOfficialBroadcastAt = 0;
  private lastHazardsSig = '';
  private lastHealthSig = '';
  private lastPoisSig = '';
  private running = false;
  private offs: (() => void)[] = [];
  private _viewport: BBox | null = null;

  /** Visible map bounds, set by the map screen while it's open; panning immediately updates cached POIs & fetches uncached local stations/prices. */
  get viewport(): BBox | null {
    return this._viewport;
  }
  set viewport(b: BBox | null) {
    const wasNull = this._viewport === null;
    this._viewport = b;
    if (!b) return;
    if (this.viewportTimer) clearTimeout(this.viewportTimer);
    this.viewportTimer = setTimeout(() => {
      this.viewportTimer = null;
      this.publish();
      const s = useApp.getState();
      if (s.settings.mapPois && s.online && poiArea(b)) {
        void this.pois.ensureViewport(b, Date.now()).then((changed) => {
          if (changed) this.publish();
        });
      }
      if (wasNull && AppState.currentState === 'active') void this.cycle();
    }, 250);
  }

  constructor(
    private readonly net: Crews,
    private readonly me: DeviceIdentity,
  ) {
    ownReports.selfId = me.deviceId;
    this.pois = new Pois(http, net);
    const extra = (Constants.expoConfig?.extra ?? {}) as { wazePaidKey?: string; wazePaidCapUsd?: number };
    this.service = new HazardService({
      waze: new WazeLiveMapSource(http),
      paid: new WazePaidSource(http, extra.wazePaidKey ?? '', extra.wazePaidCapUsd ?? 0, this.ledger),
      quebec: new QuebecSource(feedHttp),
      montreal: new MontrealSource(feedHttp),
      drivebc: new DriveBcSource(feedHttp),
      awc: new AwcMetarSource(http),
      wildfire: new WildfireSource(http),
      noaaFlood: new NoaaFloodSource(http),
      osm: this.osm,
    });
  }

  async start(): Promise<void> {
    await this.ledger.load();
    this.osm.restore(await kvGet<OsmSnapshot | null>('osmCameras', null), Date.now());
    await this.pois.start();
    await this.openData.start();
    await roadWeather.start();
    this.applyConfigFromDoc();
    const router = this.net.router;
    if (router) {
      this.offs.push(
        router.on('hazards', (m) => {
          try {
            this.service.ingestShared(JSON.parse(fromUtf8(m.payload)) as Hazard[], Date.now());
            this.publish();
          } catch {
            // ignore malformed
          }
        }),
      );
    }
    this.offs.push(this.net.doc.onChange(() => {
      this.applyConfigFromDoc();
      this.publish();
    }));
    const appSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        void this.cycle();
      } else {
        const s = useApp.getState();
        if (!s.driving && !s.nav?.active) this.syncAnonSubscription(false);
      }
    });
    this.offs.push(
      () => appSub.remove(),
      useApp.subscribe((s, prev) => {
        const activeNow = s.driving || s.nav?.active === true;
        const activePrev = prev.driving || prev.nav?.active === true;
        if (activeNow && !activePrev) void this.cycle();
      }),
    );
    this.running = true;
    void this.cycle();
  }

  private scheduleNext(ms: number): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.cycle();
    }, ms);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.viewportTimer) clearTimeout(this.viewportTimer);
    this.viewportTimer = null;
    this.anonSub?.close();
    this.anonSub = null;
    this.anonKey = '';
    this.pois.stop();
    for (const o of this.offs) o();
    this.offs = [];
  }

  /** One-tap friend report while driving (no typing), or at explicit coordinates when confirming a map hazard. */
  report(type: FriendReportType, at?: { lat: number; lng: number; heading?: number | null }): string | null {
    const fix = useApp.getState().fix;
    const pos = at ?? fix;
    if (!pos) return null;
    const r: FriendReport = {
      id: `${this.me.deviceId.slice(0, 8)}-${Date.now().toString(36)}`,
      by: this.me.deviceId,
      type,
      lat: pos.lat,
      lng: pos.lng,
      heading: at ? (at.heading ?? null) : (fix?.heading ?? null),
      street: null,
      at: Date.now(),
      votes: { [this.me.deviceId]: 1 },
    };
    ownReports.lastAt = r.at;
    this.net.doc.reports.set(r.id, r);
    this.publishAnon(r);
    // Show it on our own map right away, independent of doc-update timing.
    this.publish();
    platform.haptics.play('success');
    return r.id;
  }

  /** Rebuild the published hazard list now (e.g. the preview route changed, so its Mapbox incidents must show). */
  refresh(): void {
    this.publish();
  }

  private ownReportIds(memberIds: string[]): string[] {
    return memberIds
      .filter((m) => m.startsWith('friends:'))
      .map((m) => m.slice('friends:'.length))
      .filter((id) => this.net.doc.reports.get(id)?.by === this.me.deviceId);
  }

  /** Remove reports from every crew doc (the shared map entry is deleted, so peers drop it on sync). */
  private removeReports(ids: string[]): void {
    this.net.doc.pruneReports((r) => !ids.includes(r.id));
  }

  /** True when this hazard is (or merges) a report we made ourselves. */
  isOwn(memberIds: string[]): boolean {
    return this.ownReportIds(memberIds).length > 0;
  }

  /** Mark our own report(s) gone for the crew: the shared entry is removed, so it disappears on every device. */
  clear(memberIds: string[]): boolean {
    const ids = this.ownReportIds(memberIds);
    if (ids.length) {
      this.removeReports(ids);
      this.publish();
    }
    return ids.length > 0;
  }

  /** "Still there?" answers and up/down votes. Merged hazards may carry a friend report id among members. */
  vote(hazardMemberIds: string[], up: boolean): () => void {
    const me = this.me.deviceId;
    const undos: (() => void)[] = [];
    for (const mid of hazardMemberIds) {
      if (!mid.startsWith('friends:')) continue;
      const id = mid.slice('friends:'.length);
      const r = this.net.doc.reports.get(id);
      if (!r) continue;
      const prev = r.votes[me];
      this.net.doc.reports.set(id, { ...r, votes: { ...r.votes, [me]: up ? 1 : -1 }, ...(up ? { confirmedAt: Date.now() } : {}) });
      undos.push(() => {
        const cur = this.net.doc.reports.get(id);
        if (!cur) return;
        const votes = { ...cur.votes };
        if (prev === undefined) delete votes[me];
        else votes[me] = prev;
        this.net.doc.reports.set(id, { ...cur, votes });
      });
    }
    this.voteAnon(hazardMemberIds, up);
    // A confirmation of a Waze/official hazard without a friend report becomes a report, so it propagates.
    if (up && !hazardMemberIds.some((m) => m.startsWith('friends:'))) {
      const h = useApp.getState().hazards.find((x) => x.memberIds.some((m) => hazardMemberIds.includes(m)));
      if (h && (['police', 'speedTrap', 'hazard', 'accident', 'pothole', 'construction'] as string[]).includes(h.type)) {
        const created = this.report(h.type as FriendReportType, { lat: h.lat, lng: h.lng, heading: h.heading });
        if (created) undos.push(() => this.removeReports([created]));
      }
    }
    this.publish();
    return () => {
      for (const u of undos) u();
      this.publish();
    };
  }

  /**
   * Opt-in (settings.anonPublish): the report also goes to the public anonymous network as a one-shot-key event with
   * a ~150 m cell (D41). Proof of work runs after the tap; the crew copy records the event id so nobody counts it twice.
   */
  private publishAnon(r: FriendReport): void {
    if (!useApp.getState().settings.anonPublish || !(ANON.types as string[]).includes(r.type) || !this.anonLimit.canReport(r.at)) return;
    this.anonLimit.noteReport(r.at);
    setTimeout(() => {
      const ev = buildAnonReport(r, r.at);
      this.anon.markOwn(ev.id);
      ownReports.anonIds.add(`anon:${ev.id}`);
      const cur = this.net.doc.reports.get(r.id);
      if (cur) this.net.doc.reports.set(r.id, { ...cur, anonId: ev.id });
      void Promise.allSettled(this.net.pool.publish(DEFAULT_PUBLIC_RELAYS, ev as NostrEvent));
    }, 0);
  }

  /** "Still there?" on an anonymous report, propagated anonymously when the user publishes to the network. */
  private voteAnon(memberIds: string[], up: boolean): void {
    if (!useApp.getState().settings.anonPublish) return;
    const now = Date.now();
    for (const m of memberIds) {
      if (!m.startsWith('anon:') || this.anon.own.has(m) || !this.anonLimit.canVote(now)) continue;
      const target = this.anon.get(m.slice('anon:'.length));
      if (!target) continue;
      this.anonLimit.noteVote(now);
      setTimeout(() => {
        const ev = buildAnonVote(target, up, now);
        this.anon.ingest(ev, Date.now());
        void Promise.allSettled(this.net.pool.publish(DEFAULT_PUBLIC_RELAYS, ev as NostrEvent));
      }, 0);
    }
  }

  /** Receive (default on) the anonymous reports for the cells around us / along the route; re-subscribes when they change. */
  private syncAnonSubscription(active: boolean): void {
    const want = active && useApp.getState().settings.anonReceive ? anonTopics() : [];
    const key = want.join(',');
    if (key === this.anonKey) return;
    this.anonKey = key;
    this.anonSub?.close();
    this.anonSub = null;
    if (want.length === 0) return;
    const filter = anonFilter(want, Math.floor(Date.now() / 1000) - 6 * 3600) as unknown as NostrFilter;
    this.anonSub = this.net.pool.subscribe(DEFAULT_PUBLIC_RELAYS, filter, {
      alreadyHaveEvent: (id) => this.seenAnon.has(id),
      onevent: (e) => {
        if (this.seenAnon.has(e.id)) return;
        this.seenAnon.add(e.id);
        if (this.seenAnon.size > 2500) {
          const oldest = this.seenAnon.values().next().value;
          if (oldest !== undefined) this.seenAnon.delete(oldest);
        }
        if (this.anon.ingest(e as AnonEvent, Date.now(), ANON.powBits, trustVerified)) this.publish();
      },
    });
  }

  /** Re-evaluates the anonymous subscription and hazard list right away when `anonReceive` changes in Settings. */
  syncAnonNow(): void {
    const s = useApp.getState();
    const mapOpen = this.viewport !== null && AppState.currentState === 'active';
    const selfActive = s.driving || mapOpen || !!s.nav?.active;
    this.syncAnonSubscription(selfActive);
    this.publish();
  }

  /** Owner-only: sign and publish the hazard config (kill switch for the Waze adapter). */
  setConfig(c: Omit<HazardConfig, 'version'>): void {
    const st = this.net.circle.state;
    if (!st || st.ownerId !== this.me.deviceId) return;
    const config: HazardConfig = { ...c, version: Date.now() };
    const sig = b64(sodium().crypto_sign_detached(utf8(canonicalConfig(config)), this.me.signSk));
    this.net.doc.config.set('hazards', { config, by: this.me.deviceId, sig });
  }

  private applyConfigFromDoc(): void {
    const st = this.net.circle.state;
    const signed = this.net.doc.config.get('hazards');
    if (!st || !signed) return;
    if (signed.config.version <= this.service.getConfig().version) return;
    const next = applySignedConfig(this.service.getConfig(), signed, st.ownerId, (msg, sig, by) => {
      const m = st.members.get(by);
      return !!m && sodium().crypto_sign_verify_detached(unb64(sig), utf8(msg), unb64(m.signPk));
    });
    if (next.version !== this.service.getConfig().version) this.service.setConfig(next, Date.now());
  }

  get config(): HazardConfig {
    return this.service.getConfig() ?? DEFAULT_HAZARD_CONFIG;
  }

  private cycling = false;
  private cycleQueued = false;

  private async cycle(): Promise<void> {
    if (this.cycling) {
      this.cycleQueued = true;
      return;
    }
    this.cycling = true;
    try {
      await this.runCycle();
    } finally {
      this.cycling = false;
      if (this.cycleQueued) {
        this.cycleQueued = false;
        void this.cycle();
      }
    }
  }

  private async runCycle(): Promise<void> {
    const s = useApp.getState();
    const now = Date.now();
    const allFriends = Object.values(s.allFriends);
    const anyoneDriving = s.driving || allFriends.some((f) => f.presence?.act === 'automotive' && now - f.presence.t < 10 * 60_000);
    const mapOpen = this.viewport !== null && AppState.currentState === 'active';
    const selfActive = s.driving || mapOpen || !!s.nav?.active;
    const active = selfActive || anyoneDriving;
    // Neither we nor a friend need foreground-cadence work: keep 5-min idle cadence only when relevant.
    if (!selfActive && now - this.lastIdleCycle < IDLE_CYCLE_MS) {
      if (AppState.currentState === 'active' || anyoneDriving) {
        this.scheduleNext(Math.max(1000, IDLE_CYCLE_MS - (now - this.lastIdleCycle)));
      }
      return;
    }
    if (!selfActive) this.lastIdleCycle = now;
    try {
    // Waze: only while THIS phone is driving, navigating, or viewing the map (never wake background stationary devices).
    // A co-pilot passenger (D107) skips the hazard fetches: the driver's phone broadcasts them to the crew.
    const passenger = isCopilotPassenger();
    const activeViewport = AppState.currentState === 'active' ? this.viewport : null;
    if (!passenger && selfActive && s.online && now - this.lastWaze >= WAZE_EVERY_MS) {
      let bbox = s.nav?.route ? bboxOf(s.nav.route.geometry, 500) : activeViewport ?? (s.fix ? bboxOf([s.fix], 5000) : null);
      // Clamp multi-degree bboxes (zoomed-out map or long highway route) to ±0.25° around driver so Waze never 400s/truncates.
      if (bbox && s.fix && (bbox.north - bbox.south > 0.6 || bbox.east - bbox.west > 0.6)) {
        bbox = {
          south: s.fix.lat - 0.25,
          north: s.fix.lat + 0.25,
          west: s.fix.lng - 0.25,
          east: s.fix.lng + 0.25,
        };
      }
      if (bbox) {
        this.lastWaze = now;
        const got = await this.service.fetchWaze({ bbox, now, reason: s.driving ? 'driving' : 'mapOpen' });
        if (got.length) {
          const ordered = s.fix
            ? [...got].sort((a, b) => haversineM(s.fix!, a) - haversineM(s.fix!, b))
            : got;
          void this.net.router?.broadcast('hazards', packHazards(ordered.slice(0, 150)));
          this.local = ordered;
        } else {
          // Keep unexpired Waze hazards on transient failure instead of wiping the map.
          this.local = this.local.filter((h) => h.expiresAt > now);
        }
      }
    }
    // Road-weather alerts for the route being navigated (D70): this phone only, it alone has the route.
    if (s.nav?.active && s.online) await roadWeather.refresh(s.nav.route, now);
    if (s.nav?.active && s.online && s.settings.weatherRoute) await routeWeather.refresh(s.nav.route, s.nav.progress?.alongM ?? 0, now);
    if (s.nav?.active && s.online && s.settings.weatherRoute) void this.openData.refreshAir(now);
    this.syncAnonSubscription(selfActive);
    let choreRan = false;
    // Official feeds: preferred on charging+Wi-Fi chore peer; cellular fallback only when selfActive (never drain stationary phones on battery).
    if (!passenger && active && (await this.isChorePeer(now, selfActive))) {
      const pts = [s.fix, ...allFriends.map((f) => f.presence)].filter((p): p is NonNullable<typeof p> => !!p);
      const anchor = s.fix ?? pts[0];
      let bbox = s.nav?.route
        ? bboxOf(s.nav.route.geometry, 2000)
        : activeViewport ?? (anchor ? bboxOf([anchor], 30_000) : null);
      // Clamp official-feed bbox to max ~150 km (~1.35°) around MY position/route so we never pull continent-sized payloads.
      if (bbox && (bbox.north - bbox.south > 1.35 || bbox.east - bbox.west > 1.35)) {
        const cLat = anchor?.lat ?? (bbox.south + bbox.north) / 2;
        const cLng = anchor?.lng ?? (bbox.west + bbox.east) / 2;
        bbox = { south: cLat - 0.675, north: cLat + 0.675, west: cLng - 0.675, east: cLng + 0.675 };
      }
      if (bbox && anchor) {
        const prevOfficialAt = this.service.officialFetchedAt;
        const qc = await this.service.fetchOfficial(bbox, now, anyoneDriving);
        if (this.osm.health().lastOkAt === now) void kvSet('osmCameras', this.osm.snapshot());
        // Only broadcast when official feeds actually refreshed — never re-broadcast 28 KB of cached hazards every 30 s.
        const fetchedAt = this.service.officialFetchedAt;
        if (qc.length && fetchedAt > prevOfficialAt && fetchedAt !== this.lastOfficialBroadcastAt) {
          this.lastOfficialBroadcastAt = fetchedAt;
          const sortedQc = [...qc].sort((a, b) => haversineM(anchor, a) - haversineM(anchor, b));
          void this.net.router?.broadcast('hazards', packHazards(sortedQc.slice(0, 200)));
        }
        await this.pois.choreRefresh(bbox, anchor, now);
        choreRan = true;
      }
    }
    // Ensure local fuel prices & OSM stations are populated on THIS phone whenever mapPois is on (never starved by chore-peer election).
    if (!choreRan && s.settings.mapPois && s.online && selfActive) {
      const localBox = poiArea(this.viewport) ? this.viewport : s.fix ? bboxOf([s.fix], 15_000) : null;
      if (localBox) await this.pois.ensureViewport(localBox, now);
    }
    this.net.doc.pruneReports((r) => reportAlive(r, now));
    this.publish();
    } finally {
      const cur = useApp.getState();
      const tNow = Date.now();
      const mapNow = this.viewport !== null && AppState.currentState === 'active';
      const activeDrive = cur.driving || !!cur.nav?.active;
      const selfNow = activeDrive || mapNow;
      const anyNow = selfNow || Object.values(cur.allFriends).some((f) => f.presence?.act === 'automotive' && tNow - f.presence.t < 10 * 60_000);
      if (activeDrive) this.scheduleNext(30_000);
      else if (mapNow) this.scheduleNext(120_000);
      else if (AppState.currentState === 'active') this.scheduleNext(IDLE_CYCLE_MS);
      else if (anyNow) {
        // Background stationary chore cycle: only wake every 5 min when plugged in on Wi-Fi.
        void Promise.all([platform.power.battery(), platform.power.network()])
          .then(([b, n]) => {
            if (b.charging && n.wifi && this.running) this.scheduleNext(IDLE_CYCLE_MS);
          })
          .catch(() => undefined);
      }
    }
  }

  /** Chore peer: prefer charging + Wi-Fi; fall back to one elected active peer on cellular (≥ 10 min cadence) only when selfActive. */
  private async isChorePeer(now: number, allowCellularFallback: boolean): Promise<boolean> {
    const [bat, netw] = await Promise.all([platform.power.battery(), platform.power.network()]);
    if (!netw.online) return false;
    const s = useApp.getState();
    const day = Math.floor(now / 86_400_000);
    const score = (id: string) => b64(sodium().crypto_generichash(8, utf8(`${id}|${day}`)));
    const activeFriends = Object.values(s.allFriends).filter((f) => f.presence && now - f.presence.t < 30 * 60_000);
    const chargingFriends = activeFriends.filter((f) => f.presence?.chg).map((f) => f.profile.deviceId);
    if (bat.charging && netw.wifi) {
      const candidates = [this.me.deviceId, ...chargingFriends];
      return candidates.sort((a, b) => score(a).localeCompare(score(b)))[0] === this.me.deviceId;
    }
    if (!allowCellularFallback) return false;
    // Cellular fallback only when no crewmate appears to be home charging, and throttled to 10 min to protect battery/data.
    if (chargingFriends.length > 0 || now - this.lastCellularChore < CELLULAR_CHORE_EVERY_MS) return false;
    const candidates = [this.me.deviceId, ...activeFriends.map((f) => f.profile.deviceId)];
    if (candidates.sort((a, b) => score(a).localeCompare(score(b)))[0] !== this.me.deviceId) return false;
    this.lastCellularChore = now;
    return true;
  }

  private publish(): void {
    const now = Date.now();
    const s = useApp.getState();
    // Mapbox incidents carry no report time: keep when we first saw each one, so the detail screen's age is real.
    const fromRoute = (s.nav?.route ? hazardsFromRoute(s.nav.route, now) : []).map((h) => {
      const first = this.mapboxFirstSeen.get(h.id) ?? now;
      this.mapboxFirstSeen.set(h.id, first);
      return { ...h, reportedAt: first };
    });
    for (const [id, t] of this.mapboxFirstSeen) if (now - t > 24 * 3600_000) this.mapboxFirstSeen.delete(id);
    const fromFriends = hazardsFromReports(this.net.doc.allReports(), now);
    const liveViewport = AppState.currentState === 'active' ? this.viewport : null;
    const osmArea = s.nav?.route ? bboxOf(s.nav.route.geometry, 2000) : liveViewport ?? (s.freeDrive && s.fix ? bboxOf([s.fix], 5000) : null);
    const osm = osmArea ? this.osm.cached(osmArea, now) : [];
    const anonHazards = s.settings.anonReceive ? this.anon.hazards(now) : [];
    const merged = this.service.merged([...this.local, ...fromRoute, ...fromFriends, ...osm, ...anonHazards], now);
    // On intercity routes (> 1°×1.5°), keep POIs visible around the driver/viewport instead of wiping them out.
    const poiBox = poiArea(osmArea) ? osmArea : poiArea(this.viewport) ? this.viewport : s.fix ? bboxOf([s.fix], 30_000) : null;
    const pois = poiBox ? this.pois.within(poiBox, now) : [];
    const health = [...this.service.health(), ...this.pois.health(), ...roadWeather.health(), wiki.health(), ...this.openData.health()];
    const hSig = merged.map((h) => `${h.id}:${h.type}:${h.latestReportAt}:${h.confirmations}:${h.memberIds.length}:${Math.round(h.fade * 20)}:${h.level}:${h.endsAt ?? ''}`).join('|');
    const sSig = health.map((x) => `${x.source}:${x.status}:${x.lastOkAt ?? ''}:${x.lastHttpStatus ?? ''}:${x.lastError ?? ''}`).join('|');
    const pSig = pois.map((p) => `${p.id}:${p.at}:${p.prices?.regular?.c10 ?? ''}:${p.prices?.premium?.c10 ?? ''}:${p.prices?.diesel?.c10 ?? ''}`).join('|');
    const patch: Partial<ReturnType<typeof useApp.getState>> = {};
    if (hSig !== this.lastHazardsSig) {
      this.lastHazardsSig = hSig;
      patch.hazards = merged;
    }
    if (sSig !== this.lastHealthSig) {
      this.lastHealthSig = sSig;
      patch.hazardHealth = health;
    }
    if (pSig !== this.lastPoisSig) {
      this.lastPoisSig = pSig;
      patch.pois = pois;
    }
    if (Object.keys(patch).length > 0) useApp.getState().set(patch);
    this.notifyAhead(merged, now);
  }

  /** Local notification for a hazard a friend just reported on the road ahead while navigating (voice/alerts settings and mute respected). */
  private notifyAhead(merged: MergedHazard[], now: number): void {
    const seen = this.notified;
    const fresh = merged.filter((h) => !seen.has(h.id));
    for (const h of fresh) {
      seen.add(h.id);
      if (seen.size > 2000) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
    }
    if (!this.notifyPrimed) {
      this.notifyPrimed = true; // hazards already known at startup are not new
      return;
    }
    const s = useApp.getState();
    const nav = s.nav;
    if (!nav?.active || !nav.progress || !s.settings.hazardAlerts || s.settings.voice === 'off') return;
    if (now - this.lastNotifyAt < NOTIFY_EVERY_MS) return;
    const line = nav.route.geometry;
    if (line.length < 2) return;
    const cum = nav.route.cum;
    for (const h of fresh) {
      const by = h.reporters.filter((r) => r !== this.me.deviceId);
      if (by.length === 0 || by.every((r) => isMuted(r))) continue;
      const pr = projectOnPolyline(h, line, cum);
      const ahead = pr.alongM - nav.progress.alongM;
      if (pr.distanceM > NOTIFY_OFF_ROUTE_M || ahead < 0 || ahead > NOTIFY_AHEAD_M) continue;
      this.lastNotifyAt = now;
      const type = HZ_KEYS.has(h.type) ? t(`hz.${h.type}` as I18nKey) : t('hz.hazard');
      void notify(t('notif.hazardAhead', { type, dist: formatDistance(ahead, lang()) }), '', { channel: 'alerts', data: { type: 'hazard', hazardId: h.id } });
      bubbleAlert({ kind: 'hazard', id: h.id, title: t('notif.hazardAhead', { type, dist: formatDistance(ahead, lang()) }), path: `/hazard/${encodeURIComponent(h.id)}` });
      return;
    }
  }
}
