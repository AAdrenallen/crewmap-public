import { DeadReckonGate } from '@crewmap/shared/motion';
import { AppState } from 'react-native';
import { platform, LocationRequestGate, ProfileGovernor, type ActivityReading, type Fix, type SamplingProfile, type StepCounter } from '@crewmap/platform';
import {
  DrivingPipeline,
  RoadDepartureDetector,
  type RoadDeparture,
  markPassenger,
  type Activity,
  type ImuSample,
  type RiskyEvent,
  type Trip,
} from '@crewmap/shared/driving';
import type { RoughCell } from '@crewmap/shared/insight';
import { haversineM, type LatLng } from '@crewmap/shared/geo';
import {
  addDriveSample,
  driveSample,
  traceOfTrip,
  type DriveSample,
  type PreviewRecord,
} from '@crewmap/shared/navigation';
import {
  ArrivalDetector,
  ProximityMoments,
  subscribersFor,
  type ArrivalEvent,
  type Place,
} from '@crewmap/shared/places';
import { cellKey, StayDetector, StrideModel, WalkTracker, type StrideState, type WalkSummary } from '@crewmap/shared/stats';
import { lang, t } from '@crewmap/shared/i18n';
import { formatDistance, formatKm } from '@crewmap/shared/units';
import { BATTERY_PUBLISH_GAP_MS, LowBatLastKnownLatch, batteryChanged, presenceFreshAt, utf8, type Presence } from '@crewmap/p2p';
import { alertBurstMs, atHomePlace, carriedBy, idleEveryMs, pickWakeFix, PRESENCE_CADENCE, presenceEveryMs, stationaryHold } from '@crewmap/shared/location';
import * as db from './db';
import { hasMapboxToken, matchLimits, reverseCity } from './mapbox';
import { budgetLevel, countSaved } from './apiBudget';
import { LimitCache } from '@crewmap/shared/speedLimits';
import { fetchOsmMaxspeed } from '@crewmap/hazards';
import type { Crews } from './crews';
import { notify, syncNotificationLocale } from './notify';
import { bubbleAlert } from './alertBubble';
import { externalEta } from './externalStatus';
import { useApp } from './store';
import { GhostHeartbeat } from './ghostHeartbeat';
import { rememberCenter } from './lastCenter';
import { overlayShowing } from './overlay';
import { useDriveAlong } from './companions';
import { recordError } from './errorLog';
import { postRideCards } from './rideCard';
import { headingToMe, type EtaView } from '@crewmap/shared/etaRefresh';
import { exploreFix } from './explore';
import { checkInActivity, checkInCrash, checkInDeparture, checkInFix, restoreWatchHome, startCheckIn, watchHomeFix } from './checkIn';
import { sosCrashSpike, sosFix } from './sos';
import { forgetParkedFromTrip, parkingFix, parkingTick, parkingTripEnded, parkingTripStarted } from './parking';
import { mergeDriveRoughness, recordTripInsights } from './tripInsights';
import { recordRiskingIt } from './riskingIt';
import { roadKnowledge } from './roadKnowledge';
import { isCopilotPassenger, presenceFix } from './copilotGate';

/** On-device route learning: drives of previewed routes (actual vs predicted) and the last preview. */
export const DRIVE_SAMPLES_KEY = 'routeDrives';
export const LAST_PREVIEW_KEY = 'routeLastPreview';
const LIMIT_CACHE_KEY = 'limitCache.v1';
const ARRIVALS_INSIDE_KEY = 'arrivalsInside';
const STRIDE_KEY = 'strideModel.v1';
const LEGACY_STRIDE_KEY = 'walkStrideM';
/** A fix older than this when processed is not paired with the step count. */
const STEP_PAIR_MS = 3000;
/** Walking profile's background batch window (platform location profiles' deferredUpdatesInterval). */
const WALKING_BATCH_MS = 60_000;
/** More places than the smallest OS cap (iOS 20): register the nearest, re-sorted after this move. */
const FENCE_RESORT_M = 2000;

/** Presence cadence by state while a friend has the app open (docs/BATTERY.md). */
const PRESENCE_EVERY_MS: Record<SamplingProfile, number> = {
  navigating: 4000,
  driving: 5000,
  walking: 30_000,
  still: 300_000,
};
/** ...and while nobody is watching (viewer demand, protocol 4): a friend opening the app gets a fresh one at once. */
const PRESENCE_UNWATCHED_MS: Record<SamplingProfile, number> = {
  // Nobody has the app open: the ETA rides along at the driving cadence (a viewer opening the app gets one at once).
  navigating: 15_000,
  driving: 15_000,
  walking: 120_000,
  still: 900_000,
};
/** Watched driving presence: extra sends on dead-reckoning drift (heartbeats stay PRESENCE_EVERY_MS). */
const WATCHED_LIVE = { minGapMs: 2000, errM: 10, errDeg: 20, headingMinMps: 5, heartbeatMovingMs: Infinity, heartbeatStillMs: Infinity };
const motionFix = (f: Fix) => ({ t: f.t, lat: f.lat, lng: f.lng, speed: f.speed, heading: f.heading });
const SIGNIFICANT_MOVE_M = 100;
/** Housekeeping tick (trip end, heartbeat presence, ETAs, friends near): slower while still. */
const TICK_MS: Record<SamplingProfile, number> = {
  navigating: 30_000,
  driving: 30_000,
  walking: 30_000,
  still: 120_000,
};
/** Activity Recognition sampling: transitions (enter vehicle/walking) still arrive at once while still. */
const ACTIVITY_MS: Record<SamplingProfile, number> = {
  navigating: 10_000,
  driving: 10_000,
  walking: 10_000,
  still: 120_000,
};
/** Still: an exit fence around where we stopped catches movement the activity classifier misses. */
const HERE_FENCE = { id: 'crewmap-here', radiusM: 150 };
const DEMAND_MIN_GAP_MS = 15_000;
/** More OS location (re)starts than this per minute is a restart loop (status-bar icon flicking): log it. */
const CHURN_STARTS_PER_MIN = 3;
const CHURN_LOG_GAP_MS = 10 * 60_000;

/**
 * Background pipeline: fixes + activity + IMU + screen → trips with risky events, walks, visits, arrivals, proximity
 * moments, speed limit, and presence publishing with adaptive sampling.
 */
/** Pending-start retry gap (D131): 20 s, doubling per refusal up to 10 min. */
const RETRY_GAP_MIN_MS = 20_000;
const RETRY_GAP_MAX_MS = 600_000;

export class Tracking {
  private pipeline: DrivingPipeline;
  /** D105 battery-saver ghost heartbeat. */
  private hb: GhostHeartbeat;
  private arrivals = new ArrivalDetector([]);
  private readonly stride = new StrideModel();
  private readonly walks = new WalkTracker(this.stride);
  private stays = new StayDetector();
  private moments = new ProximityMoments();
  private near = new ProximityMoments({ friendsNearM: 500 });
  private nearM = 500;
  private profile: SamplingProfile = 'still';
  private here: { lat: number; lng: number } | null = null;
  private lastDemandAt = 0;
  /** Hysteresis on profile changes: classifier flaps never restart the OS location request. */
  private gov = new ProfileGovernor();
  private govTimer: ReturnType<typeof setTimeout> | null = null;
  private lastChurnLogAt = 0;
  /** Engine lifecycle hook (radio governor). */
  onProfileChange: (p: SamplingProfile) => void = () => undefined;
  /** Engine hook: make sure the radio is open before an outgoing alert. */
  beforeSend: () => Promise<void> = async () => undefined;
  /** Engine hook: background fix wake-up (used on iOS without APNs push for quick Nostr catch-up). */
  onBackgroundFix: () => void = () => undefined;
  private lastPresenceAt = 0;
  private lastPresencePos: { lat: number; lng: number } | null = null;
  /** A due update could not go out while offline: publish as soon as the network is back. */
  private missedOffline = false;
  private recent: Fix[] = [];
  private imuBuf: ImuSample[] = [];
  private driveRough = new Map<string, RoughCell>();
  private lastLimitAt = 0;
  private limits: Promise<LimitCache> | null = null;
  private limitsSavedAt = 0;
  private limitsDirty = false;
  private stopImu: (() => void) | null = null;
  /** Navigation's GPS-loss estimator listens to the driving IMU stream here (D94); no extra sensor. */
  imuTap: ((t: number, magnitude: number) => void) | null = null;
  private offs: (() => void)[] = [];
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  /** Location start was refused (background start restriction); retried on the next foreground. */
  private locationPending = false;
  /** The deferral is recorded once per pending stretch (info, not a dev console warning: it is expected on Android 12+). */
  private deferLogged = false;
  private retrySub: { remove(): void } | null = null;

  private retryLocationWhenActive(): void {
    if (this.retrySub) return;
    this.retrySub = AppState.addEventListener('change', (s) => {
      if (s !== 'active' || !this.locationPending) return;
      this.retrySub?.remove();
      this.retrySub = null;
      void this.startLocation(this.profile);
    });
  }
  private lastStartAt = 0;
  private starting = false;
  /** Between start() and stop(): late retries (in-flight fixes, transitions) never restart location after a stop. */
  private running = false;
  /** Doubles on each refusal (an OEM that always refuses is asked ever less often), reset on success. */
  private retryGapMs = RETRY_GAP_MIN_MS;
  /**
   * A fix or activity transition just arrived (on the emulator a fix delivery let the backgrounded service start, D129),
   * so a refused switch, e.g. a cold JS start that outlived the transition's window, is retried now rather than only
   * at the next foreground. Only the location request: timers, activity and geofences stay as they are.
   */
  private retryPendingOnDelivery(): void {
    if (!this.running) return;
    if (!LocationRequestGate.retryDue(this.locationPending, this.starting, this.lastStartAt, Date.now(), this.retryGapMs))
      return;
    void this.startLocation(this.profile);
  }
  private tripStartFix: Fix | null = null;
  private drivingHomeSent = false;
  private battery = { level: null as number | null, charging: false };
  private readonly lowBatLatch = new LowBatLastKnownLatch();
  private lowBatInFlight = false;
  private lowBatPending = false;
  private lastMinimalTickAt = 0;
  private lastPresenceBat: { level: number | null; charging: boolean } | null = null;
  private lastRiskAt = 0;
  private lastBatteryPushAt = 0;
  private lastResumeAt = 0;
  private lastReconnectAt = 0;
  /** The last published fix (D128: a coarse still fix republishes it rather than replacing it). */
  private lastPresenceFix: Fix | null = null;
  /** The here exit fence is registered with the OS; location services are on (both refreshed on wakes). */
  private hereArmed = false;
  private servicesOn = true;
  /** GPS swerve-and-abrupt-stop detector (D128). */
  private readonly departure = new RoadDepartureDetector();
  /** Alert burst (D126): fast publishing until this time; a crash also holds the driving request until crashBurstUntil. */
  private burstUntil = 0;
  private crashBurstUntil = 0;
  private lastBurstPublishAt = 0;
  private burstTimer: ReturnType<typeof setTimeout> | null = null;
  /** Phone-handling: unlocked + interactive while moving counts as touches every 2 s. */
  private unlockedSince: number | null = null;
  private activityConfidence = 100;
  private lastGeofenceSetAt = 0;

  constructor(
    private readonly net: Crews,
    private readonly myPlaces: () => Place[],
  ) {
    this.hb = new GhostHeartbeat(
      () => this.relevantPlaces(),
      async (p) => {
        await this.beforeSend();
        await this.net.publishPresence(p);
      },
      () => this.battery,
      () => void this.applyProfile(this.profile, true),
    );
    this.pipeline = new DrivingPipeline(
      { newId: () => `trip-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}` },
      {
        onTripStarted: (startedAt) => this.onTripStarted(startedAt),
        onEvent: (e) => this.onEvent(e),
        onTripEnded: (trip) => void this.onTripEnded(trip),
      },
    );
  }

  async start(): Promise<void> {
    this.running = true;
    // Before any fix can start a walk (queued background batches are delivered at subscribe).
    if (!this.walks.active)
      this.stride.load(await db.kvGet<StrideState | number | null>(STRIDE_KEY, null).catch(() => null) ?? (await db.kvGet<number | null>(LEGACY_STRIDE_KEY, null).catch(() => null)));
    platform.wake.setSharingEnabled(true);
    let activitySeen = false;
    const onActivity = (a: ActivityReading): void => {
      activitySeen = true;
      this.pipeline.activity(a);
      checkInActivity(a);
      this.activityConfidence = a.confidence;
      // Android repeats the same activity every ~10 s: re-setting it would notify every store subscriber.
      if (useApp.getState().activity !== a.activity) useApp.getState().set({ activity: a.activity });
      void this.hb.onMoving(a.activity === 'automotive' || a.activity === 'walking' || a.activity === 'running' || a.activity === 'cycling');
      void this.adaptProfile().then(() => this.retryPendingOnDelivery());
    };
    this.offs.push(
      platform.location.onFixes((fixes) => void this.onFixes(fixes)),
      platform.motion.onActivity(onActivity),
      platform.screen.onChange((e) => {
        if (e.kind === 'unlocked' || (e.kind === 'screenOn' && !platform.screen.current().locked))
          this.unlockedSince ??= e.t;
        if (e.kind === 'screenOff') this.unlockedSince = null;
      }),
      platform.geofence.onEvent((e) => {
        // Registering fences fires an initial "enter" for every fence we're inside (INITIAL_TRIGGER_ENTER). For the
        // "here" fence (or any fence within 5 s of registration), ignore initial enters to avoid indoor GNSS loops.
        if (e.id === HERE_FENCE.id && e.kind !== 'exit') return;
        if (e.kind === 'enter' && Date.now() - this.lastGeofenceSetAt < 5000) return;
        // Left where we stopped: a paused iOS request must come back now, not after ~500 m of significant change.
        if (e.id === HERE_FENCE.id) this.resumeLocation();
        // Fences registered together fire together: one GNSS fix answers all of them, and a fix this fresh was already
        // run through onFixes (arrivals included).
        const last = useApp.getState().fix;
        const fresh = !!last && Date.now() - last.t < 15_000 && last.accuracy <= 50;
        const first = !this.fenceFix;
        this.fenceFix ??= (fresh
          ? Promise.resolve(null)
          : platform.location.current(this.profile === 'still' || this.profile === 'walking' ? { coarse: true, timeoutMs: 8000 } : undefined)
        ).finally(() => (this.fenceFix = null));
        void this.fenceFix.then(async (f) => {
          if (!this.running) return;
          if (f && first) await this.onFixes([f]);
          // Left the "here" fence but the classifier still says still: re-arm it where we are now.
          if (e.id === HERE_FENCE.id && this.profile === 'still') await this.armHere(true);
        });
      }),
      platform.power.onBattery((b) => {
        this.battery = b;
        if (b.charging) this.lowBatPending = false;
        void this.hb.refresh();
        const now = Date.now();
        // D134: phone dropped < 5% unplugged — send one final precise last-known fix (bypasses normal gap & minimal mode).
        if (!useApp.getState().settings.ghost && this.lowBatLatch.update(b) && !this.lowBatInFlight) {
          void this.broadcastLowBatLastKnown();
          return;
        }
        // Charger plugged/unplugged or a low-battery line crossed: friends act on that, so it goes out now even
        // while still in the background (opens the radio briefly); ordinary drain waits for the normal cadence.
        // Offline: nothing can go out, so never open the radio for it (it rides the reconnect publish).
        if (useApp.getState().online && batteryChanged(this.lastPresenceBat, b) && now - this.lastBatteryPushAt > BATTERY_PUBLISH_GAP_MS) {
          this.lastBatteryPushAt = now;
          void this.beforeSend()
            .then(() => {
              const f = useApp.getState().fix;
              return f ? this.maybePresence(f, { batteryPush: true }) : undefined;
            })
            .catch(() => undefined);
        }
      }),
      // Back online: send the queued trail and a current position now, not at the next (up to 15 min) cadence.
      useApp.subscribe((s, prev) => {
        if (!s.online || prev.online || !this.net.started) return;
        const now = Date.now();
        if (this.lowBatPending && !this.battery.charging) {
          this.lowBatPending = false;
          void this.broadcastLowBatLastKnown();
          return;
        }
        if (now - this.lastReconnectAt < DEMAND_MIN_GAP_MS) return;
        this.lastReconnectAt = now;
        void this.net.catchUp().catch(() => undefined);
        // An update missed in a dead zone goes out at once; a Wi-Fi↔cell flap with nothing missed only follows the cadence.
        if (this.missedOffline) void this.publishNow();
        else {
          const f = useApp.getState().fix;
          if (f) void this.maybePresence(f);
        }
      }),
      this.net.onDemand(() => this.onDemand()),
    );
    this.battery = await platform.power.battery();
    await startCheckIn(this.net, () => this.relevantPlaces(), () => this.beforeSend());
    void restoreWatchHome();
    for (const id of await db.kvGet<string[]>(ARRIVALS_INSIDE_KEY, []).catch(() => [])) this.arrivals.seed(id, true);

    this.gov.set('still', Date.now());
    await this.applyProfile('still', true);
    await this.registerGeofences();
    // Started by movement (D129: a transition woke a killed process) or just after it: act on it now, not at the next one.
    const last = platform.motion.lastActivity();
    if (!activitySeen && last && last.activity !== 'still' && last.activity !== 'unknown' && Date.now() - last.t < 120_000)
      onActivity(last);
    // Show our own marker right away; try the OS's free lastKnown() first so cold/headless boots don't force a GNSS lock.
    if (!useApp.getState().fix) {
      const f =
        (await platform.location.lastKnown(15 * 60_000).catch(() => null)) ??
        (await platform.location
          .current(AppState.currentState !== 'active' || this.profile === 'still' ? { coarse: true, timeoutMs: 8000 } : undefined)
          .catch(() => null));
      if (f && !useApp.getState().fix) {
        useApp.getState().set({ fix: f });
        if (this.profile === 'still' && f.accuracy <= HERE_FENCE.radiusM) void this.armHere(true);
      }
    }
  }

  /** Settings toggle flipped (D105). */
  heartbeatRefresh(): void {
    void this.hb.refresh();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.locationPending = false;
    this.lowBatPending = false;
    this.lowBatLatch.reset();
    this.retryGapMs = RETRY_GAP_MIN_MS;
    for (const o of this.offs) o();
    this.offs = [];
    this.retrySub?.remove();
    this.retrySub = null;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.govTimer) clearTimeout(this.govTimer);
    this.govTimer = null;
    if (this.burstTimer) clearTimeout(this.burstTimer);
    this.burstTimer = null;
    this.departure.reset();
    this.stopImu?.();
    this.stopImu = null;
    this.steps?.stop();
    this.steps = null;
    for (const trip of this.pipeline.flush()) await this.onTripEnded(trip);
    await platform.location.stopBackground();
    await platform.motion.stopActivity().catch(() => undefined);
    platform.wake.setSharingEnabled(false);
  }

  /** OS geofences wake the app near places that matter (mine + friends' shared places I'm subscribed to as target). */
  async registerGeofences(): Promise<void> {
    const places = this.relevantPlaces();
    this.arrivals.setPlaces(places);
    // Arrivals are decided in software for every place on every fix; OS fences only wake us, and the OS caps them
    // (iOS 20, Android 100), so the nearest go first.
    const at = useApp.getState().fix;
    this.fenceCenter = at ? { lat: at.lat, lng: at.lng } : null;
    const near = at ? [...places].sort((a, b) => haversineM(at, a) - haversineM(at, b)) : places;
    const fences = near.map((p) => ({ id: p.id, lat: p.lat, lng: p.lng, radiusM: p.radiusM }));
    if (this.here)
      fences.unshift({
        id: HERE_FENCE.id,
        lat: this.here.lat,
        lng: this.here.lng,
        radiusM: HERE_FENCE.radiusM,
      });
    this.lastGeofenceSetAt = Date.now();
    // "Vouched for" (D128) needs the exit fence really registered, not just wanted.
    this.hereArmed = (await platform.geofence.set(fences).then(() => true).catch(() => false)) && this.here !== null;
  }

  get currentProfile(): SamplingProfile {
    return this.profile;
  }

  /** A friend opened the app while nobody was watching: send a fresh position now (rate-limited). */
  private onDemand(): void {
    const now = Date.now();
    if (now - this.lastDemandAt < DEMAND_MIN_GAP_MS) return;
    this.lastDemandAt = now;
    void this.publishNow();
  }

  /** Arm (still) or drop (moving) the exit fence around the current position. */
  private async armHere(on: boolean): Promise<void> {
    const fix = useApp.getState().fix;
    const next = on && fix ? { lat: fix.lat, lng: fix.lng } : null;
    if (!next && !this.here) return;
    // Already armed about here: re-registering would only fire the fences' initial triggers again.
    if (next && this.here && haversineM(next, this.here) < HERE_FENCE.radiusM / 3) return;
    this.here = next;
    await this.registerGeofences();
  }

  private relevantPlaces(): Place[] {
    const mine = this.myPlaces();
    const shared = this.net.doc.sharedPlaces();
    const byId = new Map<string, Place>();
    for (const p of [...mine, ...shared]) byId.set(p.id, p);
    return [...byId.values()];
  }

  setNavigating(on: boolean): void {
    if (this.govTimer) {
      clearTimeout(this.govTimer);
      this.govTimer = null;
    }
    if (on) {
      // Explicit user action: applies at once (the governor treats entering navigation as urgent).
      this.gov.set('navigating', Date.now());
      void this.applyProfile('navigating');
      return;
    }
    // Delegate leaving navigation to adaptProfile (ProfileGovernor treats leaving 'navigating' as urgent
    // while preserving co-pilot passenger / candidate / walking / automotive states cleanly).
    void this.adaptProfile();
  }

  private async adaptProfile(): Promise<void> {
    const st = useApp.getState();
    const want: SamplingProfile =
      st.nav?.active || st.freeDrive
        ? 'navigating'
        : this.pipeline.state !== 'idle' || Date.now() < this.crashBurstUntil
          ? 'driving'
          : st.activity === 'walking' || st.activity === 'running' || st.activity === 'cycling'
            ? 'walking'
            : st.activity === 'automotive' && this.activityConfidence >= 60
              ? 'driving'
              : 'still';
    // Co-pilot passenger (D107): Android drops to 'still' (background ping stays alive); iOS keeps low-power 'walking'
    // updates so iOS doesn't freeze the 25 s copilot-ping timer within seconds of switching apps.
    const next: SamplingProfile = isCopilotPassenger() ? (platform.os === 'ios' ? 'walking' : 'still') : want;
    const r = this.gov.propose(next, Date.now());
    if (r.apply) {
      if (this.govTimer) clearTimeout(this.govTimer);
      this.govTimer = null;
      await this.applyProfile(r.apply);
    } else if (r.dueAt !== null && !this.govTimer) {
      // A pending change takes effect once it has held; re-check then even if no new signal arrives.
      this.govTimer = setTimeout(() => {
        this.govTimer = null;
        void this.adaptProfile();
      }, Math.max(1000, r.dueAt - Date.now()));
    }
  }

  private async applyProfile(p: SamplingProfile, force = false): Promise<void> {
    if (!this.running) return;
    if (p === this.profile && !force) return;
    const prev = this.profile;
    this.profile = p;
    await this.startLocation(p);
    if (!this.running || this.profile !== p) return;
    if (force || TICK_MS[p] !== TICK_MS[prev] || !this.tickTimer) {
      if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
      this.tickTimer = setInterval(() => this.tick(), TICK_MS[p]);
    }
    // Same PendingIntent: re-requesting replaces the sampling interval; transitions stay registered.
    if (force || ACTIVITY_MS[p] !== ACTIVITY_MS[prev])
      await platform.motion.startActivity(ACTIVITY_MS[p]).catch(() => undefined);
    await this.armHere(p === 'still' || (platform.os === 'ios' && p === 'walking' && isCopilotPassenger()));
    this.onProfileChange(p);
    const driving = p === 'driving' || p === 'navigating';
    if (driving && !this.stopImu) {
      this.stopImu = platform.motion.startImu(20, (time, magnitude) => {
        this.pipeline.imu({ t: time, magnitude });
        this.imuBuf.push({ t: time, magnitude });
        this.imuTap?.(time, magnitude);
        if (this.imuBuf.length >= 1200) {
          mergeDriveRoughness(this.driveRough, this.recent, this.imuBuf);
          this.imuBuf.length = 0;
        }
      });
    } else if (!driving && this.stopImu) {
      this.stopImu();
      this.stopImu = null;
      this.imuBuf.length = 0;
    }
  }

  /** The OS location request for `p` (or none in minimal heartbeat mode); a refusal leaves it pending for a retry. */
  private async startLocation(p: SamplingProfile): Promise<void> {
    if (!this.running) return;
    this.starting = true;
    this.lastStartAt = Date.now();
    try {
      // D129: no "already refused, wait for the foreground" short-cut any more. The patched expo-location changes a
      // running request in place from the background and tries a service start under Android 12+ exemptions; the
      // platform throws only when the service really isn't running.
      // Ensure the minimal-priority Background Service notification channel exists BEFORE expo-location starts its FGS.
      await syncNotificationLocale().catch(() => undefined);
      // D105: in minimal heartbeat mode stop continuous location while still/walking only when a push/wake channel exists
      // (iOS builds without APNs keep coarse `still` updates so incoming crew messages remain reachable); active driving
      // and navigation always keep their requested profile.
      const moving = p === 'driving' || p === 'navigating';
      const keepReachable = platform.os === 'ios';
      if (this.hb.minimal && !moving && !keepReachable) await platform.location.stopBackground();
      else {
        await platform.location.startBackground(this.hb.minimal && !moving ? 'still' : p, {
          title: t('notif.sharing'),
          body: t('notif.sharingBody'),
        });
      }
      this.locationPending = false;
      this.deferLogged = false;
      this.retryGapMs = RETRY_GAP_MIN_MS;
      this.checkLocationChurn();
      // stop() ran while this start was in flight: sharing is off, so the request must not outlive it.
      if (!this.running) await platform.location.stopBackground().catch(() => undefined);
    } catch (e) {
      // Android 12+ refuses to start a location foreground service while the app is in the background (cold start
      // with the screen off, boot, headless wake). Not fatal: retried on the next fix or transition, and at the foreground.
      if (!this.running) return;
      this.locationPending = true;
      this.retryGapMs = Math.min(RETRY_GAP_MAX_MS, this.retryGapMs * 2);
      this.retryLocationWhenActive();
      if (!this.deferLogged) {
        this.deferLogged = true;
        recordError('info', `location start deferred until foreground: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      this.starting = false;
    }
  }

  /** Replay harness entry (dev builds): same path as OS fixes. */
  async injectFixes(fixes: Fix[]): Promise<void> {
    await this.onFixes(fixes);
  }

  /** Dev replay: timestamps run ahead of the wall clock, so advance the trip detector in replay time to close the trip. */
  async finishReplay(atT: number): Promise<void> {
    this.pipeline.activity({ t: atT, activity: 'still', confidence: 100 });
    for (const trip of this.pipeline.tick(atT)) await this.onTripEnded(trip);
    useApp.getState().set({ driving: this.pipeline.state === 'driving', activity: 'still' });
  }

  injectActivity(a: { t: number; activity: Activity; confidence: number }): void {
    this.pipeline.activity(a);
    useApp.getState().set({ activity: a.activity });
  }

  private async onFixes(fixes: Fix[]): Promise<void> {
    if (fixes.length === 0) return;
    this.retryPendingOnDelivery();
    // A batch can follow a long silence: complete any dwell that was due before its first fix.
    await this.arrivalEvents(this.arrivals.tick(fixes[0]!.t));
    const lastFix = fixes[fixes.length - 1]!;
    if (!this.fenceCenter || haversineM(this.fenceCenter, lastFix) > FENCE_RESORT_M) {
      this.fenceCenter = { lat: lastFix.lat, lng: lastFix.lng };
      const fenceCap = platform.os === 'ios' ? 20 : 90;
      if (this.relevantPlaces().length > fenceCap) void this.registerGeofences();
    }
    const st = useApp.getState();
    // Read the crew docs once per batch, not per fix.
    let shared: Place[] | null = null;
    for (const f of fixes) {
      this.recent.push(f);
      if (this.recent.length > 20) this.recent.shift();
      const limit = st.nav?.progress?.limitKph ?? st.limitKph;
      // Phone handling: emit a touch every 2 s while unlocked and moving (not while navigating in-app or in Waze/Maps).
      if (this.unlockedSince !== null && (f.speed ?? 0) >= 4.17 && !st.nav?.active && !externalEta() && !isCopilotPassenger())
        this.pipeline.interaction({ t: f.t, kind: 'touch' });
      for (const trip of this.pipeline.location(f, limit)) await this.onTripEnded(trip);
      // Leaving the road (D128): only judged while a trip runs, and never for a passenger (the driver's phone judges).
      if (this.pipeline.state === 'driving' && !isCopilotPassenger()) this.onDeparture(this.departure.fix(f));
      exploreFix(f);
      checkInFix(f);
      watchHomeFix(f);
      sosFix(f);
      await this.arrivalEvents(this.arrivals.onFix(f));
      // On iOS without CoreMotion activity updates, infer walking cleanly from pedestrian GPS speed (0.7–3.0 m/s).
      const onFoot =
        st.activity === 'walking' ||
        st.activity === 'running' ||
        (platform.os === 'ios' &&
          st.activity === 'unknown' &&
          this.pipeline.state === 'idle' &&
          f.speed !== null &&
          f.speed >= 0.7 &&
          f.speed <= 3.0);
      // The counter reads "now": only a fresh fix is paired with it; older (batched) fixes wait in the open stretch.
      const walk = this.walks.onFix(f, onFoot, this.steps?.read() ?? null, Date.now() - f.t < STEP_PAIR_MS);
      // Hardware step counter only while a walk is tracked (health-app style distance; ~free on the sensor hub).
      if (this.walks.active && !this.steps) this.steps = platform.motion.startSteps();
      if (!this.walks.active && this.steps) {
        this.steps.stop();
        this.steps = null;
      }
      if (walk) await this.saveWalk(walk);
      const stay = this.stays.onFix(f);
      if (stay) void this.recordVisit(stay);
      if (this.pipeline.state === 'driving' && st.settings.moments && st.me) {
        for (const m of this.moments.passPlaces(
          st.me.deviceId,
          f,
          (shared ??= this.net.doc.sharedPlaces()),
        )) {
          if (m.kind !== 'passPlace') continue;
          useApp.getState().set({ moments: [...useApp.getState().moments, m].slice(-5) });
          const place = this.net.doc.places.get(m.placeId);
          const owner = this.net.doc.profile(m.owner);
          if (place && owner)
            void notify(t('notif.passPlace', { name: owner.name, place: place.name }), '', {
              channel: 'circle',
              data: { type: 'moment', friendId: m.owner, placeId: m.placeId },
            });
        }
      }
      this.checkDrivingHome(f);
    }
    const last = fixes[fixes.length - 1]!;
    // iOS: a fix while "still" (or co-pilot passenger "walking", which auto-pauses) came from significant-change or a
    // fence wake; if the phone moved away from where it stopped, resume the paused request.
    if (
      (this.profile === 'still' || (platform.os === 'ios' && this.profile === 'walking' && isCopilotPassenger())) &&
      AppState.currentState !== 'active' &&
      this.here &&
      haversineM(this.here, last) > HERE_FENCE.radiusM + Math.min(last.accuracy, 1000)
    )
      this.resumeLocation();
    if (this.pipeline.state !== 'driving') parkingFix(last);
    rememberCenter(last);
    useApp.getState().set({ fix: last, driving: this.pipeline.state === 'driving' });
    if (this.profile === 'still' && !this.here && last.accuracy <= HERE_FENCE.radiusM)
      void this.armHere(true);
    await this.maybeLimit(last);
    await this.maybePresence(last);
    if (AppState.currentState !== 'active') this.onBackgroundFix();
    void this.adaptProfile();
  }

  private tick(): void {
    for (const trip of this.pipeline.tick(Date.now())) void this.onTripEnded(trip);
    // Backgrounded walking fixes arrive up to a batch window late: never complete a dwell they could contradict.
    // (Still: moving away changes the profile and brings fresh fixes, so no 15 min wait on every parked arrival.)
    const grace = AppState.currentState !== 'active' && this.profile === 'walking' ? WALKING_BATCH_MS : 0;
    void this.arrivalEvents(this.arrivals.tick(Date.now(), grace));
    parkingTick(Date.now());
    if (AppState.currentState !== 'active' && this.profile === 'still' && this.pipeline.state === 'idle') {
      if (!this.hb.minimal) {
        void this.hb.refresh();
        return;
      }
      // Minimal low-battery mode in background: only wake GhostHeartbeat on its 12-min cadence; skip foreground checks.
      const now = Date.now();
      if (now - this.lastMinimalTickAt >= 12 * 60_000) {
        this.lastMinimalTickAt = now;
        void this.hb.tick();
      }
      return;
    }
    void this.hb.tick();
    const fix = useApp.getState().fix;
    if (fix && (!this.hb.minimal || this.profile === 'driving' || this.profile === 'navigating')) void this.maybePresence(fix);
    void this.refreshEtas();
    this.checkFriendsNear();
    this.checkLocationChurn();
  }

  /** Diagnostics: a location request restart loop shows in Settings → Help → Diagnostics. */
  private checkLocationChurn(): void {
    const now = Date.now();
    const c = platform.location.requestChurn(60_000);
    if (c.starts <= CHURN_STARTS_PER_MIN || now - this.lastChurnLogAt < CHURN_LOG_GAP_MS) return;
    this.lastChurnLogAt = now;
    recordError('js', `location request churn: ${c.starts} starts, ${c.stops} stops in 60 s (profile ${this.profile})`);
  }

  /** Friend drive times (D45): only for a surface that shows them, nothing with the screen off. */
  refreshEtas(): Promise<void> {
    const surface = AppState.currentState === 'active' ? 'map' : overlayShowing() ? 'overlay' : 'off';
    if (surface === 'off' || !platform.screen.current().interactive) return Promise.resolve();
    const view: EtaView = surface;
    const fix = useApp.getState().fix;
    const navEtaToMe = new Map<string, number>();
    if (fix)
      for (const [id, r] of Object.entries(useDriveAlong.getState().routes))
        if (r.eta != null && headingToMe(r.line[r.line.length - 1], fix)) navEtaToMe.set(id, r.eta);
    return this.net.refreshEtas({ view, navEtaToMe });
  }

  /** Posted limits per road cell (D60): filled by navigation routes and Map Matching, read before any request. */
  private async limitCache(): Promise<LimitCache> {
    this.limits ??= db.kvGet<unknown>(LIMIT_CACHE_KEY, []).then((v) => new LimitCache(v), () => new LimitCache());
    return this.limits;
  }

  private saveLimits(cache: LimitCache, now: number): void {
    if (!this.limitsDirty || now - this.limitsSavedAt < 5 * 60_000) return;
    this.limitsDirty = false;
    this.limitsSavedAt = now;
    void db.kvSet(LIMIT_CACHE_KEY, cache.toJSON()).catch(() => undefined);
  }

  private async maybeLimit(f: Fix): Promise<void> {
    const st = useApp.getState();
    if (!st.nav?.active && this.pipeline.state !== 'driving') return;
    const cache = await this.limitCache();
    if (st.nav?.active) {
      // Every store set runs every subscriber: skip when unchanged (this runs per fix).
      const limitKph = st.nav.progress?.limitKph ?? null;
      if (limitKph !== st.limitKph) useApp.getState().set({ limitKph });
      // The route's limits are free: remember them for drives without navigation.
      if (cache.put(f, f.heading, limitKph, f.t)) this.limitsDirty = true;
      this.saveLimits(cache, f.t);
      return;
    }
    const known = cache.get(f, f.heading, f.t);
    if (known !== null && known !== st.limitKph) useApp.getState().set({ limitKph: known });
    const level = budgetLevel('mapMatching');
    const useOsmFallback = !hasMapboxToken() || level === 'off';
    const gap = useOsmFallback ? 60_000 : level === 'ok' ? 30_000 : 90_000;
    if (f.t - this.lastLimitAt < gap) return;
    this.lastLimitAt = f.t;
    if (known !== null || cache.recentMiss(f, f.t)) {
      if (known !== null) countSaved('mapMatching');
      else if (st.limitKph !== null) useApp.getState().set({ limitKph: null });
      return;
    }
    if (useOsmFallback) {
      if (!st.online || isCopilotPassenger()) return;
      try {
        const kph = await fetchOsmMaxspeed(f);
        if (cache.put(f, f.heading, kph, f.t)) this.limitsDirty = true;
        this.saveLimits(cache, f.t);
        if (kph === null) cache.noteMiss(f, f.t);
        useApp.getState().set({ limitKph: kph });
      } catch {
        // keep the previous limit
      }
      return;
    }
    try {
      const m = await matchLimits(this.recent);
      for (const p of m.points) if (cache.put(p, p.heading, p.kph, f.t)) this.limitsDirty = true;
      this.saveLimits(cache, f.t);
      if (m.last === null) cache.noteMiss(f, f.t);
      useApp.getState().set({ limitKph: m.last });
    } catch {
      // keep the previous limit
    }
  }

  /**
   * Stationary radio wake (WorkManager / push / iOS background fix): publish if cadence or movement warrants it.
   * The stored fix of a still phone can be hours old, so first take the OS's free last-known position; only when
   * everything is over an hour old does the wake pay for one coarse (Wi-Fi/cell) fix. A newer position goes through
   * the normal fix path (arrivals, visits, here fence).
   */
  async maybePublishCurrent(): Promise<void> {
    const stored = useApp.getState().fix;
    const now = Date.now();
    this.servicesOn = await platform.location.servicesEnabled().catch(() => true);
    const free = await platform.location.lastKnown(PRESENCE_CADENCE.wakeFreeAgeMs).catch(() => null);
    const pick = pickWakeFix(stored, free, now);
    let fix = pick.fix;
    // A vouched-for still phone needs no fresh fix to be honest; pick.active already skips when fix < 60 min old.
    if (pick.active && !(this.profile === 'still' && this.stillVouched())) {
      const live = await platform.location.current({ coarse: true, timeoutMs: 8000 }).catch(() => null);
      // current() can fall back to the OS cache of any age: keep whichever is newer.
      if (live && (!fix || live.t > fix.t)) fix = live;
    }
    // iOS: an old fix on a wake means CoreLocation may have paused the request; skip when stationary & vouched for.
    if (stored && now - stored.t > 30 * 60_000 && !(this.profile === 'still' && this.stillVouched())) this.resumeLocation(now);
    if (!fix) return;
    // Only a tight newer fix enters the full fix path (visits, arrivals, here fence); a coarse one is published only,
    // so it can never reset a stay in progress or fake a visit.
    if ((!stored || fix.t > stored.t) && fix.accuracy <= HERE_FENCE.radiusM) {
      // A wake fix may come from another app's request: no speed or heading, so it cannot start a trip or a walk.
      await this.onFixes([{ ...fix, speed: null, heading: null }]);
    } else await this.maybePresence(fix);
  }

  /** Still, and a move would have been reported: the location request runs (Android) or the exit fence is armed (iOS). */
  private stillVouched(): boolean {
    return !this.hb.minimal && !this.locationPending && this.servicesOn && (platform.os === 'android' || this.hereArmed);
  }

  /**
   * Idle check-in interval (D128): by charger, battery, being at a home (mine or a crewmate's), and whether a
   * crewmate still beside me carries the check-ins (their presence shows where I am).
   */
  private idleEvery(f: Fix): number {
    const st = useApp.getState();
    const me = st.me;
    const now = Date.now();
    const others = Object.values(st.friends)
      .filter((o) => o.presence && !o.paused && o.presence.prec === 'p')
      .map((o) => {
        const p = o.presence!;
        return { id: p.deviceId, lat: p.lat, lng: p.lng, acc: p.acc, bat: p.bat, chg: p.chg, freshAt: presenceFreshAt(p), still: (p.spd ?? 0) < 1 && p.act !== 'automotive' };
      });
    const carried =
      !!me && carriedBy({ id: me.deviceId, lat: f.lat, lng: f.lng, acc: f.accuracy, bat: this.battery.level, chg: this.battery.charging }, others, now) !== null;
    return idleEveryMs({ charging: this.battery.charging, batteryPct: this.battery.level, atHome: atHomePlace(f, this.relevantPlaces()), carried });
  }

  /** iOS auto-paused updates never resume on their own; re-apply the request at most every 10 min. Android: no-op. */
  private resumeLocation(now = Date.now()): void {
    if (platform.os !== 'ios' || now - this.lastResumeAt < 10 * 60_000) return;
    this.lastResumeAt = now;
    void platform.location.resume(this.profile).catch(() => undefined);
  }

  /** Publish a fresh presence now, outside the normal cadence (a friend asked for my location, D31). */
  async publishNow(): Promise<void> {
    const fix = useApp.getState().fix;
    if (!fix) return;
    this.lastPresenceAt = 0;
    this.lastPresencePos = null;
    await this.maybePresence(fix);
  }

  private fenceFix: Promise<Fix | null> | null = null;
  private fenceCenter: LatLng | null = null;
  private steps: StepCounter | null = null;
  private readonly watchGate = new DeadReckonGate(WATCHED_LIVE);

  /** D134: One-shot precise last-known broadcast when battery drops < 5% unplugged (pairs with SOS). */
  private async broadcastLowBatLastKnown(): Promise<void> {
    if (this.lowBatInFlight || !this.running || this.battery.charging || useApp.getState().settings.ghost) return;
    this.lowBatInFlight = true;
    try {
      const now = Date.now();
      let fix = useApp.getState().fix;
      const freshPrecise = !!fix && now - fix.t <= 30_000 && fix.accuracy <= 50;
      if (!freshPrecise) {
        const live = await platform.location.current({ timeoutMs: 8000 }).catch(() => null);
        if (!this.running || this.battery.charging || useApp.getState().settings.ghost) return;
        if (live && (!fix || live.t >= fix.t)) {
          fix = live;
          useApp.getState().set({ fix: live });
        }
      }
      if (!fix || !this.running || this.battery.charging || useApp.getState().settings.ghost) return;
      sosFix(fix);
      if (!useApp.getState().online) {
        this.lowBatPending = true;
        return;
      }
      await this.beforeSend().catch(() => undefined);
      if (!this.running || this.battery.charging || useApp.getState().settings.ghost) return;
      await this.maybePresence(fix, { batteryPush: true, lowBatLastKnown: true });
    } finally {
      this.lowBatInFlight = false;
    }
  }

  private async maybePresence(own: Fix, opts?: { batteryPush?: boolean; lowBatLastKnown?: boolean }): Promise<void> {
    if (!this.net.started) return;
    const isLowBatFinal = opts?.lowBatLastKnown === true;
    let f = presenceFix(own);
    // Still (D128): a vague network fix within its accuracy of the last precise one does not replace the precise
    // position (friends would see the marker jump by hundreds of metres); it is republished, motionless. Only a fix
    // tighter than the exit fence may confirm "still here" (seen): a km-wide cell fix proves nothing.
    const lp = this.lastPresenceFix;
    let vagueEvidence = false;
    if (!isLowBatFinal && this.profile === 'still' && lp && f.accuracy > Math.max(2 * lp.accuracy, 50) && haversineM(lp, f) <= Math.min(f.accuracy, 500)) {
      vagueEvidence = f.accuracy > HERE_FENCE.radiusM;
      f = { ...lp, speed: null, heading: null };
    }
    const now = Date.now();
    // A coarse (Wi-Fi/cell) fix jitters by its accuracy: only a move beyond it counts.
    const moved =
      !this.lastPresencePos || haversineM(this.lastPresencePos, f) > Math.max(SIGNIFICANT_MOVE_M, f.accuracy);
    // A brake / cornering burst only matters to someone looking; a crash burst always runs.
    const watched = this.net.watched();
    const since = now - this.lastPresenceAt;
    if (this.profile === 'still' && !moved && !watched && !isLowBatFinal && opts?.batteryPush !== true && since < 60_000) return;
    const burstUntil = watched ? this.burstUntil : this.crashBurstUntil;
    const bursting = now < burstUntil;
    const normal =
      this.profile === 'still'
        ? watched
          ? Math.min(PRESENCE_EVERY_MS.still, this.idleEvery(f))
          : this.idleEvery(f)
        : (watched ? PRESENCE_EVERY_MS : PRESENCE_UNWATCHED_MS)[this.profile];
    const every = presenceEveryMs(normal, now, burstUntil);
    // Stopped while driving (a light, a queue): the position has not changed, so the 5 / 15 s cadence would only repeat it.
    // Never during an alert burst: a car stopped after a crash is exactly what friends must see.
    const held =
      !isLowBatFinal && !bursting && (this.profile === 'driving' || this.profile === 'navigating') && stationaryHold(this.lastPresencePos, f, since);
    // Watched while driving: also send when the viewer's dead-reckoned marker drifts (turns, stops).
    const driftDue =
      !held && watched && (this.profile === 'driving' || this.profile === 'navigating') && this.watchGate.due(motionFix(f), now);
    const timeOrMoveDue = !held && (since >= every || (moved && since > 15_000) || driftDue);
    // Use push-cached this.battery (updated by onBattery listener) instead of polling native battery/network IPC at 1 Hz.
    if (this.battery.level === null) {
      this.battery = await platform.power.battery().catch(() => this.battery);
    }
    // The listener's own push (charger flip, low-battery line) is already rate-limited there, so it skips the gap.
    const batDue = isLowBatFinal || (batteryChanged(this.lastPresenceBat, this.battery) && (opts?.batteryPush === true || since > BATTERY_PUBLISH_GAP_MS));
    if (!timeOrMoveDue && !batDue) return;
    // Low-battery-away-from-home log: once per due publish (it was re-run on every fix while a change was pending).
    if (now - this.lastRiskAt >= BATTERY_PUBLISH_GAP_MS) {
      this.lastRiskAt = now;
      void recordRiskingIt(this.battery, f, this.relevantPlaces(), now);
    }
    const st = useApp.getState();
    const p: Presence = {
      lat: f.lat,
      lng: f.lng,
      acc: Math.round(f.accuracy),
      spd: f.speed,
      hdg: f.heading,
      // Trip over: a lagging OS 'automotive' reading must not keep friends' map showing the car at the old spot.
      act: (this.pipeline.state === 'driving' ? 'automotive' : st.activity === 'automotive' ? 'still' : st.activity) as Activity,
      bat: this.battery.level,
      chg: this.battery.charging,
      t: f.t,
      prec: 'p',
      ...(isLowBatFinal ? { lowBatLastKnown: true as const } : {}),
    };
    // Still and vouched for (D128): the location request (Android) or the exit fence (iOS) would have reported a
    // move, so "still here" is confirmed now even though the fix itself is older.
    if (this.profile === 'still' && now - f.t > 60_000 && !vagueEvidence && this.stillVouched()) p.seen = now;
    if (st.nav?.active && st.nav.progress) p.eta = st.nav.progress.eta;
    const ext = externalEta();
    if (ext) {
      p.eta = ext.at;
      if (ext.app === 'waze' || ext.app === 'gmaps') p.etaSrc = ext.app;
    }
    const online = st.online;
    if (!online) {
      this.missedOffline = true;
      return;
    }
    this.missedOffline = false;
    this.lastPresenceAt = now;
    this.lastPresencePos = f;
    this.lastPresenceFix = f;
    this.watchGate.sent(motionFix(f), now);
    this.lastPresenceBat = { ...this.battery };
    await this.net.publishPresence(p).catch(() => undefined);
  }

  private onTripStarted(startedAt: number): void {
    this.tripStartFix = useApp.getState().fix;
    this.imuBuf.length = 0;
    this.driveRough.clear();
    parkingTripStarted(startedAt, this.tripStartFix);
    this.drivingHomeSent = false;
    useApp.getState().set({ tripStartedAt: startedAt, driving: true, liveEvents: [] });
    void this.adaptProfile();
  }

  private onEvent(e: RiskyEvent): void {
    useApp.getState().set({ liveEvents: [...useApp.getState().liveEvents, e] });
    this.alertBurst(e.kind);
    if (e.kind === 'crash') {
      // Crash-like spikes alert only the owner of the phone; no auto-calling (F1). Same id as the check-in ask (D66),
      // which replaces it and tells the opted-in crew only if this stays unanswered.
      void notify(t('notif.crash'), '', { channel: 'alerts', data: { type: 'crash' }, identifier: 'checkin' });
      checkInCrash(e.t);
      sosCrashSpike();
    }
  }

  /**
   * Swerve + abrupt stop: friends get the position now (short burst) and the check-in shortens its wait; it asks only
   * if the car is still there after 90 s, away from places, home, rest stops and built-up areas.
   */
  private onDeparture(d: RoadDeparture | null): void {
    if (!d) return;
    this.alertBurst('offRoad');
    checkInDeparture(d.t);
  }

  /**
   * Crash spike, hard brake or harsh cornering: friends get the car's position now, then any movement within 4 s
   * (no stationary hold) for a while (D126). A crash also keeps the driving request (1 Hz, 5 m) through the burst,
   * though the trip ends after 180 s stopped; a car at rest yields no new fix, so nothing is repeated.
   */
  private alertBurst(kind: string): void {
    const ms = alertBurstMs(kind);
    if (!ms) return;
    const now = Date.now();
    this.burstUntil = Math.max(this.burstUntil, now + ms);
    if (kind === 'crash') {
      this.crashBurstUntil = this.burstUntil;
      if (this.burstTimer) clearTimeout(this.burstTimer);
      // Re-evaluate the profile when the burst ends (the trip may have ended meanwhile).
      this.burstTimer = setTimeout(() => {
        this.burstTimer = null;
        void this.adaptProfile();
      }, ms + 1000);
    }
    // Already re-triggered, or this very fix just went out: nothing new to send now.
    if (now - this.lastBurstPublishAt < PRESENCE_CADENCE.burstPublishGapMs || now - this.lastPresenceAt < 1000) return;
    this.lastBurstPublishAt = now;
    // Driving keeps the radio open: publish directly (beforeSend would re-pull relay history on every hard brake).
    // Only a phone whose network is not running yet goes through the radio window first.
    const send = this.net.started ? this.publishNow() : this.beforeSend().then(() => this.publishNow());
    void send.catch(() => undefined);
  }

  private async onTripEnded(trip: Trip): Promise<void> {
    this.departure.reset();
    if (this.imuBuf.length > 0) {
      mergeDriveRoughness(this.driveRough, this.recent, this.imuBuf);
      this.imuBuf.length = 0;
    }
    const roughSnapshot = new Map(this.driveRough);
    this.driveRough.clear();
    const roughSpot = await recordTripInsights(trip, roughSnapshot, useApp.getState().hazards).catch(() => null);
    await db.saveTrip(trip);
    void postRideCards(trip);
    try { roadKnowledge.record(trip); } catch (e) { recordError('js', e); }
    await this.learnRoute(trip);
    useApp
      .getState()
      .set({
        tripStartedAt: null,
        driving: false,
        freeDrive: false,
        limitKph: null,
        lastTripEnd: {
          id: trip.id,
          at: Date.now(),
          durationS: trip.durationS,
          events: trip.events.length,
          passenger: trip.passenger,
          roughSpot,
        },
      });
    this.tripStartFix = null;
    // Friends must see the parked position now, not the last driving fix (also from the background).
    if (this.pipeline.state !== 'driving') void this.publishNow().catch((e: unknown) => recordError('js', e));
    void this.adaptProfile();
    void parkingTripEnded(trip, this.myPlaces()).catch((e: unknown) => recordError('js', e));
    // Background only, and never while a new drive is already under way.
    if (AppState.currentState !== 'active' && this.pipeline.state !== 'driving' && trip.distanceM >= 200) {
      const dist = formatKm(trip.distanceM / 1000, lang());
      const body =
        trip.score !== null && !trip.passenger
          ? t('notif.tripSaved', { dist, score: Math.round(trip.score) })
          : t('notif.tripSavedNoScore', { dist });
      void notify(body, '', { channel: 'circle', silent: true, data: { type: 'trip', tripId: trip.id } });
    }
  }

  async setPassenger(trip: Trip, passenger: boolean): Promise<Trip> {
    const next = markPassenger(trip, passenger);
    await db.setPassenger(trip.id, passenger, next.score);
    if (passenger) await db.deleteRouteTrace(trip.id);
    if (passenger) forgetParkedFromTrip(trip.id);
    else await this.learnRoute(next);
    return next;
  }

  /** Driver trips feed route learning (simplified polyline, on-device only). */
  private async learnRoute(trip: Trip): Promise<void> {
    if (trip.passenger) return;
    const tr = traceOfTrip(trip);
    if (!tr) return;
    await db.saveRouteTrace(tr);
    // Actual vs predicted time when this trip drove a route of the preview that preceded it.
    const preview = await db.kvGet<PreviewRecord | null>(LAST_PREVIEW_KEY, null);
    const sample = driveSample(tr, trip.startedAt, preview, undefined, trip.points);
    if (!sample) return;
    await db.kvSet(
      DRIVE_SAMPLES_KEY,
      addDriveSample(await db.kvGet<DriveSample[]>(DRIVE_SAMPLES_KEY, []), sample),
    );
    await db.kvSet(LAST_PREVIEW_KEY, null);
  }

  /** Walk distance is already GPS + steps fused per segment; the stride model it taught is kept. */
  private async saveWalk(walk: WalkSummary): Promise<void> {
    void db.kvSet(STRIDE_KEY, this.stride.toJSON()).catch(() => undefined);
    const { steps: _steps, ...row } = walk;
    await db.saveWalk(row);
  }

  /** Arrival/leave events from fixes or the dwell clock: persist who is inside (restart ≠ arrival), then send. */
  private async arrivalEvents(evs: ArrivalEvent[]): Promise<void> {
    if (evs.length === 0) return;
    void db.kvSet(ARRIVALS_INSIDE_KEY, this.arrivals.insideIds()).catch(() => undefined);
    for (const e of evs) await this.onArrival(e);
  }

  /** F6: arrival/leave on my own phone → send to subscribers over P2P (suppressed in ghost mode). */
  private async onArrival(e: ArrivalEvent): Promise<void> {
    if (useApp.getState().settings.ghost) return;
    await this.beforeSend().catch(() => undefined);
    const me = useApp.getState().me;
    const router = this.net.router;
    if (!me || !router) return;
    const subs = [...this.net.doc.subscriptions.values()];
    const place = this.relevantPlaces().find((p) => p.id === e.placeId);
    if (!place || place.visibility !== 'shared') return;
    for (const to of subscribersFor(subs, me.deviceId, e)) {
      const via = this.net.arrivalCrewsFor(e.placeId, to);
      if (via.length)
        await router.sendTo(
          to,
          'arrival',
          utf8(JSON.stringify({ placeId: e.placeId, placeName: place.name, kind: e.kind, t: e.t })),
          via,
        );
    }
  }

  /** "Starts driving home": within 5 min of a trip start, ≥ 1 km from Home and 400 m closer than at the start. */
  private checkDrivingHome(f: Fix): void {
    if (this.drivingHomeSent || this.pipeline.state !== 'driving' || !this.tripStartFix) return;
    const st = useApp.getState();
    if (st.settings.ghost) return;
    if (!st.tripStartedAt || f.t - st.tripStartedAt > 5 * 60_000) return;
    const home =
      this.myPlaces().find((p) => p.type === 'home' && p.visibility === 'shared') ??
      this.net.doc.sharedPlaces().find((p) => p.type === 'home' && p.owner === st.me?.deviceId);
    if (!home) return;
    const d0 = haversineM(this.tripStartFix, home);
    const d1 = haversineM(f, home);
    if (d0 < 1000 || d0 - d1 < 400) return;
    this.drivingHomeSent = true;
    const subs = [...this.net.doc.subscriptions.values()].filter(
      (s) => s.target === st.me?.deviceId && s.drivingHome,
    );
    for (const s of subs) {
      const via = this.net.arrivalCrewsFor(home.id, s.subscriber);
      if (via.length)
        void this.net.router?.sendTo(
          s.subscriber,
          'arrival',
          utf8(JSON.stringify({ placeId: home.id, placeName: home.name, kind: 'drivingHome', t: f.t })),
          via,
        );
    }
  }

  private checkFriendsNear(): void {
    const st = useApp.getState();
    if (!st.settings.moments || !st.fix || !st.me) return;
    if (st.settings.friendsNearM !== this.nearM) {
      this.nearM = st.settings.friendsNearM;
      this.near = new ProximityMoments({ friendsNearM: this.nearM });
    }
    const positions = [
      { id: st.me.deviceId, lat: st.fix.lat, lng: st.fix.lng },
      ...Object.values(st.allFriends)
        .filter((f) => f.presence && f.presence.prec === 'p')
        .map((f) => ({ id: f.profile.deviceId, lat: f.presence!.lat, lng: f.presence!.lng })),
    ];
    for (const m of this.near.friendsNear(positions, Date.now())) {
      if (m.kind !== 'friendsNear') continue;
      const name = (id: string) =>
        id === st.me!.deviceId ? st.me!.name : (st.allFriends[id]?.profile.name ?? '');
      useApp.getState().set({ moments: [...useApp.getState().moments, m].slice(-5) });
      // Two other friends meeting: never a notification while I'm driving or navigating (it lives in their cards).
      const mine = m.a === st.me.deviceId || m.b === st.me.deviceId;
      if (!mine && (this.pipeline.state === 'driving' || st.nav?.active)) continue;
      void notify(
        t('notif.friendsNear', { a: name(m.a), b: name(m.b), dist: formatDistance(m.distanceM, lang()) }),
        '',
        { channel: 'circle', data: { type: 'moment', friendId: m.a === st.me!.deviceId ? m.b : m.a } },
      );
      if (mine) {
        // A crewmate came within the nearby distance of me: alert bubble over the navigation app (D85).
        const other = m.a === st.me.deviceId ? m.b : m.a;
        const color = st.allFriends[other]?.profile.car.color;
        bubbleAlert({
          kind: 'approach',
          id: other,
          title: t('notif.friendsNear', { a: name(m.a), b: name(m.b), dist: formatDistance(m.distanceM, lang()) }),
          ...(color ? { color } : {}),
          path: `/friend/${encodeURIComponent(other)}`,
        });
      }
    }
  }

  private async recordVisit(stay: { lat: number; lng: number; t: number }): Promise<void> {
    const place = this.relevantPlaces().find((p) => haversineM(p, stay) <= p.radiusM);
    const key = place ? place.id : cellKey(stay.lat, stay.lng);
    const geoKey = cellKey(Math.round(stay.lat * 50) / 50, Math.round(stay.lng * 50) / 50);
    let city = await db.geocacheGet(geoKey);
    if (city === undefined && hasMapboxToken()) {
      const looked = await reverseCity(stay).catch(() => undefined);
      if (looked !== undefined) {
        city = looked;
        await db.geocachePut(geoKey, city, Date.now());
      } else {
        city = null;
      }
    }
    await db.saveVisit({ t: stay.t, placeKey: key, city: city ?? null, lat: stay.lat, lng: stay.lng });
  }
}
