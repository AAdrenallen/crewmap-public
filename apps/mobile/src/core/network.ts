import { AppState } from 'react-native';
import { platform } from '@crewmap/platform';
import {
  authorKeys,
  CircleSync,
  DEFAULT_PUBLIC_RELAYS,
  docStatsPolicy,
  PresenceBook,
  PresencePublisher,
  peerSupports,
  profileForPolicy,
  Router,
  unb64,
  StatsAggChannel,
  ViewerDemand,
  type DeviceIdentity,
  type FriendPresence,
  type HubStatus,
  type Presence,
  type RelayPool,
  ReplayCursors,
  type SharingPolicy,
  type UserOverride,
  type WakeService,
} from '@crewmap/p2p';
import { DEFAULT_AVATAR, DEFAULT_CAR } from '@crewmap/shared/avatar';
import type { CircleManager } from './circle';
import { CircleDoc } from './doc';
import { kvGet, kvSet, ydocStore } from './db';
import { useApp, type FriendView, type Profile } from './store';
import { reportRelayDown, sameRelay } from './relayPool';
import { onTripNow } from './tripGate';

/** UnifiedPush endpoints are plain HTTPS URLs (ntfy topic); a ping is an empty POST. */
const ntfyWake: WakeService = {
  endpoint: async () => platform.wake.endpoint(),
  ping: async (endpoint, urgent) => {
    if (!/^https:\/\//.test(endpoint)) return false;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8_000);
    try {
      const res = await fetch(endpoint, { method: 'POST', body: '', headers: { 'X-Priority': urgent ? '5' : '4' }, signal: ctl.signal });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  },
};

/**
 * One 5-min timer (inside the 10-min replay overlap) for every crew (a timer per crew woke the CPU N times a minute): each running network registers its
 * last-online writer here and the timer exists only while at least one is registered.
 */
const onlineWriters = new Set<() => void>();
let onlineTimer: ReturnType<typeof setInterval> | null = null;
function trackOnline(write: () => void): () => void {
  onlineWriters.add(write);
  onlineTimer ??= setInterval(() => onlineWriters.forEach((w) => w()), 300_000);
  return () => {
    onlineWriters.delete(write);
    if (onlineWriters.size === 0 && onlineTimer) {
      clearInterval(onlineTimer);
      onlineTimer = null;
    }
  };
}

/** Friends' relay author keys of these days (slow to work out, see AuthorKeys), kept across launches. */
const AUTHOR_KEYS = 'authorKeys.v1';

/** D135 link state from LinkBoost, applied to every crew router. */
export interface LinkState {
  groupHub: boolean;
  status: HubStatus;
  warm: string[];
  near: string[];
}

/**
 * One crew's transport: its router (own epoch keys / Nostr topics), its Yjs doc, presence in and out. Everything
 * this phone sends here passes through the crew's sharing policy first (D26).
 */
export class Network {
  readonly pool: RelayPool;
  router: Router | null = null;
  sync: CircleSync | null = null;
  readonly doc = new CircleDoc();
  presencePub: PresencePublisher | null = null;
  presenceBook: PresenceBook | null = null;
  /** Whether anyone in this crew has the app open (protocol 4), and my own "watching" signal. */
  demand: ViewerDemand | null = null;
  /** Leaderboard aggregates, sealed per recipient (protocol 9, D57). */
  aggs: StatsAggChannel | null = null;
  private offs: (() => void)[] = [];
  private sentinelOff: (() => void) | null = null;
  private readonly seenNostrIds = new Set<string>();
  private readonly seenEnvelopeIds = new Set<string>();
  /** D136: per-relay replay cursors, kept across router restarts like the seen sets (in memory only). */
  private readonly replayCursors = new ReplayCursors();
  private docHydrated = false;
  private hasLoadedPresence = false;

  constructor(
    readonly me: DeviceIdentity,
    readonly circle: CircleManager,
    pool: RelayPool,
    readonly policy: () => SharingPolicy,
    private readonly overrides: () => Readonly<Record<string, UserOverride>>,
    private readonly onFriends: () => void,
    private readonly allFriendsOverride: () => UserOverride | null = () => null,
  ) {
    this.pool = pool;
  }

  publicRelays(): string[] {
    return DEFAULT_PUBLIC_RELAYS;
  }

  async start(): Promise<void> {
    const st = this.circle.state;
    if (!st || this.router) return;
    const s = useApp.getState().settings;
    const router = new Router({
      self: this.me,
      circle: () => this.circle.state!,
      pool: this.pool,
      publicRelays: this.publicRelays(),
      pcRelays: s.pcRelayUrl ? [s.pcRelayUrl] : [],
      config: s.transport,
      direct: platform.createDirectLinks(this.me.deviceId),
      wake: ntfyWake,
      wakeEndpointOf: (id) => this.doc.profile(id)?.wake ?? null,
      seenNostrIds: this.seenNostrIds,
      seenEnvelopeIds: this.seenEnvelopeIds,
      replayCursors: this.replayCursors,
      // Capability masks from friends' last presence (persisted in the presence cache): unknown keeps the circle topic.
      peerCaps: (id) => this.presenceBook?.get(id)?.cp,
      // Newest fix held per friend (same cache): an app-open fetch asks only for fixes after it.
      presenceHeldAt: (id) => this.presenceBook?.get(id)?.t,
      // D135 group relay hub (setting; status and near crewmates come from LinkBoost via applyLinks).
      groupHub: s.groupHub && !(platform.os === 'ios' && AppState.currentState !== 'active'),
    });
    this.router = router;
    const sync = new CircleSync(this.doc.doc, router, ydocStore(st.circleId));
    this.sync = sync;
    const book = new PresenceBook(router, this.me);
    this.presenceBook = book;
    const cacheKey = `presenceCache:${st.circleId}`;
    const cachedPresence = await kvGet<FriendPresence[]>(cacheKey, []);
    if (this.router !== router) {
      router.stop();
      return;
    }
    if (cachedPresence.length) book.hydrate(cachedPresence);
    authorKeys.load(await kvGet<unknown>(AUTHOR_KEYS, null));
    if (this.router !== router) {
      router.stop();
      return;
    }
    let cacheSaveTimer: ReturnType<typeof setTimeout> | null = null;
    let presenceCacheDirty = false;
    const flushPresenceCache = () => {
      if (cacheSaveTimer) {
        clearTimeout(cacheSaveTimer);
        cacheSaveTimer = null;
      }
      if (!presenceCacheDirty || this.presenceBook !== book) return;
      presenceCacheDirty = false;
      void kvSet(cacheKey, book.snapshot()).catch(() => undefined);
    };
    const schedulePresenceCache = () => {
      presenceCacheDirty = true;
      if (cacheSaveTimer) return;
      cacheSaveTimer = setTimeout(flushPresenceCache, 5_000);
    };
    this.presencePub = new PresencePublisher(router, () => this.friendIds());
    this.demand = new ViewerDemand(router, () => this.friendIds(), (id) => book.get(id));
    this.aggs = new StatsAggChannel(router, this.me, () => this.friendIds(), (id) => {
      const pk = this.circle.state?.members.get(id)?.boxPk;
      return pk ? unb64(pk) : null;
    }, (id) => book.get(id));
    const nowS = Math.floor(Date.now() / 1000);
    const onlineKey = `lastOnline:${st.circleId}`;
    const lastOnline = await kvGet<number>(onlineKey, 0);
    if (this.router !== router) {
      router.stop();
      return;
    }
    // Replay 2 h only on cold boot (never hydrated yet); otherwise resume from lastOnline - 10m.
    const baseSince = Math.max(nowS - 3 * 86_400, lastOnline - 600);
    const needWideReplay = lastOnline === 0 || (!this.hasLoadedPresence && cachedPresence.length === 0);
    const sinceS = needWideReplay ? Math.min(nowS - 7200, baseSince) : baseSince;
    this.hasLoadedPresence = true;
    router.start(sinceS);
    // Frozen while in sentinel mode: one socket up is not "online on every relay", and widening replays from here.
    const saveAuthorKeys = () => {
      if (authorKeys.dirty) void kvSet(AUTHOR_KEYS, authorKeys.entries(Date.now())).catch(() => undefined);
    };
    const markOnline = () => {
      saveAuthorKeys();
      if (router.inSentinel) return this.checkSentinel(router);
      if (this.connectivity().relaysUp > 0) void kvSet(onlineKey, Math.floor(Date.now() / 1000));
    };
    const untrack = trackOnline(markOnline);
    this.offs.push(() => {
      untrack();
      markOnline();
      saveAuthorKeys();
      flushPresenceCache();
    });
    await sync.start({ skipInitialLoad: this.docHydrated });
    this.docHydrated = true;
    if (this.router !== router) {
      sync.stop();
      router.stop();
      return;
    }
    let lastEpoch = st.epoch;
    let lastMemberSig = [...st.members.keys()].sort().join(',');
    this.offs.push(
      this.presenceBook.on(() => {
        schedulePresenceCache();
        this.onFriends();
      }),
      this.doc.onChange(() => this.onFriends()),
      this.circle.onChange(() => {
        const cur = this.circle.state;
        const memberSig = cur ? [...cur.members.keys()].sort().join(',') : '';
        if (cur && (cur.epoch !== lastEpoch || memberSig !== lastMemberSig)) {
          const membersChanged = memberSig !== lastMemberSig;
          lastEpoch = cur.epoch;
          lastMemberSig = memberSig;
          if (membersChanged) {
            const me = useApp.getState().me;
            if (me) this.writeProfile(me);
          }
          // From the last stamp taken fully online (frozen while narrowed): new-epoch events from the quiet gap are kept.
          void kvGet<number>(onlineKey, 0).then((l) => {
            if (this.router !== router) return;
            const nowS = Math.floor(Date.now() / 1000);
            router.resubscribe(Math.max(nowS - 3 * 86_400, Math.min(nowS - 600, l - 600)));
          });
        }
        this.onFriends();
      }),
    );
    this.onFriends();
  }

  /** Transport health for the map chip: unacknowledged messages and open relay sockets. */
  connectivity(): { started: boolean; queued: number; relaysUp: number; relaysTotal: number; relays: { url: string; up: boolean }[] } {
    const status = this.pool.listConnectionStatus?.();
    let up = 0;
    const relays: { url: string; up: boolean }[] = [];
    status?.forEach((ok, url) => {
      if (ok) up++;
      relays.push({ url, up: !!ok });
    });
    return { started: !!this.router, queued: this.router?.queued ?? 0, relaysUp: up, relaysTotal: status?.size ?? 0, relays };
  }

  stop(): void {
    for (const o of this.offs) o();
    this.offs = [];
    this.sentinelOff?.();
    this.sentinelOff = null;
    this.demand?.stop();
    this.demand = null;
    this.aggs?.stop();
    this.aggs = null;
    this.presencePub = null;
    this.presenceBook = null;
    this.sync?.stop();
    this.router?.stop();
    this.router = null;
  }

  /** After a wake ping / reconnect: re-subscribe from at least 30 min back (2 h if cold/unhydrated) so 15–60 min background peers are never missed. */
  async catchUp(): Promise<void> {
    if (!this.router) return;
    const lookbackS = (this.presenceBook?.all().length ?? 0) === 0 ? 7200 : 3600;
    this.router.resubscribe(Math.floor(Date.now() / 1000) - lookbackS);
    await this.sync?.announce();
  }

  /** Every 5 min while narrowed: if the first sentinel relay (the public one, when any function uses it) is down, move to the next. */
  private checkSentinel(router: Router): void {
    const keep = router.sentinelRelays();
    const status = this.pool.listConnectionStatus?.();
    if (!status || keep.length === 0) return;
    const up = [...status].some(([url, ok]) => ok && sameRelay(keep[0]!, url));
    if (!up) reportRelayDown(keep[0]!);
  }

  /** The sentinel relay's socket is gone: move to the next relay and replay what the gap may have held. */
  async failoverSentinel(): Promise<void> {
    const r = this.router;
    const st = this.circle.state;
    if (!r || !st || !r.inSentinel) return;
    const l = await kvGet<number>(`lastOnline:${st.circleId}`, 0);
    r.failoverSentinel(Math.max(0, Math.min(Math.floor(Date.now() / 1000) - 600, l - 600)));
  }

  /** Sentinel relay set of this crew (empty when stopped or alone). */
  sentinelRelays(): string[] {
    return this.router?.sentinelRelays() ?? [];
  }

  /** Narrow to the sentinel relays; `onWake` fires when a wake-worthy kind arrives there. */
  enterSentinel(onWake: () => void): void {
    const r = this.router;
    const st = this.circle.state;
    if (!r || !st) return;
    this.sentinelOff?.();
    this.sentinelOff = r.onSentinelWake(() => onWake());
    r.enterSentinel(Math.floor(Date.now() / 1000) - 600);
  }

  /** Widen back to every relay, replaying from the last stamp taken while fully online (frozen in sentinel). */
  async exitSentinel(): Promise<void> {
    const r = this.router;
    const st = this.circle.state;
    this.sentinelOff?.();
    this.sentinelOff = null;
    if (!r || !st || !r.inSentinel) return;
    const lastOnline = await kvGet<number>(`lastOnline:${st.circleId}`, 0);
    const nowS = Math.floor(Date.now() / 1000);
    r.exitSentinel(Math.max(nowS - 3 * 86_400, Math.min(nowS - 3600, lastOnline - 600)));
  }

  /** D135: group hub on/off and status, warm housemates and crewmates beside me (kept to this crew's members). */
  applyLinks(l: LinkState): void {
    const r = this.router;
    if (!r) return;
    const mine = (ids: string[]) => ids.filter((id) => this.has(id));
    r.setGroupHub(l.groupHub);
    r.setHubStatus(l.status);
    r.setWarmPeers(mine(l.warm));
    r.setNearPeers(l.groupHub ? mine(l.near) : []);
  }

  /** D135 home Wi-Fi bulk catch-up: a wide replay and a doc state exchange while the data is free. */
  /** False when it could not run (no router, or narrowed to sentinel). */
  bulkCatchUp(replayS: number): boolean {
    const r = this.router;
    if (!r || r.inSentinel) return false;
    r.resubscribe(Math.floor(Date.now() / 1000) - replayS);
    void this.sync?.announce();
    return true;
  }

  applyTransportSettings(): void {
    const s = useApp.getState().settings;
    this.router?.setPcRelays(s.pcRelayUrl ? [s.pcRelayUrl] : []);
    this.router?.setConfig(s.transport);
  }

  friendIds(): string[] {
    const st = this.circle.state;
    return st ? [...st.members.keys()].filter((id) => id !== this.me.deviceId) : [];
  }

  has(deviceId: string): boolean {
    return deviceId !== this.me.deviceId && !!this.circle.state?.members.has(deviceId);
  }

  /** Writes my full profile, reduced to what this crew's doc may safely hold (respecting All Friends floor). */
  writeProfile(full: Profile): void {
    const pol = docStatsPolicy(this.policy(), this.friendIds(), this.overrides(), this.allFriendsOverride());
    this.doc.setProfile(profileForPolicy(full, pol));
  }

  async publishPresence(p: Presence, opts?: { onlyHidden?: boolean }): Promise<void> {
    if (!this.router || !this.presencePub) return;
    const s = useApp.getState().settings;
    const members = this.circle.state?.members;
    await this.presencePub.publish(p, {
      ghost: s.ghost,
      onTrip: onTripNow(),
      policy: this.policy(),
      overrides: this.overrides(),
      allFriendsOverride: this.allFriendsOverride(),
      ...(opts?.onlyHidden ? { onlyHidden: true } : {}),
      boxPkOf: (id) => {
        const pk = members?.get(id)?.boxPk;
        return pk ? unb64(pk) : null;
      },
      // Unknown (not heard yet) = try; a known older build stays on the crew broadcast.
      canTier: (id) => peerSupports(this.presenceBook?.get(id), 'userShare') !== false,
    });
  }

  /** This crew's view of each member (merged across crews by Crews). */
  friendViews(): Record<string, FriendView> {
    const st = this.circle.state;
    const out: Record<string, FriendView> = {};
    if (!st) return out;
    for (const [id, m] of st.members) {
      if (id === this.me.deviceId) continue;
      const profile = this.doc.profile(id) ?? { deviceId: id, name: m.name, avatar: DEFAULT_AVATAR, car: DEFAULT_CAR };
      out[id] = {
        profile: { ...profile, name: profile.name || m.name },
        presence: this.presenceBook?.get(id) ?? null,
        paused: this.presenceBook?.isPaused(id) ?? false,
        offTrip: this.presenceBook?.isOffTrip(id) ?? false,
        etaS: null,
        routeM: null,
        isOwner: st.ownerId === id,
        crews: [st.circleId],
      };
    }
    return out;
  }
}
