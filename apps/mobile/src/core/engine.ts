import { AppState } from 'react-native';
import Constants from 'expo-constants';
import { startArrivalChip, stopArrivalChip } from './arrivalChip';
import { clearErrors } from './errorLog';
import { Asset } from 'expo-asset';
import { pruneUnusedSprites, wipeSprites } from '../avatar3d/baker';
import { PARTS } from '../avatar3d/parts.gen';
import { sweepPicks, sweepStaleParts, sweepTemp } from './tempCache';
import { Directory, File, Paths } from 'expo-file-system';
import { platform } from '@crewmap/platform';
import { b64, concat, fromUtf8, sodium, splitLegacySharing, unb64, utf8, type DeviceIdentity, type LegacySharingSettings, type RelayPool } from '@crewmap/p2p';
import { setLang } from '@crewmap/shared/i18n';
import { ALL_VISIBLE, aggregateFor, computeStats, mergeLifetime, parseLifetime, shareableStats } from '@crewmap/shared/stats';
import { loadRiskingIt } from './riskingIt';
import { needsMigration, normalizePlace, type Place, type RawPlace } from '@crewmap/shared/places';
import { deleteIdentity, loadOrCreateIdentity } from './circle';
import { Chat } from './chat';
import { registerRideCards } from './rideCard';
import { useAsks } from './asksStore';
import { Asks } from './asks';
import { CrewPings } from './crewPing';
import { Meetups } from './meetup';
import { Regroups } from './regroup';
import { MusicQueues } from './musicQueue';
import { Memories, wipeMemoryPhotos } from './memories';
import { Companions, useDriveAlong } from './companions';
import { Copilot } from './copilot';
import { Walkie } from './walkie';
import { watchTrip } from './tripGate';
import { Crews } from './crews';
import { LinkBoost } from './linkBoost';
import { flushOutboxNow } from './outbox';
import { roadKnowledge } from './roadKnowledge';
import { createRelayPool, onRelayDropped, PING_EVERY_MS, radioStats, sameRelay, SENTINEL_PING_MS, setRelayPing } from './relayPool';
import * as db from './db';
import { Emotes } from './emotes';
import { Hazards } from './hazards';
import { DashcamController } from './dashcam';
import { loadVoices, Navigator, refreshVoices } from './nav';
import { ghostStart, ghostStop } from './ghost';
import { startWazeNotices } from './wazeNotice';
import { useApp, type Profile, type Settings } from './store';
import { Tracking } from './tracking';
import { startCheckInReceiver, updateCheckInWait, useCheckIn } from './checkIn';
import { resetSos, startSosReceiver, useSos } from './sos';
import { resetDelayOutbox, startDelayOutbox } from './outbox';
import { deleteSupertonicVoice } from './supertonic';
import { useParking } from './parking';
import { useMemories } from './memories';
import { useQuips } from './quips';
import { useCompanionLive } from './companions';
import { useWalkie } from './walkie';
import { loadLastCenter } from './lastCenter';
import { clearMapboxToken, loadMapboxToken } from './mapbox';
import { resetExplore } from './explore';
import { startOfflineMaps, wipeOfflinePacks } from './offlineMaps';
import { loadApiBudget } from './apiBudget';
import { isCopilotPassenger, useCopilot } from './copilotGate';
import { pullCollabEdits } from './placeCollab';
import { resetSongLog, startSongLog } from './postcard';

/** Radio governor: linger before closing (late acks, quick re-open); iOS narrows faster before JS suspends. */
const RADIO_LINGER_MS = 180_000;
const RADIO_LINGER_MS_IOS = 10_000;
const RADIO_WINDOW_MS = 45_000;

/** Montréal offset for stats day boundaries, from the device's current offset. */
const tzOffsetMin = () => -new Date().getTimezoneOffset();

class Engine {
  me!: DeviceIdentity;
  crews!: Crews;
  /** All crews behind one network-shaped facade (policy-enforced per crew). */
  get net(): Crews {
    return this.crews;
  }
  tracking!: Tracking;
  nav!: Navigator;
  hazards!: Hazards;
  dashcam!: DashcamController;
  emotes!: Emotes;
  chat!: Chat;
  companions!: Companions;
  copilot!: Copilot;
  walkie!: Walkie;
  asks!: Asks;
  crewPings!: CrewPings;
  meetups!: Meetups;
  regroups!: Regroups;
  musicQueues!: MusicQueues;
  memories!: Memories;
  private places: Place[] = [];
  private linkBoost: LinkBoost | null = null;
  private booted: Promise<void> | null = null;
  private running = false;
  private purgeTimer: ReturnType<typeof setInterval> | null = null;
  private pool!: RelayPool;
  /** Radio governor: relays + direct links close when backgrounded and still (docs/BATTERY.md). */
  private radioUntil = 0;
  private windowClose = false;
  private lastStillBgSyncAt = 0;
  private radioTimer: ReturnType<typeof setTimeout> | null = null;
  private radioOffs: (() => void)[] = [];
  private bootAppSub: { remove(): void } | null = null;
  private runPromise: Promise<void> | null = null;
  private syncChain: Promise<void> = Promise.resolve();
  /** full: every relay + direct links; sentinel: one socket per transport mode; closed: nothing (no live process). */
  private radioMode: 'full' | 'sentinel' | 'closed' = 'full';

  boot(): Promise<void> {
    if (!this.booted) {
      this.booted = this.doBoot().catch((e) => {
        this.booted = null;
        throw e;
      });
    }
    return this.booted;
  }

  private async doBoot(): Promise<void> {
    await db.openDb();
    this.me = await loadOrCreateIdentity();
    await loadLastCenter();
    await loadMapboxToken();
    void loadApiBudget();
    // D52: the old global stats visibility / per-friend precision move into the crews (crews.load), then leave settings.
    const { settings, legacy: legacySharing } = splitLegacySharing(await db.kvGet<Partial<Settings> & LegacySharingSettings>('settings', {}));
    useApp.getState().patchSettings(settings);
    setLang(useApp.getState().settings.lang);
    if (__DEV__) {
      void platform.audio.voices().then((v) => console.log('[tts] installed voices', v.map((x) => `${x.name} ${x.locale} q${x.quality} ${x.network ? 'network' : 'local'}`)));
    }
    const profile = await db.kvGet<Profile | null>('profile', null);
    const pool = createRelayPool();
    this.pool = pool;
    this.crews = new Crews(this.me, pool);
    roadKnowledge.attach(this.crews, this.me.deviceId);
    this.crews.onPolicyChange = () => void this.reapplySharing();
    await this.crews.load(legacySharing);
    if (legacySharing) await db.kvSet('settings', useApp.getState().settings);
    this.places = await this.migratePlaces((await db.myPlaces()) as RawPlace[]);
    this.tracking = new Tracking(this.net, () => this.places);
    this.nav = new Navigator(this.tracking);
    startWazeNotices();
    startOfflineMaps();
    this.hazards = new Hazards(this.net, this.me);
    this.dashcam = new DashcamController((fix) => {
      void this.hazards?.report('pothole', { lat: fix.lat, lng: fix.lng, heading: fix.heading });
    });
    this.emotes = new Emotes(this.net);
    this.chat = new Chat(this.crews, this.me);
    // D139: an emote sent in a chat is one bubble + one effect, whichever copy arrives first.
    this.chat.emotes = this.emotes;
    this.emotes.onPairedEmote = (from, msg, at) => void this.chat.addPairedBubble(from, msg, at).catch(() => undefined);
    registerRideCards((th, tx) => this.chat.send(th, tx), () => this.crews.rideCardTargets());
    this.asks = new Asks(this.crews, this.me);
    this.crewPings = new CrewPings(this.crews, this.me);
    // Meet-up candidates (D86): cached fuel stations are free named places; Search Box adds cafés/restaurants online.
    this.meetups = new Meetups(this.crews, this.me, (c, r) =>
      this.hazards.pois
        .near(c, r, Date.now())
        .filter((p) => p.kind === 'fuel' && !!(p.name ?? p.brand))
        .map((p) => ({ id: p.id, name: (p.name ?? p.brand)!, lat: p.lat, lng: p.lng, category: 'fuel' })),
    );
    this.regroups = new Regroups(this.crews, this.me);
    this.musicQueues = new MusicQueues(this.crews, this.me);
    this.memories = new Memories(this.crews, () => this.me.deviceId);
    this.companions = new Companions(
      this.crews,
      this.me,
      () => this.tracking.publishNow(),
      async (dest) => {
        try {
          if (useApp.getState().nav?.active) this.nav.end();
          await this.nav.preview(dest);
          this.nav.start();
          return true;
        } catch {
          return false;
        }
      },
      // Convoy (D65): drive a route already fetched (the leader's line), replacing any current navigation.
      (dest, route) => {
        if (useApp.getState().nav?.active) this.nav.end();
        useApp.getState().set({ nav: { route, candidates: [{ route, source: 'base', label: { kind: 'letter', letter: '' } }], destination: dest, progress: null, active: false, rerouting: false } });
        this.nav.start();
      },
      // D133 Pickup "I'm outside": send one E2E-sealed "I'm here!" emote when within ~150 m (own 20-min cooldown).
      (id) => void this.emotes.send(id, { preset: 'imHere' }, { bypassCooldown: true }).catch(() => undefined),
    );
    this.emotes.onPickupRequest = (from, at) => this.companions.notePickupRequest(from, at);
    // Same-car co-pilot (D107): resuming my GPS applies the current nav / driving profile at once.
    this.copilot = new Copilot(this.crews, this.me, () => this.companions, () => this.hazards, () => this.tracking.setNavigating(!!useApp.getState().nav?.active));
    // Starting own turn-by-turn navigation exits passenger piggyback mode cleanly so voice/GPS/hazards work.
    this.nav.onStart = () => {
      if (isCopilotPassenger()) void this.copilot.leave();
    };
    // Walkie-horn (D110): horn emotes play through the existing emote voice path.
    this.walkie = new Walkie(this.crews, this.me, (p) => this.emotes.playSendPreview(p));
    this.crews.onMailboxAdopted = () => {
      if (useApp.getState().me && !this.running && !this.crews.isJoining) {
        void this.finishOnboarding().catch(() => undefined);
      }
    };
    try {
      sweepPicks(new Directory(Paths.cache), Date.now());
    } catch {
      // non-fatal
    }
    useApp.getState().set({
      me: profile,
      places: this.allPlaces(),
      onboarded: !!profile && this.crews.count > 0 && (await db.kvGet('onboarded', false)),
      ready: true,
    });
    // Start the device mailbox while active (even with 0 crews) so an iPhone/Android added by an admin auto-adopts its crew;
    // pause it when backgrounded before onboarding completes so no idle relay sockets stay open.
    if (AppState.currentState === 'active') void this.crews.startMailbox().catch(() => undefined);
    this.bootAppSub?.remove();
    this.bootAppSub = AppState.addEventListener('change', (st) => {
      if (this.running) return;
      if (st === 'active') void this.crews.startMailbox().catch(() => undefined);
      else this.crews.stopMailbox();
    });
    platform.wake.registerHeadlessSync((reason) => this.headlessSync(reason));
  }

  /** Bring everything online (after onboarding, or at launch if already onboarded). */
  run(): Promise<void> {
    if (this.runPromise) return this.runPromise;
    this.runPromise = this.doRun().finally(() => {
      this.runPromise = null;
    });
    return this.runPromise;
  }

  private async doRun(): Promise<void> {
    await this.boot();
    if (this.running || this.crews.count === 0) return;
    this.running = true;
    // Tracking first: the user's own position, trips and safety features never wait on network or feeds.
    await this.tracking.start();
    await this.crews.start();
    const me = useApp.getState().me;
    if (me) this.net.publishProfile({ ...me, wake: platform.wake.endpoint() });
    platform.wake.onEndpoint((ep) => this.net.publishProfile({ wake: ep }));
    this.emotes.start();
    this.chat.start();
    this.companions.start();
    this.copilot.start();
    this.walkie.start();
    this.asks.start();
    this.crewPings.start();
    this.meetups.start();
    startArrivalChip();
    this.regroups.start();
    this.musicQueues.start();
    this.memories.start();
    startSongLog();
    startCheckInReceiver(this.crews, this.me);
    startSosReceiver(this.crews, this.me);
    void startDelayOutbox(this.crews);
    this.net.doc.onChange(() => {
      void pullCollabEdits(this.places, this.crews.collabStores(), this.me.deviceId, (p) => this.savePlace(p));
      useApp.getState().set({ places: this.allPlaces() });
    });
    void this.hazards.start().catch((e: unknown) => {
      if (__DEV__) console.warn('hazards start failed', e);
    });
    void this.nav.restoreStoredRoute().catch(() => undefined);
    this.dashcam.start();
    void platform.wake.register().catch(() => false);
    void loadVoices().catch(() => undefined);
    await this.crews.rotateIfStale();
    void this.maintenance().catch((e: unknown) => {
      if (__DEV__) console.warn('maintenance failed', e);
    });
    this.purgeTimer = setInterval(() => void this.maintenance(), 6 * 3600_000);
    // A saved drive (the store clears tripStartedAt after saving) refreshes the stats; senders skip unchanged ones.
    this.radioOffs.push(useApp.subscribe((st, prev) => {
      if (prev.tripStartedAt !== null && st.tripStartedAt === null) void this.publishStats();
    }));
    // Trip-only sharing: a drive or convoy starting or ending shows or hides me now, not at the next fix.
    this.radioOffs.push(watchTrip(() => void this.publishFixNow()));
    this.radioOffs.push(onRelayDropped(this.onRelayGone));
    // D135 home Wi-Fi boost + group relay hub (event-driven, no timer).
    const links = new LinkBoost(this.crews, () => this.places, () => flushOutboxNow());
    this.linkBoost = links;
    void links.start();
    this.radioOffs.push(() => {
      links.stop();
      if (this.linkBoost === links) this.linkBoost = null;
    });
    this.tracking.onProfileChange = () => this.governRadio();
    this.tracking.beforeSend = () => this.radioWindow();
    this.tracking.onBackgroundFix = () => {
      if (platform.os !== 'ios') return;
      const now = Date.now();
      if (this.crews.started) {
        // In sentinel mode on iOS, check/sync in place without exiting sentinel (exiting reopens all relays and risks
        // freezing windowTimer before re-narrowing).
        if (this.radioMode === 'sentinel' && now - this.lastStillBgSyncAt >= 5 * 60_000) {
          this.lastStillBgSyncAt = now;
          void this.crews.catchUp().catch(() => undefined);
        }
        return;
      }
      const p = this.tracking.currentProfile;
      if (p !== 'driving' && p !== 'navigating') {
        if (now - this.lastStillBgSyncAt < 15 * 60_000) return;
        this.lastStillBgSyncAt = now;
      }
      void this.radioWindow(12_000);
    };
    const sub = AppState.addEventListener('change', () => this.governRadio());
    this.radioOffs.push(
      () => sub.remove(),
      // Re-evaluate radio shutdown as soon as a drive-along session ends while backgrounded.
      useDriveAlong.subscribe((st, prev) => {
        if (Boolean(st.session) !== Boolean(prev.session)) this.governRadio();
      }),
      // Never close relays while an SOS or safety check-in is active (outgoing or incoming).
      useSos.subscribe((st, prev) => {
        const had = Boolean(prev.mine) || Object.keys(prev.alerts).length > 0;
        const has = Boolean(st.mine) || Object.keys(st.alerts).length > 0;
        if (had !== has) this.governRadio();
      }),
      useCheckIn.subscribe((st, prev) => {
        const had = Boolean(prev.ask) || Object.keys(prev.alerts).length > 0;
        const has = Boolean(st.ask) || Object.keys(st.alerts).length > 0;
        if (had !== has) this.governRadio();
      }),
      // While the relays are closed this is the only listener for pushes from a live JS context.
      platform.wake.onPing(() => {
        if (this.radioMode !== 'full') void this.radioWindow();
      }),
    );
    this.governRadio();
  }

  /**
   * Background + still + no drive-along + nothing awaiting an ack, for RADIO_LINGER_MS: narrow to the sentinel socket
   * (narrowRadio) or, without a live process, close every relay socket and WebRTC link. We widen on foreground, on
   * moving, on a wake-worthy arrival, on an optional push ping or before sending. Replay on widen starts from the
   * crew's last-online stamp, which stops advancing while narrowed/closed, so durable events are never skipped.
   */
  private governRadio(): void {
    if (!this.running) return;
    const active = AppState.currentState === 'active';
    this.crews.setForeground(active);
    const safetyActive =
      Boolean(useSos.getState().mine) ||
      Object.keys(useSos.getState().alerts).length > 0 ||
      Boolean(useCheckIn.getState().ask) ||
      Object.keys(useCheckIn.getState().alerts).length > 0;
    const now = Date.now();
    const inWindow = now < this.radioUntil;
    const idle = !active && this.tracking.currentProfile === 'still' && !useDriveAlong.getState().session && !safetyActive && !inWindow;
    if (this.radioTimer) clearTimeout(this.radioTimer);
    this.radioTimer = null;
    if (active || !inWindow) {
      if (this.windowTimer) clearTimeout(this.windowTimer);
      this.windowTimer = null;
      this.radioUntil = 0;
    }
    if (!idle) {
      if (!inWindow || active) this.windowClose = false;
      if (this.radioMode !== 'full') void this.reopenRadio();
      return;
    }
    if (this.radioMode !== 'full') return;
    const stopRelaysNow = () => {
      if (this.crews.connectivity().queued > 0) return this.governRadio();
      const safetyNow =
        Boolean(useSos.getState().mine) ||
        Object.keys(useSos.getState().alerts).length > 0 ||
        Boolean(useCheckIn.getState().ask) ||
        Object.keys(useCheckIn.getState().alerts).length > 0;
      if (
        AppState.currentState === 'active' ||
        this.tracking.currentProfile !== 'still' ||
        Boolean(useDriveAlong.getState().session) ||
        safetyNow ||
        Date.now() < this.radioUntil
      ) {
        return this.governRadio();
      }
      this.windowClose = false;
      void this.narrowRadio();
    };
    if (this.windowClose && this.crews.connectivity().queued === 0) {
      this.windowClose = false;
      stopRelaysNow();
      return;
    }
    this.windowClose = false;
    this.radioTimer = setTimeout(() => {
      this.radioTimer = null;
      stopRelaysNow();
    }, platform.os === 'ios' ? RADIO_LINGER_MS_IOS : RADIO_LINGER_MS);
  }

  /**
   * Idle radio (D5 follow-up, "sentinel"): with a live process (Android location foreground service, or iOS
   * continuous still-profile updates) keep ONE relay socket per transport mode subscribed to our topics and close the
   * rest plus every WebRTC link; friends' emotes, chat, asks and SOS arrive on it with no push app. Wake-worthy
   * arrivals widen the radio. Without a live process the socket would die in Doze/suspension anyway: close everything
   * (the old behaviour; ntfy pings and the 15-min sync still reopen it).
   */
  private async narrowRadio(): Promise<void> {
    if (this.reopening !== null) return;
    const live = await platform.location.isBackgroundRunning().catch(() => false);
    if (this.reopening !== null || this.radioMode !== 'full' || !this.crews.started) return;
    // The app may have come to the foreground, started moving or raised a safety alert during the await.
    if (!this.radioIdleNow()) return this.governRadio();
    const keep = live ? this.crews.sentinelRelays() : [];
    if (keep.length > 0) {
      this.crews.enterSentinel(() => {
        radioStats.sentinelWakes++;
        void this.radioWindow();
      });
      radioStats.sentinelEnters++;
      this.radioMode = 'sentinel';
    } else {
      this.crews.stop();
      this.radioMode = 'closed';
      radioStats.closedFallbacks++;
    }
    const urls = [...(this.pool.listConnectionStatus?.().keys() ?? [])].filter((u) => !keep.some((k) => sameRelay(k, u)));
    if (urls.length) this.pool.close?.(urls);
    this.sentinelKeep = keep;
    if (keep.length) setRelayPing(this.pool, keep, SENTINEL_PING_MS);
    radioStats.mode = this.radioMode;
  }

  /** The relays the sentinel kept when it narrowed, so exactly those get their normal keep-alive back. */
  private sentinelKeep: string[] = [];
  private lastFailoverAt = 0;

  /** A sentinel socket was dropped (dead, half-open, closed): move the sentinel to the next relay (at most every 30 s). */
  private onRelayGone = (url: string): void => {
    if (this.radioMode !== 'sentinel' || !this.sentinelKeep.some((k) => sameRelay(k, url))) return;
    if (Math.abs(Date.now() - this.lastFailoverAt) < 30_000) return;
    this.lastFailoverAt = Date.now();
    void this.crews.failoverSentinel().catch(() => undefined).then(() => {
      if (this.radioMode !== 'sentinel') return;
      this.sentinelKeep = this.crews.sentinelRelays();
      setRelayPing(this.pool, this.sentinelKeep, SENTINEL_PING_MS);
    });
  };

  /** Still backgrounded, still, nothing awaiting, no safety alert, no radio window: safe to narrow or close. */
  private radioIdleNow(): boolean {
    const safety =
      Boolean(useSos.getState().mine) ||
      Object.keys(useSos.getState().alerts).length > 0 ||
      Boolean(useCheckIn.getState().ask) ||
      Object.keys(useCheckIn.getState().alerts).length > 0;
    return AppState.currentState !== 'active' && this.tracking.currentProfile === 'still' && !useDriveAlong.getState().session && !safety && Date.now() >= this.radioUntil;
  }

  private reopening: Promise<void> | null = null;
  private reopenRadio(): Promise<void> {
    this.reopening ??= (async () => {
      const mode = this.radioMode;
      this.radioMode = 'full';
      radioStats.mode = 'full';
      radioStats.widens++;
      if (mode === 'sentinel') {
        setRelayPing(this.pool, this.sentinelKeep, PING_EVERY_MS);
        this.sentinelKeep = [];
        await this.crews.exitSentinel();
      }
      else await this.crews.start();
      this.crews.setForeground(AppState.currentState === 'active');
      // D135: a home Wi-Fi bulk catch-up that came due while narrowed runs now.
      this.linkBoost?.refresh(true);
      // Avoid forcing a 4-relay broadcast on every stationary iOS background wake; moving wakes still publish immediately.
      if (AppState.currentState !== 'active' && this.tracking.currentProfile === 'still') {
        await this.tracking.maybePublishCurrent().catch(() => undefined);
      } else {
        await this.tracking.publishNow().catch(() => undefined);
      }
    })().finally(() => {
      this.reopening = null;
      void this.governRadio();
    });
    return this.reopening;
  }

  private windowTimer: ReturnType<typeof setTimeout> | null = null;

  /** Keep the radio open for a short window (push ping, periodic sync, an outgoing alert). */
  async radioWindow(ms = RADIO_WINDOW_MS): Promise<void> {
    this.radioUntil = Math.max(this.radioUntil, Date.now() + ms);
    this.windowClose = true;
    if (this.radioTimer) {
      clearTimeout(this.radioTimer);
      this.radioTimer = null;
    }
    const wasClosed = this.radioMode !== 'full';
    if (wasClosed) await this.reopenRadio();
    else await this.crews.catchUp();
    if (this.windowTimer) clearTimeout(this.windowTimer);
    this.windowTimer = setTimeout(() => {
      this.windowTimer = null;
      this.governRadio();
    }, ms + 1000);
  }

  /** Stop and restart every service (benchmark phase changes, transport switches). */
  async restartForBenchmark(): Promise<void> {
    for (const o of this.radioOffs) o();
    this.radioOffs = [];
    if (this.radioTimer) clearTimeout(this.radioTimer);
    this.radioTimer = null;
    if (this.windowTimer) clearTimeout(this.windowTimer);
    this.windowTimer = null;
    this.radioUntil = 0;
    if (useApp.getState().nav?.active) this.nav.end();
    else ghostStop();
    this.hazards.stop();
    this.dashcam.reset();
    this.emotes.stop();
    this.chat.stop();
    this.companions.stop();
    this.copilot.stop();
    this.walkie.stop();
    this.asks.stop();
    this.crewPings.stop();
    this.meetups.stop();
    stopArrivalChip();
    this.regroups.stop();
    this.musicQueues.stop();
    this.memories.stop();
    this.crews.stop();
    this.radioMode = 'full';
    await this.tracking.stop().catch(() => undefined);
    if (this.purgeTimer) clearInterval(this.purgeTimer);
    this.running = false;
    await this.run();
  }

  /** Retention purge + cache cleanup + publish the stats summary (every crew narrows it to its own visibility, D52). */
  async maintenance(): Promise<void> {
    const st = useApp.getState();
    await db.purgeOlderThan(st.settings.retentionDays, Date.now());
    await this.chat.refreshUnread();
    await this.publishStats();
    void this.memories.maintenance();
    // Evict orphaned sprite PNGs & stale temp audio/backup/recap files so on-device storage stays lean.
    const activeProfiles = [
      ...(st.me ? [{ avatar: st.me.avatar, car: st.me.car }] : []),
      ...Object.values(st.allFriends).map((f) => ({ avatar: f.profile.avatar, car: f.profile.car })),
    ];
    pruneUnusedSprites(activeProfiles);
    sweepTempCache(false);
    const now = useApp.getState();
    if (!now.driving && !now.nav?.active) void db.compactDb();
  }

  private lastStatsDigest = '';

  /** Stats summary into the crew docs, plus the leaderboard aggregate sealed per friend (D57). */
  private async publishStats(): Promise<void> {
    const me = useApp.getState().me;
    if (!me || !this.net.router) return;
    const [trips, walks, visits, life, riskingItAt] = await Promise.all([
      db.tripSummaries(),
      db.walks(),
      db.visits(),
      db.lifetime(),
      loadRiskingIt(),
    ]);
    const homes = new Set(this.places.filter((p) => p.type === 'home' && p.owner === me.deviceId).map((p) => p.id));
    const now = Date.now();
    const tz = tzOffsetMin();
    const dayKey = Math.floor((now + tz * 60_000) / 86_400_000);
    const lastTrip = trips.reduce((m, x) => Math.max(m, x.endedAt), 0);
    const paxScoreSum = trips.reduce((a, x) => a + (x.passenger ? 1 : 0) + (x.score ?? 0), 0);
    const lastWalk = walks.reduce((m, x) => Math.max(m, x.endedAt), 0);
    const lastVisit = visits.reduce((m, x) => Math.max(m, x.t), 0);
    const lastRisk = riskingItAt.reduce((m, x) => Math.max(m, x), 0);
    const digest = `${dayKey}|${tz}|${trips.length}:${lastTrip}:${paxScoreSum}|${walks.length}:${lastWalk}|${visits.length}:${lastVisit}|${riskingItAt.length}:${lastRisk}|${life.drives}:${Math.round(life.drivenM)}:${life.walks}:${Math.round(life.walkedM)}|${[...homes].sort().join(',')}`;
    if (!this.lastStatsDigest) this.lastStatsDigest = await db.kvGet<string>('statsDigest.v1', '');
    if (digest === this.lastStatsDigest) return;
    const input = { trips, walks, visits, riskingItAt, lifetime: life };
    const periods = ['week', 'month', 'all'] as const;
    const stats = Object.fromEntries(periods.map((p) => [p, shareableStats(computeStats(input, p, now, tz), ALL_VISIBLE, now)]));
    this.net.publishProfile({ stats });
    this.net.publishStatsAgg(Object.fromEntries(periods.map((p) => [p, aggregateFor(input, p, now, tz, homes)])));
    this.lastStatsDigest = digest;
    void db.kvSet('statsDigest.v1', digest);
  }

  /** Runs headlessly after a push ping / periodic WorkManager job / boot: catch up, ack, notify. */
  private headlessSync(reason: string): Promise<void> {
    const next = this.syncChain.then(() => this.doHeadlessSync(reason), () => this.doHeadlessSync(reason));
    this.syncChain = next.catch(() => undefined);
    return next;
  }

  private async doHeadlessSync(reason: string): Promise<void> {
    await this.boot();
    if (this.crews.count === 0) return;
    // Boot, or movement reported while the process was dead (D129): bring sharing back, not just a sync.
    // Also when the OS restored our location task in a fresh process (it may restart the service): never leave the
    // request running with nothing reading its fixes.
    if (
      (await db.kvGet('onboarded', false)) &&
      (reason === 'boot' || reason === 'activity' || (await platform.location.isBackgroundRunning().catch(() => false)))
    ) {
      const wasRunning = this.running;
      await this.run();
      // Already running (sentinel mode included): fall through to the catch-up below, so the 15-min sync heals a dead socket.
      if (!wasRunning) return;
    }
    if (!this.running) {
      await this.crews.start();
      this.emotes.start();
      this.chat.start();
      this.companions.start();
      this.asks.start();
      this.crewPings.start();
      this.meetups.start();
    this.regroups.start();
    this.musicQueues.start();
      this.memories.start();
      startCheckInReceiver(this.crews, this.me);
      startSosReceiver(this.crews, this.me);
      try {
        // Give relays a brief window to deliver stored events and flush acks without holding a long wakelock.
        await new Promise((r) => setTimeout(r, 5_000));
      } finally {
        if (!this.running) {
          this.emotes.stop();
          this.chat.stop();
          this.companions.stop();
          this.asks.stop();
          this.crewPings.stop();
          this.meetups.stop();
    this.regroups.stop();
    this.musicQueues.stop();
          this.memories.stop();
          this.crews.stop();
          const urls = [...(this.pool.listConnectionStatus?.().keys() ?? [])];
          if (urls.length) this.pool.close?.(urls);
        }
      }
      return;
    }
    if (this.radioMode === 'closed') {
      // Relays closed by the radio governor: open them for this sync window only (bounded so WorkManager/BGAppRefresh releases fast).
      await Promise.race([this.radioWindow(), new Promise<void>((r) => setTimeout(r, 6_000))]);
      return void (await new Promise((r) => setTimeout(r, 3_000)));
    }
    await Promise.race(
      [
        Promise.all([this.crews.catchUp(), this.tracking.maybePublishCurrent()]).then(() => undefined),
        new Promise<void>((r) => setTimeout(r, 6_000)),
      ],
    );
    await new Promise((r) => setTimeout(r, 3_000));
  }

  async saveProfile(p: Omit<Profile, 'deviceId'>): Promise<void> {
    const profile: Profile = { ...p, deviceId: this.me.deviceId };
    await db.kvSet('profile', profile);
    useApp.getState().set({ me: profile });
    if (this.net.router) this.net.publishProfile(profile);
  }

  /** One-shot persisted flag: returns whether it was already set, and sets it. */
  async kvFlag(key: string): Promise<boolean> {
    const was = await db.kvGet<boolean>(key, false);
    if (!was) await db.kvSet(key, true);
    return was;
  }

  async saveSettings(p: Partial<Settings>): Promise<void> {
    useApp.getState().patchSettings(p);
    const s = useApp.getState().settings;
    await db.kvSet('settings', s);
    if (p.lang) setLang(p.lang);
    if (p.lang !== undefined || p.voiceLang !== undefined || p.namesOwnVoice !== undefined) void refreshVoices().catch(() => undefined);
    if (p.transport || p.pcRelayUrl !== undefined) this.net.applyTransportSettings();
    if (p.anonReceive !== undefined) this.hazards?.syncAnonNow();
    if (p.hazardAlerts !== undefined) this.nav?.refreshHazards();
    if (p.autoSwitchFaster === true && useApp.getState().nav?.faster) this.nav?.acceptFaster();
    if (p.checkInWaitMin !== undefined) updateCheckInWait(p.checkInWaitMin);
    if (p.batteryHeartbeat !== undefined) this.tracking.heartbeatRefresh();
    if (p.homeWifiBoost !== undefined || p.groupHub !== undefined) this.linkBoost?.refresh(true);
    if (p.moments === false) useApp.getState().set({ moments: [] });
    if (p.drivingEmotePopups === false && (useApp.getState().driving || useApp.getState().nav?.active === true)) {
      useApp.getState().set({ emotes: [] });
    }
    if (p.ghostRider === false) ghostStop();
    else if (p.ghostRider === true && useApp.getState().nav?.active) {
      const nav = useApp.getState().nav!;
      void ghostStart(useApp.getState().fix, nav.destination);
    }
    if (p.retentionDays !== undefined) {
      if (this.running) void this.maintenance();
      else if (this.booted) void db.purgeOlderThan(s.retentionDays, Date.now()).then(() => this.chat?.refreshUnread());
    }
    if (p.ghost !== undefined) {
      if (p.ghost) void this.companions?.pauseForGhost();
      if (this.net.router) {
        const fix = useApp.getState().fix;
        if (fix) {
          await this.net.publishPresence({ lat: fix.lat, lng: fix.lng, acc: fix.accuracy, spd: fix.speed, hdg: fix.heading, act: useApp.getState().activity, ...(await currentBattery()), t: Date.now(), prec: 'p' });
        } else if (p.ghost) {
          await this.net.publishPresence({ lat: 0, lng: 0, acc: 0, spd: null, hdg: null, act: 'unknown', bat: null, chg: false, t: Date.now(), prec: 'p' });
        }
      }
    }
  }

  /** Publish the last fix now under the current sharing (a hidden view sends its marker). */
  private async publishFixNow(): Promise<void> {
    const fix = useApp.getState().fix;
    if (this.net.router) {
      if (fix) await this.net.publishPresence({ lat: fix.lat, lng: fix.lng, acc: fix.accuracy, spd: fix.speed, hdg: fix.heading, act: useApp.getState().activity, ...(await currentBattery()), t: Date.now(), prec: 'p' });
      else await this.net.publishPresence({ lat: 0, lng: 0, acc: 0, spd: null, hdg: null, act: 'unknown', bat: null, chg: false, t: Date.now(), prec: 'p' }, { onlyHidden: true });
    }
  }

  /** A crew's policy changed (or a crew was added): re-apply places, profile and presence under the new policy. */
  private async reapplySharing(): Promise<void> {
    for (const p of this.places) this.net.doc.putPlace(p);
    const me = useApp.getState().me;
    if (me) this.net.publishProfile({});
    useApp.getState().set({ places: this.allPlaces() });
    const fix = useApp.getState().fix;
    if (this.net.router) {
      if (fix) await this.net.publishPresence({ lat: fix.lat, lng: fix.lng, acc: fix.accuracy, spd: fix.speed, hdg: fix.heading, act: useApp.getState().activity, ...(await currentBattery()), t: Date.now(), prec: 'p' });
      else await this.net.publishPresence({ lat: 0, lng: 0, acc: 0, spd: null, hdg: null, act: 'unknown', bat: null, chg: false, t: Date.now(), prec: 'p' }, { onlyHidden: true });
    }
  }

  async finishOnboarding(): Promise<void> {
    await db.kvSet('onboarded', true);
    useApp.getState().set({ onboarded: true });
    await this.run();
  }

  // --- places (F7) ------------------------------------------------------------------------------------------------

  allPlaces(): Place[] {
    const shared = this.net?.doc ? this.net.doc.sharedPlaces() : [];
    const mine = new Map(this.places.map((p) => [p.id, p]));
    return [...this.places, ...shared.filter((p) => !mine.has(p.id))];
  }

  /** One-time upgrade of stored places (legacy "shared" = every crew whose policy shares places). */
  private async migratePlaces(raw: RawPlace[]): Promise<Place[]> {
    const legacy = this.crews.ids.filter((id) => this.crews.policy(id).places);
    const out: Place[] = [];
    for (const r of raw) {
      const p = normalizePlace(r, legacy);
      if (needsMigration(r)) await db.savePlace(p);
      out.push(p);
    }
    return out;
  }

  async savePlace(input: Place): Promise<void> {
    const p = normalizePlace(input, this.crews.ids);
    await db.savePlace(p);
    this.places = [...this.places.filter((x) => x.id !== p.id), p];
    // Into the docs of crews it is shared with and whose policy shares places; removed from every other crew doc.
    this.net.doc.putPlace(p);
    useApp.getState().set({ places: this.allPlaces() });
    await this.tracking.registerGeofences();
  }

  async deletePlace(id: string): Promise<void> {
    await db.deletePlace(id);
    this.places = this.places.filter((p) => p.id !== id);
    this.net.doc.removePlace(id);
    useApp.getState().set({ places: this.allPlaces() });
    await this.tracking.registerGeofences();
  }

  // --- encrypted backup (owner's own Drive via the system share sheet) ---------------------------------------------

  /** Returns a file to save plus a recovery key the user must keep (shown once). */
  async exportBackup(): Promise<{ file: File; recoveryKey: string }> {
    const s = sodium();
    const payload = {
      v: 1,
      at: Date.now(),
      profile: useApp.getState().me,
      settings: useApp.getState().settings,
      places: this.places, // includes private places — only inside this encrypted file
      trips: await Promise.all((await db.tripSummaries()).map((t) => db.loadTrip(t.id))),
      walks: await db.walks(),
      visits: await db.visits(),
      lifetime: await db.lifetime(),
    };
    const key = s.randombytes_buf(32);
    const nonce = s.randombytes_buf(24);
    const box = s.crypto_secretbox_easy(utf8(JSON.stringify(payload)), nonce, key);
    const file = new File(Paths.cache, `crewmap-backup-${new Date().toISOString().slice(0, 10)}.cmb`);
    file.create({ overwrite: true });
    await file.write(b64(concat(nonce, box)));
    return { file, recoveryKey: b64(key) };
  }

  async importBackup(file: File, recoveryKey: string): Promise<void> {
    const raw = unb64(await file.text());
    if (raw.length < 24 + 16) throw new Error('invalid backup file');
    const plain = sodium().crypto_secretbox_open_easy(raw.subarray(24), raw.subarray(0, 24), unb64(recoveryKey.trim()));
    const data = JSON.parse(fromUtf8(plain)) as {
      v?: unknown;
      profile?: Partial<Profile> | null;
      places?: Place[];
      trips?: (Parameters<typeof db.saveTrip>[0] | null)[];
      walks?: Parameters<typeof db.saveWalk>[0][];
      visits?: Parameters<typeof db.saveVisit>[0][];
      settings?: Settings;
      lifetime?: unknown;
    };
    if (data.v !== 1 || !Array.isArray(data.places) || !Array.isArray(data.trips) || !Array.isArray(data.walks)) {
      throw new Error('unsupported backup format');
    }
    if (data.profile && typeof data.profile.name === 'string') {
      const cur = useApp.getState().me;
      if (cur || (data.profile.avatar && data.profile.car)) {
        const merged: Profile = {
          ...(cur ?? { deviceId: this.me.deviceId, name: data.profile.name, avatar: data.profile.avatar!, car: data.profile.car! }),
          ...data.profile,
          deviceId: this.me.deviceId,
        };
        await this.saveProfile(merged);
      }
    }
    for (const p of data.places) await this.savePlace(normalizePlace(p as RawPlace, this.crews.ids));
    // Lifetime totals (D144): keep the one covering more; rows that ended before it are already counted in it.
    const life = mergeLifetime(await db.lifetime(), parseLifetime(data.lifetime));
    await db.putLifetime(life);
    for (const t of data.trips) if (t && t.endedAt >= life.before) await db.saveTrip(t);
    for (const w of data.walks) if (w && w.endedAt >= life.before) await db.saveWalk(w);
    if (Array.isArray(data.visits)) {
      const existing = await db.visits();
      const seen = new Set(existing.map((v) => `${v.t}:${v.placeKey}`));
      for (const v of data.visits) {
        if (!v || !Number.isFinite(v.t) || typeof v.placeKey !== 'string') continue;
        if (!Number.isFinite(v.lat) || !Number.isFinite(v.lng)) continue;
        const k = `${v.t}:${v.placeKey}`;
        if (seen.has(k)) continue;
        seen.add(k);
        await db.saveVisit(v);
      }
    }
    // Backups from before D52 carry the global sharing keys: sharing is per crew now, so they are dropped.
    if (data.settings) await this.saveSettings(splitLegacySharing(data.settings).settings);
  }

  // --- account deletion (X2) ----------------------------------------------------------------------------------------

  async deleteAccount(): Promise<void> {
    for (const id of this.crews.ids) await this.crews.leave(id).catch(() => undefined);
    this.bootAppSub?.remove();
    this.bootAppSub = null;
    for (const o of this.radioOffs) o();
    this.radioOffs = [];
    if (this.radioTimer) clearTimeout(this.radioTimer);
    this.radioTimer = null;
    if (this.windowTimer) clearTimeout(this.windowTimer);
    this.windowTimer = null;
    this.radioUntil = 0;
    resetSos();
    resetDelayOutbox();
    await this.tracking.stop().catch(() => undefined);
    if (useApp.getState().nav?.active) this.nav.end();
    else ghostStop();
    this.hazards.stop();
    this.dashcam.reset();
    this.emotes.stop();
    this.chat.stop();
    this.companions.stop();
    this.copilot.stop();
    this.walkie.stop();
    this.crews.stop();
    this.radioMode = 'full';
    if (this.purgeTimer) clearInterval(this.purgeTimer);
    this.purgeTimer = null;
    platform.wake.unregister();
    await platform.geofence.clear().catch(() => undefined);
    this.asks.stop();
    this.crewPings.stop();
    this.meetups.stop();
    stopArrivalChip();
    this.regroups.stop();
    this.musicQueues.stop();
    this.memories.stop();
    this.places = [];
    useAsks.setState({ entries: [] });
    useCheckIn.setState({ ask: null, alerts: {}, watchUntil: null, watchAsk: null });
    useParking.setState({ state: { spot: null, noticed: false }, walk: null });
    useMemories.setState({ rows: [], loaded: false, rev: 0, card: null });
    useQuips.setState({ saved: [], received: [] });
    useDriveAlong.setState({ session: null, invites: [], etaIn: {}, routes: {} });
    useCompanionLive.setState({ live: {}, convoy: null });
    useCopilot.setState({ role: null, peer: null, peerName: '', sid: null, sync: null, syncAt: 0, prompt: null, notice: null, stop: null });
    useWalkie.setState({ recording: false, notice: null });
    this.meetups.reset();
    this.regroups.reset();
    this.musicQueues.reset();
    resetSongLog();
    await deleteSupertonicVoice().catch(() => undefined);
    await db.wipeAll();
    resetExplore();
    await wipeOfflinePacks().catch(() => undefined);
    wipeMemoryPhotos();
    wipeSprites();
    try {
      const quipsDir = new Directory(Paths.document, 'quips');
      if (quipsDir.exists) quipsDir.delete();
    } catch { /* ignore */ }
    sweepTempCache(true);
    clearErrors();
    await clearMapboxToken().catch(() => undefined);
    await deleteIdentity();
    this.running = false;
    this.booted = null;
    useApp.getState().set({
      me: null,
      circle: null,
      crews: [],
      crewFilter: null,
      sharing: {},
      shareOverrides: {},
      shareAllFriends: null,
      allFriends: {},
      friends: {},
      onboarded: false,
      places: [],
      hazards: [],
      emotes: [],
      emoteDigest: {},
      chatUnread: {},
      nav: null,
      navSummary: null,
      lastTripEnd: null,
      fix: null,
      moments: [],
      mapboxKeyTrouble: null,
      customMapboxKey: false,
    });
  }
}

export const engine = new Engine();

let sweptOnce = false;

/** Orphaned temp files (all of them on an account wipe) and, once per launch, 3D parts of earlier app versions. */
function sweepTempCache(all: boolean): void {
  try {
    const cache = new Directory(Paths.cache);
    sweepTemp(cache, Date.now(), all);
    if (sweptOnce || all) return;
    sweptOnce = true;
    // Only invoke all 330 GLB require() thunks once per app version upgrade, not on every cold launch.
    const ver = String(Constants.expoConfig?.version ?? '');
    void db
      .kvGet<string>('partsSweptVer', '')
      .then((last) => {
        if (ver && last === ver) return;
        sweepStaleParts(cache, () => new Set(Object.values(PARTS).flatMap((m) => (m ? [Asset.fromModule(m()).hash ?? ''] : [])).filter(Boolean)));
        if (ver) void db.kvSet('partsSweptVer', ver);
      })
      .catch(() => undefined);
  } catch {
    // non-fatal
  }
}

/** The current battery reading for an out-of-cadence presence, so it never resets a friend's battery to unknown. */
async function currentBattery(): Promise<{ bat: number | null; chg: boolean }> {
  const b = await platform.power.battery().catch(() => ({ level: null, charging: false }));
  return { bat: b.level, chg: b.charging };
}
