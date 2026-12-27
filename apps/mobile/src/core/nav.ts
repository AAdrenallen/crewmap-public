import { AppState } from 'react-native';
import { Asset } from 'expo-asset';
import { platform } from '@crewmap/platform';
import { HazardAnnouncer, hazardsOnRoute, isRoadConditionHazard, routeHazardCostS, type FriendReportType, type HazardOnRoute } from '@crewmap/hazards';
import { selectVoiceClipId, selectVoiceClipSequence, type EnVoiceClipId } from '@crewmap/shared/voiceClip';
import { buildUtteranceSegments, DEFAULT_ROUTE_OPTIONS, excludeList, normalizeRouteOptions, type RouteOptions, RouteProgress, inQuebec, namesFromStep, type SpeechLang, discoverRoutes, learnedRoutes, nextViaCache, odKey, previewRecord, recommend, type DriveSample, type NavRoute, type RouteCandidate, type Via, currentRouteQuery, decideFaster, dismiss, emptyMemory, isBusy, jamAhead, matchCurrent, remainingLine, remainingS, shouldCheck, type LearnedRoute, type ReevalClock, type ReevalMemory, type ReevalTrigger, DISCOVERY, ROUTE_CACHE, discoveryMode, periodOf, routeCacheKey, timeBucket, type TimedTrace, buildNavSummary, etaContextOf, navPathLengthM, shouldSummarize, type EtaContext, type NavSample, type NavSummary, OfflineNav, GpsLossEstimator, parseStoredRoute, serializeStoredRoute, LiveDestination, liveDelta, type LiveSwap, type LiveTarget } from '@crewmap/shared/navigation';
import { haversineM } from '@crewmap/shared/geo';
import { TtlCache } from '@crewmap/shared/ttlCache';
import { formatDistance } from '@crewmap/shared/units';
import { tIn, withLang, type Lang } from '@crewmap/shared/i18n';
import * as db from './db';
import { directions, directionsQuery, snapToRoads } from './mapbox';
import { ownReports } from './hazards';
import { useApp, type NavSession } from './store';
import { DRIVE_SAMPLES_KEY, LAST_PREVIEW_KEY, type Tracking } from './tracking';
import { budgetLevel, countSaved } from './apiBudget';
import { isCopilotPassenger } from './copilotGate';
import { isBackgroundQuietDriving } from './freeDrive';
import { crewBiases } from './etaTruth';
import { roadWeather } from './roadWeather';
import { routeWeather } from './routeWeather';
import { bubbleAlert } from './alertBubble';
import { roadKnowledge } from './roadKnowledge';
import { etaCalibrationFactor, loadEtaCalibration, recordEtaCalibration } from './etaCalibration';
import { laneMarkingsFor } from './laneMarkings';
import { roadWarnings } from './roadWarnings';
import { ghostStart, ghostStop, ghostTick } from './ghost';
import { EN_VOICE_CLIP_IDS, EN_VOICE_CLIPS } from './voiceEnAssets';
import { supertonicSpeaks, synthesizeSupertonic } from './supertonic';
import { cleanupTemporaryRegions } from './offlineMaps';

const voiceUriCache = new Map<number, Promise<string>>();
let speechQueue: Promise<void> = Promise.resolve();

function resolveVoiceClipUri(mod: number): Promise<string> {
  let p = voiceUriCache.get(mod);
  if (!p) {
    p = (async () => {
      const a = Asset.fromModule(mod);
      if (!a.localUri) await a.downloadAsync();
      return a.localUri ?? a.uri;
    })();
    voiceUriCache.set(mod, p);
  }
  return p;
}

const STORED_ROUTE_KEY = 'navStoredRoute';

/** Route searches of the last few minutes (preview re-opened, options toggled back): no new Directions calls. */
const routeResults = new TtlCache<{ candidates: RouteCandidate[]; calls: number }>(ROUTE_CACHE.ttlMs, ROUTE_CACHE.maxEntries);

/** Language of the navigation voice and of Mapbox instructions; falls back to English when its system voice is missing. */
export function voiceLang(): Lang {
  const s = useApp.getState().settings;
  const want = s.voiceLang ?? s.lang;
  return missingVoices.has(want) && !missingVoices.has('en') ? 'en' : want;
}
const missingVoices = new Set<Lang>();

const ROUTE_OPTIONS_KEY = 'routeOptions';
let routeOptions: RouteOptions = DEFAULT_ROUTE_OPTIONS;
let routeOptionsLoaded = false;

/** The user's route options (avoid tolls / highways / ferries), persisted on this device. */
export async function loadRouteOptions(): Promise<RouteOptions> {
  if (!routeOptionsLoaded) {
    routeOptions = normalizeRouteOptions(await db.kvGet<unknown>(ROUTE_OPTIONS_KEY, null));
    routeOptionsLoaded = true;
  }
  return routeOptions;
}

export function getRouteOptions(): RouteOptions {
  return routeOptions;
}

export async function setRouteOptions(o: RouteOptions): Promise<void> {
  routeOptions = o;
  routeOptionsLoaded = true;
  await db.kvSet(ROUTE_OPTIONS_KEY, o);
}

const MISSING_VOICES_KEY = 'missingVoices';

/** Re-check which system voices are installed (call at nav start; cheap). */
export async function refreshVoices(): Promise<void> {
  for (const l of ['en', 'fr', 'ru'] as const) {
    // TTS engine unavailable: keep the last known state rather than failing route preview / guidance start.
    const st = await platform.audio.voiceStatus(l).catch(() => null);
    if (st === 'missing') missingVoices.add(l);
    else if (st !== null) missingVoices.delete(l);
  }
  await db.kvSet(MISSING_VOICES_KEY, [...missingVoices]);
}

/**
 * App start: the last check from storage. Asking the system binds the TTS service for the whole process life (tens
 * of MB, also in headless background launches), so it is only done when nothing is stored; nav start refreshes it.
 */
export async function loadVoices(): Promise<void> {
  const known = await db.kvGet<Lang[] | null>(MISSING_VOICES_KEY, null);
  if (!known) return refreshVoices();
  for (const l of known) missingVoices.add(l);
}

/**
 * Every spoken output goes through here so the HUD mute (settings.voice) is always respected. `names` are road /
 * place names that may appear in `text`; each is spoken in the language it is written in (D-voice).
 */
export function say(text: string, kind: 'guidance' | 'alert' | 'advisory' | 'test', names: readonly string[] = []): void {
  if (kind !== 'test' && isBackgroundQuietDriving()) return;
  const s = useApp.getState().settings;
  const v = s.voice;
  if (kind !== 'test' && (v === 'off' || (v === 'alerts' && kind === 'guidance'))) return;
  // Co-pilot passenger (D107): the driver's phone speaks for the car; one voice per car.
  if (kind !== 'test' && isCopilotPassenger()) return;
  const voice = voiceLang();
  const fix = useApp.getState().fix;
  const fallback: SpeechLang = fix && !inQuebec(fix.lat, fix.lng) ? 'en' : 'fr';
  const segs = buildUtteranceSegments(text, names, voice, fallback, s.namesOwnVoice, missingVoices);
  const useCustomEn = voice === 'en' && s.enCustomVoice !== false;
  // The pack may also speak French and Russian; it does so only where it scored well enough (D156).
  const onDeviceReady = s.enCustomVoice !== false && supertonicSpeaks(voice);
  const rawExactClipId = useCustomEn
    ? (selectVoiceClipId({ lang: voice, text, hasDynamicNames: false, availableIds: EN_VOICE_CLIP_IDS }) as EnVoiceClipId | null)
    : null;
  // When the on-device Supertonic pack is installed, let `voiceSample` exercise live synthesis with street names.
  const exactClipId = onDeviceReady && rawExactClipId === 'voiceSample' ? null : rawExactClipId;
  const stitchedIds = useCustomEn && !exactClipId ? selectVoiceClipSequence({ lang: voice, text, availableIds: EN_VOICE_CLIP_IDS }) : [];
  speechQueue = speechQueue
    .then(async () => {
      // Tier 1: Exact pre-rendered Australian Supertonic clip (0 ms latency).
      if (exactClipId) {
        try {
          const uri = await resolveVoiceClipUri(EN_VOICE_CLIPS[exactClipId]);
          await platform.audio.playClip(uri, { duckUnderVoice: false, duckOthers: true, volume: 1, once: true });
          return;
        } catch {
          // fall through
        }
      }
      // Tier 2: the downloaded voice pack, for any words (street names, chat, alerts) in the languages it is good at.
      // Bounded to 4 s so a slow/stalled ONNX run never drops a guidance instruction; falls through to Tier 3 / OS TTS.
      if (onDeviceReady) {
        try {
          const uri = await Promise.race([
            synthesizeSupertonic(text, voice, names),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000)),
          ]);
          if (uri) {
            await platform.audio.playClip(uri, { duckUnderVoice: false, duckOthers: true, volume: 1, once: true });
            return;
          }
        } catch {
          // fall through to stitched clips or OS TTS
        }
      }
      // Tier 3: Stitched Australian Supertonic clip sequence fallback (when FP16 pack isn't downloaded yet).
      if (stitchedIds.length > 0) {
        try {
          const uris = await Promise.all(stitchedIds.map((id) => resolveVoiceClipUri(EN_VOICE_CLIPS[id])));
          for (const uri of uris) {
            await platform.audio.playClip(uri, { duckUnderVoice: false, duckOthers: true, volume: 1, once: true });
          }
          return;
        } catch {
          // Fall back to system TTS when asset resolution or playback fails.
        }
      }
      await platform.audio.speakSegments(segs);
    })
    .catch(() => undefined);
}

/** Spoken confirmation of a one-tap report, so the driver never has to look back at the screen. */
export function sayReported(type: FriendReportType): void {
  const vl = voiceLang();
  say(tIn(vl, 'drive.reported', { type: tIn(vl, `hz.${type}`) }), 'alert');
}

/** Faster-route offer, spoken once and only in full voice mode ('guidance' is muted in alerts-only). */
export function sayFaster(savesS: number): void {
  say(tIn(voiceLang(), 'nav.faster', { min: Math.max(1, Math.round(savesS / 60)) }), 'guidance');
}

/** Spoken confirmation when `autoSwitchFaster` switches routes automatically. */
export function sayAutoSwitched(savesS: number): void {
  say(tIn(voiceLang(), 'nav.autoSwitched', { min: Math.max(1, Math.round(savesS / 60)) }), 'guidance');
}

/** Ranking cost of the hazards currently known on a route (crashes, works, closures; direction-aware). */
function hazardCost(route: NavRoute): number {
  return routeHazardCostS(route, useApp.getState().hazards);
}

/**
 * Turn-by-turn session (F4a, F11): route preview with alternatives, guidance from our own RouteProgress, spoken
 * instructions (incl. "then…" for close turns), automatic reroute with backoff, hazard warnings ahead on the route.
 */
export class Navigator {
  /** Lifecycle hook called when navigation starts (e.g. exit Co-Pilot passenger mode cleanly). */
  onStart?: () => void;
  private progress: RouteProgress | null = null;
  private offline: OfflineNav | null = null;
  /** Tunnel / GPS-loss position source (D94), kept across reroutes. */
  private position: GpsLossEstimator | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private gpsWatchdog: ReturnType<typeof setTimeout> | null = null;
  private announcer = new HazardAnnouncer();
  private onRoute: HazardOnRoute[] = [];
  private unsub: (() => void) | null = null;
  private pendingConfirm: string | null = null;
  private reeval: ReevalClock = { startedAt: 0, lastCheckAt: null, checks: 0, busy: false };
  private reevalMem: ReevalMemory = emptyMemory();
  private checking = false;
  private learned: LearnedRoute[] = [];
  private samples: DriveSample[] = [];
  private traces: TimedTrace[] = [];
  /** Accident / closure / jam hazards already seen on the corridor ahead (a new one triggers a check). */
  private corridorIds = new Set<string>();
  /** What the end-of-navigation summary is built from (fixes, every route followed, the ETA at start). */
  private log: { startedAt: number; expectedS: number; samples: NavSample[]; routes: NavRoute[]; arrived: boolean } | null = null;
  /** Personal ETA calibration factor for this navigation (1 until learned). */
  private etaCtx: EtaContext | null = null;
  private etaK = 1;
  private rerouteInFlight = false;
  /** Destination is a crewmate (D140): decides when their move re-routes; null for fixed places. */
  private live: LiveDestination<NavRoute> | null = null;
  readonly confirmListeners = new Set<(hazardId: string | null) => void>();

  constructor(private readonly tracking: Tracking) {}

  /** Route preview: every commonly-driven viable route (recursive alternatives + learned + cached vias), recommended first. */
  async preview(
    dest: { name: string; lat: number; lng: number },
    customOrigin?: { name: string; lat: number; lng: number } | null,
    /** The destination is this crewmate's position (D140); `on` = Live (route follows them). */
    friend?: { id: string; on: boolean } | null,
  ): Promise<RouteCandidate[]> {
    const gen = ++this.navGen;
    await refreshVoices();
    if (gen !== this.navGen) return [];
    const want = useApp.getState().settings.voiceLang ?? useApp.getState().settings.lang;
    // Offer the system voice download once, while still parked at route preview.
    if (missingVoices.has(want) && !(await db.kvGet<boolean>(`voiceAsked:${want}`, false))) {
      await db.kvSet(`voiceAsked:${want}`, true);
      void platform.audio.installVoice();
    }
    let liveFix = useApp.getState().fix;
    // Refresh stale or coarse GPS fixes when starting from current location so an old fix at a prior stop never flips origin/direction.
    if (!customOrigin && (!liveFix || Date.now() - liveFix.t > 15_000 || liveFix.accuracy > 80)) {
      const fresh = await Promise.race([
        platform.location.current(),
        new Promise<null>((r) => setTimeout(() => r(null), 2500)),
      ]);
      if (fresh) {
        liveFix = fresh;
        useApp.getState().set({ fix: fresh });
      }
    }
    const origin = customOrigin ?? liveFix ?? (await platform.location.current());
    if (!origin) throw new Error('no location');
    // Only apply departure bearing when actively moving on live GPS (parked/driveway headings often point 180° opposite).
    const originHeading = !customOrigin && liveFix && (liveFix.speed ?? 0) >= 1.5 ? liveFix.heading : null;
    const now = Date.now();
    const exclude = excludeList(await loadRouteOptions());
    const lang = voiceLang();
    // Vias and learned routes were found without restrictions; with an exclusion they could cross the avoided roads.
    const cacheKey = `routeVias:${odKey(origin, dest)}${exclude.length ? `:${exclude.join('+')}` : ''}`;
    const [traces, cachedVias, samples] = await Promise.all([db.routeTraces(), db.kvGet<Via[]>(cacheKey, []), db.kvGet<DriveSample[]>(DRIVE_SAMPLES_KEY, [])]);
    const crew = crewBiases();
    const learned = exclude.length ? [] : learnedRoutes(traces, origin, dest, now);
    // Same O/D, options and language a few minutes ago: same routes, re-ranked with the current hazards (0 calls).
    const resultKey = routeCacheKey(origin, dest, exclude, lang);
    const cached = routeResults.get(resultKey, now);
    let candidates: RouteCandidate[];
    if (cached) {
      countSaved('directions', cached.calls);
      candidates = recommend(cached.candidates, { learned, samples, now, traces, crew, hazardCostS: hazardCost });
    } else {
      // A full discovery per O/D and period (peak / other) once a week; then the kept corridors are re-asked (D60).
      const fullKey = `routeFull:${odKey(origin, dest)}:${periodOf(timeBucket(now))}${exclude.length ? `:${exclude.join('+')}` : ''}`;
      const mode = discoveryMode({ from: origin, to: dest, lastFullAt: await db.kvGet<number | null>(fullKey, null), now, budget: budgetLevel('directions') });
      let res: { candidates: RouteCandidate[]; calls: number; triedVias: Via[]; keptVias: Via[]; plausibleVias: Via[] } | null;
      try {
        res = await discoverRoutes(
          { from: origin, to: dest, heading: originHeading, learned, cachedVias, samples, now, exclude, hazardCostS: hazardCost, traces, crew, mode },
          (q) => directionsQuery(q, lang),
          snapToRoads,
        );
      } catch {
        res = null;
      }
      if (res && res.candidates.length > 0) {
        candidates = res.candidates;
        countSaved('directions', DISCOVERY.callBudget - res.calls);
        routeResults.set(resultKey, { candidates, calls: res.calls }, now);
        if (mode === 'full') void db.kvSet(fullKey, now);
        if (mode !== 'lean') void db.kvSet(cacheKey, nextViaCache(cachedVias, res.triedVias, res.keptVias, res.plausibleVias));
        void saveToVault(resultKey, candidates, now);
      } else {
        // Commute Vault: offline/garage departures reuse the last saved route for this O/D corridor instead of failing.
        const vaulted = await loadFromVault(resultKey, now);
        if (!vaulted) throw new Error('no route');
        candidates = recommend(vaulted, { learned, samples, now, traces, crew, hazardCostS: hazardCost });
      }
    }
    const first = candidates[0];
    if (!first) throw new Error('no route');
    void db.kvSet(LAST_PREVIEW_KEY, previewRecord(candidates, origin, dest, now));
    // Only what their presence says: an approximate / city position is an area, shown as such.
    const prec = friend ? useApp.getState().allFriends[friend.id]?.presence?.prec : undefined;
    const live = friend ? { friendId: friend.id, name: dest.name, on: friend.on, area: prec !== undefined && prec !== 'p', moved: null } : null;
    useApp.getState().set({ nav: { route: first.route, candidates, destination: dest, progress: null, active: false, rerouting: false, live } });
    return candidates;
  }

  /** Live crewmate destination on / off (route preview chip, or the guidance chip). */
  setLiveOn(on: boolean): void {
    const nav = useApp.getState().nav;
    if (!nav?.live || nav.live.on === on) return;
    this.live?.setOn(on);
    useApp.getState().set({ nav: { ...nav, live: { ...nav.live, on } } });
  }

  /** Clears the "destination moved" notice. */
  dismissLiveMoved(): void {
    const nav = useApp.getState().nav;
    if (nav?.live?.moved) useApp.getState().set({ nav: { ...nav, live: { ...nav.live, moved: null } } });
  }

  choose(route: NavRoute): void {
    const nav = useApp.getState().nav;
    if (nav) useApp.getState().set({ nav: { ...nav, route } });
  }

  private navGen = 0;

  start(): void {
    const nav = useApp.getState().nav;
    if (!nav) return;
    this.navGen++;
    void refreshVoices();
    this.progress = new RouteProgress(nav.route);
    this.position = new GpsLossEstimator(nav.route);
    this.offline = new OfflineNav(nav.route, this.progress, this.position);
    // The driving IMU already runs while navigating: its magnitude only tells the estimator "stopped" vs "moving".
    this.tracking.imuTap = (t, m) => this.position?.onImu(t, m);
    void db.kvSet(STORED_ROUTE_KEY, serializeStoredRoute(nav.route, nav.destination, Date.now()));
    this.loadLaneMarkings(this.progress);
    roadWarnings.start(nav.route, true);
    this.arrivalSaid = false;
    this.rerouteSaid = false;
    this.speedOverSince = 0;
    this.speedWarned = false;
    this.lastSpeedWarnAt = 0;
    this.announcer = new HazardAnnouncer();
    roadWeather.reset();
    routeWeather.reset();
    roadKnowledge.reset();
    this.reeval = { startedAt: Date.now(), lastCheckAt: null, checks: 0, busy: isBusy(jamAhead(nav.route, 0)) };
    this.reevalMem = emptyMemory();
    this.corridorIds = new Set();
    this.live = nav.live ? new LiveDestination<NavRoute>({ lat: nav.destination.lat, lng: nav.destination.lng, prec: nav.live.area ? 'a' : 'p' }, nav.live.on) : null;
    const startedAt = Date.now();
    this.log = { startedAt, expectedS: nav.route.durationS, samples: [], routes: [nav.route], arrived: false };
    const ctx = etaContextOf(nav.route, startedAt);
    this.etaCtx = ctx;
    this.etaK = 1;
    void loadEtaCalibration().then(() => {
      if (this.etaCtx === ctx) this.etaK = etaCalibrationFactor(ctx);
    });
    const dest = nav.destination;
    void Promise.all([db.routeTraces(), db.kvGet<DriveSample[]>(DRIVE_SAMPLES_KEY, [])]).then(([traces, samples]) => {
      const fix = useApp.getState().fix;
      this.samples = samples;
      this.traces = traces;
      this.learned = fix && excludeList(getRouteOptions()).length === 0 ? learnedRoutes(traces, fix, dest, Date.now()) : [];
    });
    this.refreshHazards();
    useApp.getState().set({ freeDrive: false, nav: { ...nav, active: true, faster: null, autoSwitched: null } });
    this.onStart?.();
    this.tracking.setNavigating(true);
    let lastFixT = 0;
    let lastFixWall = Date.now();
    // GPS silent watchdog: stay dormant while real GPS fixes arrive (zero 1 Hz wakeups); only spin up 1 Hz
    // when GPS actually goes silent (>= 1.5 s) so GpsLossEstimator & ghostTick stay smooth without idle drain.
    const armWatchdog = () => {
      if (this.gpsWatchdog) clearTimeout(this.gpsWatchdog);
      this.gpsWatchdog = setTimeout(() => {
        this.gpsWatchdog = null;
        if (this.tick || !this.progress) return;
        this.tick = setInterval(() => {
          if (Date.now() - lastFixWall >= 1500) void this.onFix();
          if (AppState.currentState === 'active') ghostTick();
        }, 1000);
        void this.onFix();
        if (AppState.currentState === 'active') ghostTick();
      }, 1500);
    };
    armWatchdog();
    void ghostStart(useApp.getState().fix, dest);
    this.unsub = useApp.subscribe((s, prev) => {
      if (s.fix && s.fix.t !== lastFixT) {
        lastFixT = s.fix.t;
        lastFixWall = Date.now();
        if (this.tick) {
          clearInterval(this.tick);
          this.tick = null;
        }
        armWatchdog();
        void this.onFix();
        if (AppState.currentState === 'active') ghostTick();
      }
      if (s.hazards !== prev.hazards) {
        this.refreshHazards();
        if (s.nav?.active) this.corridorTrigger();
      }
    });
  }

  /** OSM lane dividers / road layout for the route's lane maneuvers, applied when they arrive (if still on that route). */
  private loadLaneMarkings(progress: RouteProgress): void {
    void laneMarkingsFor(progress.route).then((m) => {
      if (m.size > 0 && this.progress === progress) progress.setLaneMarkings(m);
    });
  }

  /** Resume a fresh stored route (D91) on foreground launch if no route is currently open and the phone is near it. */
  async restoreStoredRoute(): Promise<boolean> {
    if (AppState.currentState !== 'active' || useApp.getState().nav) return false;
    const gen = this.navGen;
    const raw = await db.kvGet<string | null>(STORED_ROUTE_KEY, null);
    if (gen !== this.navGen || AppState.currentState !== 'active' || useApp.getState().nav) return false;
    const stored = parseStoredRoute(raw, Date.now(), { storedMaxAgeMs: 4 * 3_600_000 });
    if (!stored) return false;
    const fix = useApp.getState().fix;
    if (fix) {
      // Skip stale routes when the user is already far from the stored corridor (> 2 km).
      const near = stored.route.geometry.some((pt, i) => i % 4 === 0 && haversineM(fix, pt) <= 2_000);
      if (!near) return false;
    }
    const dest = stored.destination as { name?: string; lat: number; lng: number };
    useApp.getState().set({
      nav: {
        route: stored.route,
        candidates: [{ route: stored.route, source: 'base', label: { kind: 'letter', letter: '' } }],
        destination: { name: dest.name ?? '', lat: dest.lat, lng: dest.lng },
        progress: null,
        active: false,
        rerouting: false,
      },
    });
    this.start();
    return true;
  }

  /** Latches, reset on every new navigation: "arrived" and "rerouting" are each spoken once. */
  private arrivalSaid = false;
  private rerouteSaid = false;
  private speedOverSince = 0;
  private speedWarned = false;
  private lastSpeedWarnAt = 0;

  end(): void {
    this.navGen++;
    roadWarnings.stop();
    routeWeather.reset();
    ghostStop();
    this.unsub?.();
    this.unsub = null;
    this.progress = null;
    this.offline = null;
    this.position = null;
    this.live = null;
    this.tracking.imuTap = null;
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    if (this.gpsWatchdog) clearTimeout(this.gpsWatchdog);
    this.gpsWatchdog = null;
    void db.kvSet(STORED_ROUTE_KEY, null);
    // A "still there?" prompt must not outlive the navigation (it also ends automatically on arrival).
    if (this.pendingConfirm !== null) this.confirmAnswer();
    const st = useApp.getState();
    const driven = st.nav?.route.geometry ?? [];
    const summary = this.summarize(st.nav?.destination ?? null);
    st.set(summary ? { nav: null, navSummary: summary } : { nav: null });
    this.tracking.setNavigating(false);
    void cleanupTemporaryRegions(driven);
  }

  /** Clears the end-of-navigation summary (the UI's dismiss). */
  dismissSummary(): void {
    useApp.getState().set({ navSummary: null });
  }

  /** Snapshot on arrival or a manual end after NAV_SUMMARY.minDrivenM; feeds the personal ETA calibration. */
  private summarize(dest: { name: string; lat: number; lng: number } | null): NavSummary | null {
    const log = this.log;
    this.log = null;
    this.etaCtx = null;
    this.etaK = 1;
    if (!log || !dest || log.samples.length < 2 || !shouldSummarize(navPathLengthM(log.samples), log.arrived)) return null;
    const st = useApp.getState();
    const summary = buildNavSummary({
      // Dev replays run on their own clock, ahead of the wall clock: the drive starts at its first fix then.
      startedAt: Math.max(log.startedAt, log.samples[0]!.t),
      endedAt: log.samples[log.samples.length - 1]!.t,
      samples: log.samples,
      events: st.liveEvents,
      routes: log.routes,
      expectedS: log.expectedS,
      destination: dest,
      places: st.places,
      hasCrew: st.crews.length > 0,
      arrived: log.arrived,
    });
    const c = summary.calibration;
    if (c) void recordEtaCalibration(c.context, c.expectedS, c.actualS);
    return summary;
  }

  /** Take the offered faster route (one tap, or automatically when settings.autoSwitchFaster). */
  acceptFaster(): void {
    const nav = useApp.getState().nav;
    const offer = nav?.faster;
    if (!nav || !offer) return;
    this.switchTo(offer.route);
  }

  dismissFaster(): void {
    const nav = useApp.getState().nav;
    if (!nav?.faster) return;
    this.reevalMem = dismiss(this.reevalMem, nav.faster, Date.now());
    useApp.getState().set({ nav: { ...nav, faster: null } });
  }

  dismissAutoSwitched(): void {
    const nav = useApp.getState().nav;
    if (nav?.autoSwitched) useApp.getState().set({ nav: { ...nav, autoSwitched: null } });
  }

  /** New route mid-trip; the announcer keeps what it already said. */
  private switchTo(route: NavRoute, autoSwitchedSavesS?: number, patch?: Pick<NavSession, 'destination' | 'live'>): void {
    const prevProgress = this.progress;
    this.progress = new RouteProgress(route);
    this.position?.setRoute(route);
    this.offline = new OfflineNav(route, this.progress, this.position ?? undefined);
    void db.kvSet(STORED_ROUTE_KEY, serializeStoredRoute(route, patch?.destination ?? useApp.getState().nav?.destination ?? route.geometry[route.geometry.length - 1]!, Date.now()));
    this.loadLaneMarkings(this.progress);
    roadWarnings.start(route, false);
    // Throttle: a fresh route that is immediately "off" must not trigger a burst of requests.
    if (prevProgress) this.progress.markRerouted(useApp.getState().fix?.t ?? Date.now());
    this.rerouteSaid = false;
    this.log?.routes.push(route);
    useApp.getState().set({
      nav: {
        ...useApp.getState().nav!,
        // A live destination move swaps route and destination in this one update (D140).
        ...patch,
        route,
        faster: null,
        rerouting: false,
        autoSwitched: autoSwitchedSavesS !== undefined ? { savesS: autoSwitchedSavesS, at: Date.now() } : null,
      },
    });
    this.reevalMem = emptyMemory();
    this.refreshHazards();
  }

  /** A live destination move (D140): one Directions call; the route waits in `live` until it may replace the current one. */
  private async requestLive(live: LiveDestination<NavRoute>, to: LiveTarget, fix: { lat: number; lng: number; speed: number | null; heading: number | null }, remainingS: number): Promise<void> {
    try {
      const routes = await directions(fix, to, (fix.speed ?? 0) >= 1.5 ? fix.heading : null, voiceLang(), excludeList(getRouteOptions()));
      const label = { kind: 'letter', letter: '' } as const;
      const best = recommend(
        routes.map((route) => ({ route, source: 'base' as const, label })),
        { learned: this.learned, samples: this.samples, now: Date.now(), hazardCostS: hazardCost, traces: this.traces, crew: crewBiases() },
      )[0];
      if (!best) throw new Error('no route');
      if (this.live === live) live.resolved(best.route, to, (best.route.durationS - remainingS) * this.etaK, Date.now());
    } catch {
      // Offline or quota: keep guiding to where they were; the next request waits longer.
      if (this.live === live) live.failed();
    }
  }

  /** Swap to the route to their new position, with destination and notice in the same update, and one short cue. */
  private swapLive(sw: LiveSwap<NavRoute>, vl: Lang): void {
    const nav = useApp.getState().nav;
    if (!nav?.live) return;
    const name = nav.live.name;
    this.arrivalSaid = false;
    this.switchTo(sw.route, undefined, {
      destination: { name: nav.destination.name, lat: sw.to.lat, lng: sw.to.lng },
      live: { ...nav.live, area: sw.to.prec !== 'p', moved: { at: Date.now(), deltaS: sw.deltaS } },
    });
    const d = liveDelta(sw.deltaS);
    say(`${tIn(vl, 'nav.live.movedSay', { name })} ${tIn(vl, d.key, { min: d.min })}`, 'guidance', [name]);
  }

  /**
   * Best route for the moment (D43): every 2–5 min (2 when traffic is bad ahead), or early on a new incident / jam on
   * the corridor; ≤ 2 Directions calls per check, ≤ REEVAL.maxPerTrip checks per trip.
   */
  private async maybeReevaluate(trigger: ReevalTrigger): Promise<void> {
    const s = useApp.getState();
    const nav = s.nav;
    const fix = s.fix;
    const p = nav?.progress;
    if (this.checking || !nav?.active || nav.rerouting || !s.online || !fix || !p || !this.progress) return;
    const now = Date.now();
    const route = nav.route;
    if (!shouldCheck(this.reeval, now, trigger, { s: remainingS(route, p.alongM), m: route.distanceM - p.alongM })) return;
    // Daily budget (D60): past the soft cap only incidents / jams ahead trigger a check, past the hard cap none.
    const level = budgetLevel('directions');
    if (level === 'off' || (level === 'lean' && trigger === 'timer')) {
      countSaved('directions');
      this.reeval = { ...this.reeval, lastCheckAt: now };
      return;
    }
    this.checking = true;
    this.reeval = { ...this.reeval, lastCheckAt: now, checks: this.reeval.checks + 1 };
    try {
      const exclude = excludeList(getRouteOptions());
      const movHeading = (fix.speed ?? 0) >= 1.5 ? fix.heading : null;
      const fresh = await directions(fix, nav.destination, movHeading, voiceLang(), exclude);
      const rest = remainingLine(route, p.alongM);
      let current = matchCurrent(fresh, rest);
      if (!current) {
        const q = currentRouteQuery([{ lat: fix.lat, lng: fix.lng }, ...rest.slice(1)], movHeading, exclude);
        current = q ? ((await directionsQuery(q, voiceLang()))[0] ?? null) : null;
      }
      if (!current || useApp.getState().nav?.route !== route) return;
      this.reeval = { ...this.reeval, busy: isBusy(jamAhead(current, 0)) };
      const alts = fresh.filter((r) => r !== current);
      const { offer, memory } = decideFaster(current, alts, { learned: this.learned, samples: this.samples, now: Date.now(), hazardCostS: hazardCost, traces: this.traces, crew: crewBiases() }, this.reevalMem);
      this.reevalMem = memory;
      if (!offer) return;
      if (useApp.getState().settings.autoSwitchFaster) {
        this.switchTo(offer.route, offer.savesS);
        sayAutoSwitched(offer.savesS);
      } else useApp.getState().set({ nav: { ...useApp.getState().nav!, faster: offer } });
    } catch {
      // Offline or quota: keep the current route; the next timer tick retries.
    } finally {
      this.checking = false;
    }
  }

  /** A new accident / closure / jam ahead on the corridor triggers an early check (reuses `this.onRoute`). */
  private corridorTrigger(): void {
    const along = useApp.getState().nav?.progress?.alongM ?? 0;
    let fresh = false;
    for (const h of this.onRoute) {
      if (h.alongM <= along || !['accident', 'closure', 'jam'].includes(h.hazard.type) || h.hazard.level === 'low') continue;
      if (!this.corridorIds.has(h.hazard.id)) {
        this.corridorIds.add(h.hazard.id);
        fresh = true;
      }
    }
    if (fresh) void this.maybeReevaluate('incident');
  }

  /** Answer to "still there?" (voice or one big tap). */
  confirmAnswer(): string | null {
    const id = this.pendingConfirm;
    this.pendingConfirm = null;
    for (const l of this.confirmListeners) l(null);
    return id;
  }

  refreshHazards(): void {
    const nav = useApp.getState().nav;
    if (!nav) return;
    // Winter road conditions are spoken once per stretch by the road-weather warning instead (D70).
    this.onRoute = useApp.getState().settings.hazardAlerts ? hazardsOnRoute(nav.route, useApp.getState().hazards).filter((h) => !isRoadConditionHazard(h.hazard)) : [];
  }

  private async onFix(): Promise<void> {
    const s = useApp.getState();
    const nav = s.nav;
    const fix = s.fix;
    if (!nav?.active || !fix || !this.progress) return;
    const vl = voiceLang();
    const progress = this.progress;
    // A repeated (stale) fix is fine: OfflineNav only takes new ones and otherwise asks the position source (D94).
    const off = withLang(vl, () => this.offline?.update({ fix, now: Date.now(), online: s.online }) ?? null);
    if (!off) return;
    const raw = off;
    // Estimated (tunnel): guidance, voice and hazards continue; nothing that needs a real position runs on it.
    const est = off.estimate ?? null;
    const at = est?.fix ?? fix;
    // Displayed ETA: the router's remaining time × the personal calibration (1 until ≥ 3 similar drives).
    const p = this.etaK === 1 ? raw : { ...raw, remainingS: raw.remainingS * this.etaK, eta: at.t + raw.remainingS * this.etaK * 1000 };
    if (this.log && !est) {
      const prevSample = this.log.samples.at(-1);
      const stationaryDup =
        prevSample !== undefined &&
        (fix.speed ?? 0) < 0.5 &&
        fix.t - prevSample.t < 10_000 &&
        haversineM(prevSample, fix) < 2;
      // Only new fixes: a stored one from before the start, or a late batch, would invent distance and time.
      const fresh = prevSample ? fix.t > prevSample.t : fix.t >= this.log.startedAt - 30_000;
      if (fresh && !stationaryDup) {
        this.log.samples.push({ t: fix.t, lat: fix.lat, lng: fix.lng, speed: fix.speed, limitKph: p.limitKph });
      }
      if (p.arrived) this.log.arrived = true;
    }
    useApp.getState().set({ nav: { ...nav, progress: p }, limitKph: p.limitKph });
    const steps = nav.route.steps;
    const names = p.speak.length ? [0, 1, 2].flatMap((k) => namesFromStep(steps[p.stepIndex + k])) : undefined;
    // Mapbox's own arrival line (the last voice instruction before the arrive step) counts as the arrival announcement.
    const finalLine = steps.length >= 2 ? steps[steps.length - 2]!.voice.at(-1)?.announcement : undefined;
    if (off.notice) say(tIn(vl, 'nav.offRouteStored'), 'guidance');
    for (const text of p.speak) {
      say(text, 'guidance', names);
      if (finalLine !== undefined && text.startsWith(finalLine)) this.arrivalSaid = true;
    }
    if (s.settings.hazardAlerts) {
      for (const a of this.announcer.update(this.onRoute, p.alongM, p.next?.distanceM ?? null, { selfId: ownReports.selfId, now: Date.now(), lastOwnReportAt: ownReports.lastAt, ownIds: ownReports.anonIds })) {
        if (a.kind === 'announce') {
          say(tIn(vl, 'hz.ahead', { type: tIn(vl, `hz.${a.hazard.type}`), dist: formatDistance(a.distanceM, vl) }), 'alert');
          platform.haptics.play('warning');
          const ul = s.settings.lang;
          bubbleAlert({ kind: 'hazard', id: a.hazard.id, title: tIn(ul, 'hz.ahead', { type: tIn(ul, `hz.${a.hazard.type}`), dist: formatDistance(a.distanceM, ul) }) });
        } else if (!est) {
          // "Still there?" only at a real position: an estimate may be off, and a "no" would clear a real hazard.
          this.pendingConfirm = a.hazard.id;
          for (const l of this.confirmListeners) l(a.hazard.id);
          say(tIn(vl, 'nav.stillThere'), 'alert');
        }
      }
    }
    const rwn = s.settings.hazardAlerts ? roadWarnings.update(p.alongM, Math.max(0, at.speed ?? 0), s.settings.roadWarn ?? {}, Date.now()) : null;
    if (rwn) {
      const type = tIn(vl, `rwarn.${rwn.kind}`, { kph: rwn.speedKph ?? 0 });
      say(tIn(vl, 'hz.ahead', { type, dist: formatDistance(rwn.distanceM, vl) }), 'alert');
      platform.haptics.play('warning');
    }
    const xb = s.settings.hazardAlerts ? roadWarnings.crossing(p.alongM, s.hazards) : null;
    if (xb) {
      say(tIn(vl, xb.speechKey, xb.params), 'advisory', [xb.params.name, ...(xb.params.alt ? [xb.params.alt] : [])]);
      platform.haptics.play('warning');
    }
    const rw = s.settings.hazardAlerts ? roadWeather.update(nav.route, s.hazards, p.alongM, Date.now()) : null;
    if (rw) {
      const type = tIn(vl, `rw.${rw.zone.category}`);
      say(rw.distanceM > 0 ? tIn(vl, 'hz.ahead', { type, dist: formatDistance(rw.distanceM, vl) }) : tIn(vl, 'rw.here', { type }), 'alert');
      platform.haptics.play('warning');
    }
    if (s.settings.hazardAlerts && !est) {
      const rk = roadKnowledge.update(fix, roadWeather.slipperyAt(p.alongM), Date.now());
      if (rk) {
        const key = rk.kind === 'brake' ? (rk.slippery ? 'rk.brakeIcy' : 'rk.brake') : rk.kind === 'wait' ? 'rk.wait' : 'rk.park';
        say(tIn(vl, key, { name: rk.name ?? tIn(vl, 'rk.someone') }), 'alert');
      }
    }
    const wxs = s.settings.weatherRoute ? routeWeather.severe(p.alongM) : null;
    if (wxs) {
      say(tIn(vl, 'hz.ahead', { type: tIn(vl, `wx.${wxs.kind}`), dist: formatDistance(wxs.distanceM, vl) }), 'alert');
      platform.haptics.play('warning');
    }
    const bw = s.settings.hazardAlerts ? roadWeather.border(nav.route, p.alongM, Date.now()) : null;
    if (bw) say(tIn(vl, bw.minutes > 0 ? 'border.wait' : 'border.none', { name: bw.office, min: bw.minutes }), 'alert', [bw.office]);
    // Spoken speeding warning (sustained > limit + 8 km/h for 3 s; unconditional 45 s cooldown).
    if (s.settings.hazardAlerts && !est && p.limitKph !== null && p.limitKph > 0) {
      const kph = Math.max(0, at.speed ?? 0) * 3.6;
      const nowMs = Date.now();
      if (kph > p.limitKph + 8) {
        if (this.speedOverSince === 0) this.speedOverSince = nowMs;
        if (nowMs - this.speedOverSince >= 3_000 && nowMs - this.lastSpeedWarnAt >= 45_000) {
          this.speedWarned = true;
          this.lastSpeedWarnAt = nowMs;
          say(tIn(vl, 'nav.slowDown'), 'alert');
          platform.haptics.play('warning');
        }
      } else {
        this.speedOverSince = 0;
        if (kph <= p.limitKph + 3) this.speedWarned = false;
      }
    } else {
      this.speedOverSince = 0;
    }
    // Live crewmate destination (D140): only on real fixes; it never claims a position their presence does not give.
    const lv = this.live && !est && nav.live
      ? this.live.tick({
          now: Date.now(),
          me: { lat: fix.lat, lng: fix.lng, speed: fix.speed },
          remainingM: raw.remainingM,
          remainingS: raw.remainingS,
          nextManeuverM: p.next?.distanceM ?? null,
          routeArrived: p.arrived || p.finished,
          busy: this.rerouteInFlight || this.checking || p.offRoute || !s.online,
          budget: budgetLevel('directions'),
          friend: s.allFriends[nav.live.friendId],
        })
      : null;
    if (lv?.arrival === 'arrived') {
      if (!this.arrivalSaid) say(tIn(vl, 'nav.arrived'), 'guidance');
      this.arrivalSaid = true;
      if (this.log) this.log.arrived = true;
      this.end();
      return;
    }
    if (lv?.swap) {
      this.swapLive(lv.swap, vl);
      return;
    }
    if (lv?.request && this.live) void this.requestLive(this.live, lv.request, fix, raw.remainingS);
    if ((p.arrived || p.finished) && lv?.arrival !== 'suppress') {
      if (!this.arrivalSaid) {
        this.arrivalSaid = true;
        say(tIn(vl, 'nav.arrived'), 'guidance');
      }
      if (p.finished) this.end();
      return;
    }
    if (!p.offRoute) this.rerouteSaid = false;
    if (p.shouldReroute && !useApp.getState().online) {
      // Offline (D79): Directions cannot answer and there is no on-device router. Keep guiding on the last route
      // without "rerouting" speech; the map's offline chip shows why. Only the short throttle (no growing backoff), so
      // the reroute comes within seconds of the network returning.
      this.progress.markRerouted(fix.t);
      return;
    }
    if (p.shouldReroute && !this.rerouteInFlight) {
      this.rerouteInFlight = true;
      this.progress.markRerouted(fix.t);
      useApp.getState().set({ nav: { ...useApp.getState().nav!, rerouting: true } });
      if (!this.rerouteSaid) {
        this.rerouteSaid = true;
        say(tIn(vl, 'nav.rerouting'), 'guidance');
      }
      // Live destination: the call counts for its interval and goes to a confirmed move, if any (no extra call).
      const live = nav.live?.on ? this.live : null;
      const liveTo = live && nav.live ? live.offRouteTarget(Date.now(), s.allFriends[nav.live.friendId]) : null;
      const target = liveTo ? { name: nav.destination.name, lat: liveTo.lat, lng: liveTo.lng } : nav.destination;
      try {
        const routes = await directions(fix, target, (fix.speed ?? 0) >= 1.5 ? fix.heading : null, voiceLang(), excludeList(getRouteOptions()));
        const cur = useApp.getState().nav;
        if (!cur?.active) return;
        // Same ranking as the preview and the re-evaluation (no extra calls): not just Directions' first answer.
        const label = { kind: 'letter', letter: '' } as const;
        const best = recommend(
          routes.map((route) => ({ route, source: 'base' as const, label })),
          { learned: this.learned, samples: this.samples, now: Date.now(), hazardCostS: hazardCost, traces: this.traces, crew: crewBiases() },
        )[0];
        if (best && this.progress === progress) {
          this.switchTo(best.route, undefined, liveTo && cur.live ? { destination: target, live: { ...cur.live, area: liveTo.prec !== 'p' } } : undefined);
          if (liveTo && this.live === live) live?.rerouted(liveTo);
        } else if (!best) throw new Error('no route');
      } catch {
        // Keep guiding on the old route; retry with backoff.
        // Backoff counts from when the request failed, not from the fix that triggered it.
        if (this.progress === progress) progress.markRerouteFailed(useApp.getState().fix?.t ?? fix.t);
        const cur = useApp.getState().nav;
        if (cur) useApp.getState().set({ nav: { ...cur, rerouting: false } });
      } finally {
        this.rerouteInFlight = false;
      }
      return;
    }
    const offer = useApp.getState().nav?.faster;
    if (offer && Date.now() >= offer.expiresAt) this.dismissFaster();
    // A re-evaluation asks Directions from the last real fix: not while that fix is stale behind an estimate.
    if (!est) void this.maybeReevaluate('timer');
  }
}

/** Commute Vault: persists the last 10 complete routes (~350 KB cap) for offline/underground-garage departures. */
const VAULT_KEY = 'navVault.v1';
const VAULT_MAX_ENTRIES = 10;
const VAULT_MAX_AGE_MS = 30 * 86_400_000;
const VAULT_MAX_BYTES = 350_000;
type VaultEntry = { key: string; at: number; candidates: RouteCandidate[] };
let vaultChain: Promise<void> = Promise.resolve();

function saveToVault(key: string, candidates: RouteCandidate[], now: number): Promise<void> {
  const run = vaultChain.then(async () => {
    try {
      const raw = await db.kvGet<unknown>(VAULT_KEY, []);
      const prev = Array.isArray(raw) ? (raw as VaultEntry[]) : [];
      const next = [{ key, at: now, candidates }, ...prev.filter((e) => e && e.key !== key && now - e.at < VAULT_MAX_AGE_MS)].slice(0, VAULT_MAX_ENTRIES);
      while (next.length > 1 && JSON.stringify(next).length > VAULT_MAX_BYTES) next.pop();
      if (JSON.stringify(next).length <= VAULT_MAX_BYTES) await db.kvSet(VAULT_KEY, next);
    } catch {
      // non-fatal
    }
  });
  vaultChain = run.catch(() => undefined);
  return run;
}

async function loadFromVault(key: string, now: number): Promise<RouteCandidate[] | null> {
  try {
    const raw = await db.kvGet<unknown>(VAULT_KEY, []);
    if (!Array.isArray(raw)) return null;
    const hit = (raw as VaultEntry[]).find((e) => e && e.key === key && now - e.at < VAULT_MAX_AGE_MS && Array.isArray(e.candidates) && e.candidates.length > 0);
    return hit ? hit.candidates : null;
  } catch {
    return null;
  }
}

/** Settings "Test voice": a sample instruction with mixed-language road names, ignoring the mute setting. */
export async function speakTest(): Promise<void> {
  await refreshVoices();
  say(tIn(voiceLang(), 'set.voiceSample'), 'test', ['Cameron Street', 'Rue de la Gare', 'Avenue de la République']);
}
