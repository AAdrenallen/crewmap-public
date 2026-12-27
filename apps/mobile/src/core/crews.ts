import { platform } from '@crewmap/platform';
import { driverTag, mergeEntries, type RoadEntries } from '@crewmap/shared/insight';
import {
  applyTripOnly,
  chatAllowed,
  checkInAllowed,
  replay,
  isAllFriendsCrew,
  mergeOverrides,
  planRideCards,
  type RideCardTarget,
  companionKindAllowed,
  crewThread,
  isCompanionKind,
  isMemoryKind,
  memoryKindAllowed,
  sealJson,
  unb64,
  DEFAULT_PUBLIC_RELAYS,
  DEFAULT_SHARING,
  Mailbox,
  mergePresence,
  migrateCrewStorage,
  migrateSharingGlobals,
  normalizePolicy,
  cleanOverride,
  resolveShareChain,
  type CircleState,
  type CrewStorageV1,
  type CrewStorageV2,
  SHARING_STORAGE_VER,
  type DeliveryReport,
  type DeviceIdentity,
  type FriendPresence,
  type Incoming,
  type Kind,
  type Presence,
  type RelayPool,
  type Router,
  type LegacySharingSettings,
  type SharingPolicy,
  type StoredInviteV1,
  type UserOverride,
  statsAllowed,
  lockoutRemainingMs,
  NO_LOCKOUT,
  normaliseJoinCode,
  recordCodeAttempt,
  resolveJoinCode,
  decodeInvite,
  askedToJoin,
  type CodeLockout,
  sealSos,
  sosRecipients,
  beacon as beaconCodec,
  peerSupports,
  type Beacon,
  type Outgoing,
} from '@crewmap/p2p';
import type { SosMsg } from '@crewmap/shared/safety';
import type { FriendReport, SignedHazardConfig } from '@crewmap/hazards';
import { DEFAULT_AVATAR, DEFAULT_CAR } from '@crewmap/shared/avatar';
import { haversineM } from '@crewmap/shared/geo';
import { restrictAgg, type AggSet, type Period } from '@crewmap/shared/stats';
import { displayEtaS, planEtaRefresh, type EtaBase, type EtaFriendInput, type EtaView } from '@crewmap/shared/etaRefresh';
import { applyPlaceSharing, editSharedPlace, placeFields, readSharedPlace, unsharePlace, type StampedStore, arrivalCrews, placeFromWire, type ArrivalSubscription, type CrewPlaceTarget, type Place } from '@crewmap/shared/places';
import { CircleManager, codeRelays, invitesKey, joinAsks, rememberJoinAsk } from './circle';
import { keepUnchanged } from './friendViews';
import { noteJoinPhase } from './joinProgress';
import { chatDb, deleteCrewKv, kvGet, kvSet } from './db';
import { hasMapboxToken, matrixFrom } from './mapbox';
import { loadCrewBias, setCrewBias } from './etaTruth';
import { DRIVE_SAMPLES_KEY } from './tracking';
import { crewBiasOf, fitClassModels, sampleObs, type DriveSample } from '@crewmap/shared/navigation';
import { Network, type LinkState } from './network';
import { syncPulseWidget } from './pulseWidget';
import { useAsks, withOnceShares } from './asksStore';
import { useApp, type AppFriendAggs, type CrewInfo, type FriendView, type Profile } from './store';
import { onTripNow } from './tripGate';

const STORAGE_KEY = 'crews.v2';
/** Received leaderboard aggregates, by sender (D57). */
const AGG_KEY = 'statsAgg.v1';
/** Crews this phone left (newest last): their mailed logs do not bring them back; joining again by invite does. */
const LEFT_CREWS = 'leftCrews.v1';

interface Crew {
  circle: CircleManager;
  net: Network;
}

/** Which crews may carry a message kind (sender side) and which incoming ones we accept. */
function kindAllowed(kind: Kind, pol: SharingPolicy): boolean {
  if (kind === 'emote' || kind === 'quip' || kind === 'quip-blob') return pol.emotes;
  if (kind === 'chat') return chatAllowed(pol);
  if (kind === 'arrival') return pol.places;
  if (kind === 'check-in') return pol.checkIn === true;
  if (kind === 'hazards' || kind === 'pois') return pol.location !== 'hidden';
  if (isCompanionKind(kind)) return companionKindAllowed(kind, pol);
  if (isMemoryKind(kind)) return memoryKindAllowed(kind, pol);
  return true;
}

/** Merge one crew's view of a friend into another's (most permissive data wins). */
export function mergeFriend(a: FriendView | undefined, b: FriendView): FriendView {
  if (!a) return b;
  const statKeys = (p: Profile) => Object.values(p.stats ?? {}).reduce((n, s) => n + Object.keys(s ?? {}).length, 0);
  const profile = statKeys(b.profile) > statKeys(a.profile) ? { ...a.profile, ...b.profile } : { ...b.profile, ...a.profile };
  return {
    profile,
    presence: mergePresence<FriendPresence>(a.presence, b.presence),
    paused: a.paused && b.paused,
    offTrip: a.paused && b.paused && !!(a.offTrip || b.offTrip),
    etaS: a.etaS ?? b.etaS,
    routeM: a.routeM ?? b.routeM,
    isOwner: a.isOwner || b.isOwner,
    crews: [...new Set([...a.crews, ...b.crews])],
  };
}

/**
 * All of this phone's crews (D26): one CircleManager + Network (own epoch keys, Yjs doc, Nostr topics) per crew,
 * one shared device mailbox, and a facade with the single-network shape tracking / hazards / emotes use. Every
 * outgoing path passes through the target crew's sharing policy; friends in several crews are merged by deviceId.
 */
export class Crews {
  private readonly crews = new Map<string, Crew>();
  private order: string[] = [];
  private sharing: Record<string, SharingPolicy> = {};
  /** Per-friend overrides (D52), applied in every crew that carries that friend. */
  private overrides: Record<string, UserOverride> = {};
  /** All-Friends-wide sharing override: beats any crew policy, beaten by individual `overrides`. */
  private allFriendsOv: UserOverride | null = null;
  private mailbox: Mailbox | null = null;
  private running = false;
  private foreground = false;
  private readonly demandListeners = new Set<(viewer: string) => void>();
  private readonly handlers = new Map<Kind, Set<CrewHandler>>();
  private readonly deliveryHandlers = new Set<(r: DeliveryReport) => void>();
  /** Dead-zone outbox (D106): every acked unicast, with whether anything took it. */
  private readonly outgoingHandlers = new Set<(crewId: string, o: Outgoing) => void>();
  /** Envelope ids that reached nobody on their first send (beacon trigger, D106); trimmed to the last 64. */
  private readonly stranded = new Set<string>();
  private readonly docListeners = new Set<() => void>();
  private readonly attached = new Map<string, (() => void)[]>();
  private readonly etaBase = new Map<string, EtaBase>();
  private readonly etaRouteM = new Map<string, number>();
  private etaCallAt = 0;
  private etaInFlight = false;
  /** Called when a crew's policy changes, so the engine can re-publish places / profile / presence. */
  onPolicyChange: (crewId: string) => void = () => undefined;

  constructor(
    readonly me: DeviceIdentity,
    readonly pool: RelayPool,
    private readonly relays: () => string[] = () => DEFAULT_PUBLIC_RELAYS,
  ) {}

  // --- lifecycle --------------------------------------------------------------------------------------------------

  /**
   * Loads every crew; migrates the single-circle layout on first run (see migrateCrewStorage) and, once, the old
   * global sharing settings into per-crew policies / per-friend overrides (migrateSharingGlobals, D52).
   */
  async load(legacy: LegacySharingSettings | null = null): Promise<void> {
    const v2 = await kvGet<CrewStorageV2 | null>(STORAGE_KEY, null);
    const v1: CrewStorageV1 = v2 ? {} : { circleId: await kvGet<string | null>('circleId', null), invites: await kvGet<StoredInviteV1[]>('invites', []) };
    const st = migrateSharingGlobals(migrateCrewStorage(v1, v2), legacy);
    if (!v2) {
      for (const [id, inv] of Object.entries(st.invites)) await kvSet(invitesKey(id), inv);
    }
    this.sharing = Object.fromEntries(Object.entries(st.sharing).map(([k, v]) => [k, normalizePolicy(v)]));
    this.overrides = { ...(st.overrides ?? {}) };
    this.allFriendsOv = st.allFriendsPolicy ? cleanOverride(st.allFriendsPolicy) : null;
    for (const id of st.circles) {
      const c = this.makeCrew();
      await c.circle.load(id);
      if (c.circle.state) this.adopt(c);
    }
    await this.save();
    this.publishState();
  }

  get count(): number {
    return this.crews.size;
  }

  get ids(): string[] {
    return [...this.order];
  }

  manager(id: string): CircleManager | null {
    return this.crews.get(id)?.circle ?? null;
  }

  network(id: string): Network | null {
    return this.crews.get(id)?.net ?? null;
  }

  /** Called when the device mailbox auto-adopts a crew we were added to while offline/onboarding. */
  onMailboxAdopted: ((circleId: string) => void) | null = null;
  private lastResyncAt = 0;
  private refreshQueued = false;
  private mailboxChain: Promise<void> = Promise.resolve();
  private joiningCount = 0;

  get isJoining(): boolean {
    return this.joiningCount > 0;
  }

  /** Start the device mailbox early (even with 0 crews) so a newly invited phone auto-adopts its crew. */
  /** Relays the mailbox listens on while the radio is narrowed (null = the normal relay list). */
  private mailboxRelays: string[] | null = null;

  async startMailbox(): Promise<void> {
    if (this.mailbox) return;
    const mb = new Mailbox(
      this.pool,
      () => this.mailboxRelays ?? this.relays(),
      this.me,
      (circleId, ops) => {
        this.mailboxChain = this.mailboxChain
          .then(async () => {
            const existing = this.crews.get(circleId);
            if (existing) await existing.circle.absorb(ops);
            else await this.adoptFromMailbox(ops);
          })
          .catch(() => undefined);
      },
      (circleId, from, fromSeq) => void this.crews.get(circleId)?.circle.answerLogRequest(from, fromSeq),
      // D137: another inviter's pending invite, so this phone can answer joins too.
      (circleId, share) => void this.crews.get(circleId)?.circle.receiveShare(share).catch(() => undefined),
    );
    this.mailbox = mb;
    const nowS = Math.floor(Date.now() / 1000);
    const lastMailbox = await kvGet<number>('lastOnline:mailbox', 0);
    if (this.mailbox !== mb) return;
    mb.start(Date.now(), Math.max(nowS - 30 * 86_400, lastMailbox - 600));
    if (!this.mailboxRelays && this.connectivity().relaysUp > 0) void kvSet('lastOnline:mailbox', nowS);
  }

  /** Stop only the pre-onboarding mailbox when backgrounded with 0 crews so no idle relay sockets stay open. */
  stopMailbox(): void {
    this.mailbox?.stop();
    this.mailbox = null;
  }

  private async adoptFromMailbox(ops: Parameters<CircleManager['loadFromOps']>[0]): Promise<void> {
    if (!askedToJoin(await joinAsks(), ops, Date.now())) return;
    let id: string;
    try {
      id = replay(ops, this.me).circleId;
    } catch {
      return;
    }
    const existing = this.crews.get(id);
    if (existing) {
      await existing.circle.absorb(ops);
      return;
    }
    // A crew I left keeps mailing its log to its member list, which may still hold me.
    if ((await kvGet<string[]>(LEFT_CREWS, [])).includes(id)) return;
    if (this.crews.get(id)) {
      await this.crews.get(id)!.circle.absorb(ops);
      return;
    }
    const c = this.makeCrew();
    const ok = await c.circle.loadFromOps(ops);
    if (!ok || !c.circle.state) return;
    this.adopt(c);
    await this.save();
    if (this.running) await this.startCrew(c);
    this.publishState();
    this.refreshFriends();
    this.onPolicyChange(id);
    this.pushAggs(id);
    this.onMailboxAdopted?.(id);
  }

  /** Mailbox, invites and every crew's router. */
  async start(): Promise<void> {
    this.running = true;
    void loadCrewBias();
    if (Object.keys(useApp.getState().friendAggs).length === 0) useApp.getState().set({ friendAggs: await kvGet<AppFriendAggs>(AGG_KEY, {}) });
    await this.startMailbox();
    for (const c of [...this.crews.values()]) await this.startCrew(c);
    // In foreground, periodically re-propagate full membership log for admin crews (at most once per 30 min) so any missed join recovers automatically.
    const now = Date.now();
    if (this.foreground && now - this.lastResyncAt >= 30 * 60_000) {
      this.lastResyncAt = now;
      for (const c of this.crews.values()) void c.circle.resyncMembers().catch(() => undefined);
    }
  }

  stop(): void {
    this.running = false;
    this.mailbox?.stop();
    this.mailbox = null;
    this.mailboxRelays = null;
    for (const [id, c] of this.crews) {
      this.detach(id);
      c.net.stop();
      c.circle.stop();
    }
  }

  /** Union of every crew's sentinel relays (usually one public relay, plus the PC relay when a function uses it). */
  sentinelRelays(): string[] {
    const set = new Set<string>();
    for (const c of this.crews.values()) for (const r of c.net.sentinelRelays()) set.add(r);
    return [...set];
  }

  /**
   * Sentinel mode: every crew router narrows to its sentinel relays (still receiving and acking), direct links close,
   * and the mailbox pauses (joins are rare; it restarts on widen). `onWake` fires for wake-worthy arrivals.
   */
  enterSentinel(onWake: () => void): void {
    if (!this.running) return;
    // Key rotations and membership changes arrive through the mailbox: keep it, on the sentinel relays only.
    this.mailbox?.stop();
    this.mailbox = null;
    for (const c of this.crews.values()) c.net.enterSentinel(onWake);
    this.mailboxRelays = this.sentinelRelays();
    if (this.mailboxRelays.length === 0) this.mailboxRelays = null;
    void this.startMailbox();
  }

  async failoverSentinel(): Promise<void> {
    if (!this.running) return;
    await Promise.all([...this.crews.values()].map((c) => c.net.failoverSentinel()));
    if (!this.running || !this.mailboxRelays) return;
    this.mailboxRelays = this.sentinelRelays();
    this.mailbox?.stop();
    this.mailbox = null;
    await this.startMailbox();
  }

  async exitSentinel(): Promise<void> {
    if (!this.running) return;
    await Promise.all([...this.crews.values()].map((c) => c.net.exitSentinel()));
    for (const c of this.crews.values()) void c.circle.startNetwork();
    this.mailbox?.stop();
    this.mailbox = null;
    this.mailboxRelays = null;
    await this.startMailbox();
  }

  async catchUp(): Promise<void> {
    await Promise.all([...this.crews.values()].map((c) => c.net.catchUp()));
  }

  /** Manual crew refresh: wake sleeping peers, broadcast watch, catch up relays, and re-sync admin membership logs. */
  async pingCrew(): Promise<void> {
    for (const c of this.crews.values()) {
      c.net.demand?.pingNow();
      void c.circle.resyncMembers().catch(() => undefined);
    }
    await this.catchUp();
  }

  get started(): boolean {
    return this.running;
  }

  // --- viewer demand (protocol 4) ---------------------------------------------------------------------------------

  /** Whether anyone in any crew has the app open right now (older builds always count as watching). */
  watched(): boolean {
    for (const c of this.crews.values()) if (c.net.demand?.watched()) return true;
    return false;
  }

  /** My app is open (true) or not: tells every crew, and every crew started later. */
  setForeground(open: boolean): void {
    this.foreground = open;
    for (const c of this.crews.values()) {
      c.net.demand?.setForeground(open);
      // Opening the app fetches each friend's newest fix (presence topic); background resubscribes do not.
      c.net.router?.setForeground(open);
    }
  }

  /** A friend just opened the app (from "nobody watching"). */
  onDemand(cb: (viewer: string) => void): () => void {
    this.demandListeners.add(cb);
    return () => this.demandListeners.delete(cb);
  }

  applyTransportSettings(): void {
    for (const c of this.crews.values()) c.net.applyTransportSettings();
  }

  private links: LinkState | null = null;

  /** D135 (LinkBoost): group hub setting and status, warm housemates, crewmates beside me; every crew, and crews started later. */
  applyLinks(l: LinkState): void {
    this.links = l;
    for (const c of this.crews.values()) c.net.applyLinks(l);
  }

  /** D135 home Wi-Fi bulk catch-up on every crew; false when none could run (radio narrowed or closed). */
  bulkCatchUp(replayS: number): boolean {
    let ran = false;
    for (const c of this.crews.values()) if (c.net.bulkCatchUp(replayS)) ran = true;
    return ran;
  }

  async rotateIfStale(): Promise<void> {
    for (const c of this.crews.values()) await c.circle.rotateIfStale();
  }

  private scheduleRefreshFriends(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    queueMicrotask(() => {
      this.refreshQueued = false;
      this.refreshFriends();
      syncPulseWidget();
    });
  }

  private makeCrew(): Crew {
    const circle = new CircleManager(this.me, this.pool, () => this.mailbox, this.relays);
    const net = new Network(
      this.me,
      circle,
      this.pool,
      () => this.policy(circle.state?.circleId ?? ''),
      () => this.overrides,
      () => this.scheduleRefreshFriends(),
      () => this.allFriendsOv,
    );
    return { circle, net };
  }

  private adopt(c: Crew): string {
    const id = c.circle.state!.circleId;
    this.crews.set(id, c);
    if (!this.order.includes(id)) this.order.push(id);
    this.sharing[id] ??= { ...DEFAULT_SHARING };
    c.circle.onChange((st) => {
      if (!st) void this.drop(id);
      else this.publishState();
    });
    return id;
  }

  private async startCrew(c: Crew): Promise<void> {
    if (!this.running || !c.circle.state) return;
    const id = c.circle.state.circleId;
    const alreadyAttached = this.attached.has(id);
    await c.circle.startNetwork();
    await c.net.start();
    c.net.router?.setForeground(this.foreground);
    if (this.links) c.net.applyLinks(this.links);
    if (alreadyAttached || this.attached.has(id)) return;
    this.attach(id, c);
    const demand = c.net.demand;
    if (demand) {
      demand.setForeground(this.foreground);
      this.attached.get(id)?.push(demand.onDemand((v) => this.demandListeners.forEach((l) => l(v))));
    }
    const aggs = c.net.aggs;
    if (aggs) {
      this.attached.get(id)?.push(aggs.onAgg((s, a, eb) => {
        setCrewBias(s, eb);
        this.onAgg(s, a);
      }));
      this.pushAggs(id);
    }
    const me = useApp.getState().me;
    if (me) c.net.writeProfile({ ...me, wake: platform.wake.endpoint() });
  }

  private attach(id: string, c: Crew): void {
    const r = c.net.router;
    if (!r || this.attached.has(id)) return;
    const offs: (() => void)[] = [];
    for (const [kind, hs] of this.handlers) offs.push(r.on(kind, (m) => this.dispatch(id, kind, m, hs)));
    for (const l of this.docListeners) offs.push(c.net.doc.onChange(l));
    r.onDelivery((d) => {
      for (const h of this.deliveryHandlers) h(d);
    });
    offs.push(
      r.onOutgoing((o) => {
        if (o.reached) this.stranded.delete(o.id);
        else {
          this.stranded.add(o.id);
          if (this.stranded.size > 64) this.stranded.delete(this.stranded.values().next().value!);
        }
        for (const h of this.outgoingHandlers) h(id, o);
      }),
    );
    this.attached.set(id, offs);
  }

  private detach(id: string): void {
    for (const o of this.attached.get(id) ?? []) o();
    this.attached.delete(id);
  }

  private dispatch(crewId: string, kind: Kind, m: Incoming, hs: Set<CrewHandler>): void {
    // Symmetric: apply crew policy + per-friend override so granted per-friend overrides work in both directions.
    const pol = this.effective(crewId, m.sender);
    if (!kindAllowed(kind, pol) && kind !== 'hazards' && kind !== 'pois') return;
    for (const h of hs) h(m, crewId);
  }

  private async drop(id: string): Promise<void> {
    const c = this.crews.get(id);
    if (!c) return;
    this.detach(id);
    c.net.stop();
    c.circle.stop();
    this.crews.delete(id);
    this.order = this.order.filter((x) => x !== id);
    delete this.sharing[id];
    await chatDb.deleteThread(crewThread(id)).catch(() => undefined);
    // After net.stop(), whose last flush writes some of them again (a write landing later goes with the next purge).
    await deleteCrewKv(id).catch(() => undefined);
    if (useApp.getState().crewFilter === id) useApp.getState().set({ crewFilter: null });
    await this.save();
    this.publishState();
    this.refreshFriends();
  }

  private async save(): Promise<void> {
    const v2: CrewStorageV2 = {
      circles: this.order,
      invites: {},
      sharing: this.sharing,
      overrides: this.overrides,
      ...(this.allFriendsOv ? { allFriendsPolicy: this.allFriendsOv } : {}),
      ver: SHARING_STORAGE_VER,
    };
    await kvSet(STORAGE_KEY, v2);
  }

  // --- crew management --------------------------------------------------------------------------------------------

  async create(name: string, myName: string, opts: { checkIn?: boolean } = {}): Promise<string> {
    const c = this.makeCrew();
    await c.circle.create(name, myName);
    const id = this.adopt(c);
    if (opts.checkIn !== undefined) this.sharing[id] = { ...this.policy(id), checkIn: opts.checkIn };
    await this.save();
    await this.startCrew(c);
    this.publishState();
    this.refreshFriends();
    this.onPolicyChange(id);
    this.pushAggs(id);
    return id;
  }

  async join(link: string, myName: string, opts: { checkIn?: boolean } = {}): Promise<string> {
    this.joiningCount++;
    try {
      const c = this.makeCrew();
      c.circle.onJoinPhase = noteJoinPhase;
      const { c: target, g } = decodeInvite(link);
      await kvSet(LEFT_CREWS, (await kvGet<string[]>(LEFT_CREWS, [])).filter((x) => x !== target));
      await rememberJoinAsk(target, g);
      // D137: the inviter also mails the log; if the mailbox adopted the crew first, the join is done.
      await c.circle.join(link, myName, () => {
        const st = this.crews.get(target)?.circle.state;
        return st && st.members.has(this.me.deviceId) ? st : null;
      }, () => this.crews.get(target)?.circle.ops ?? []);
      const id = c.circle.state!.circleId;
      const existing = this.crews.get(id);
      if (existing) {
        // The running crew holds its own copy of the log: hand it what the reply added.
        await existing.circle.absorb(c.circle.ops);
        if (opts.checkIn !== undefined) await this.setPolicy(id, { checkIn: opts.checkIn });
        return id;
      }
      this.adopt(c);
      if (opts.checkIn !== undefined) this.sharing[id] = { ...this.policy(id), checkIn: opts.checkIn };
      await this.save();
      await this.startCrew(c);
      this.publishState();
      this.refreshFriends();
      this.onPolicyChange(id);
      this.pushAggs(id);
      return id;
    } finally {
      this.joiningCount = Math.max(0, this.joiningCount - 1);
    }
  }

  /**
   * Short code → invite link (D34), then the caller continues with the normal link join. Throws 'bad code',
   * 'code locked' (5 misses → 60 s) or 'wrong code'. Malformed input does not count as an attempt.
   */
  async resolveCode(raw: string): Promise<string> {
    const code = normaliseJoinCode(raw);
    if (!code) throw new Error('bad code');
    const lock = await kvGet<CodeLockout>('joinCodeLockout', NO_LOCKOUT);
    if (lockoutRemainingMs(lock, Date.now()) > 0) throw new Error('code locked');
    // argon2id runs synchronously on the JS thread: let the spinner paint first.
    await new Promise((r) => setTimeout(r, 50));
    const link = await resolveJoinCode(this.pool, codeRelays(this.relays()), code);
    await kvSet('joinCodeLockout', recordCodeAttempt(lock, !!link, Date.now()));
    if (!link) throw new Error('wrong code');
    return link;
  }

  /** Leave: admins (not the owner) remove themselves so keys rotate for the rest; then forget locally. */
  async leave(id: string): Promise<void> {
    const c = this.crews.get(id);
    if (!c) return;
    const st = c.circle.state;
    try {
      if (st && c.circle.canInvite && st.ownerId !== this.me.deviceId) await c.circle.leaveAsAdmin();
    } catch {
      // best effort
    }
    await kvSet(LEFT_CREWS, [...(await kvGet<string[]>(LEFT_CREWS, [])).filter((x) => x !== id), id].slice(-50));
    await c.circle.forget();
    await this.drop(id);
  }

  async rename(id: string, name: string): Promise<void> {
    await this.crews.get(id)?.circle.rename(name);
  }

  /**
   * True if every non-self member of `id` is allowed to see my exact location right now (crew + All Friends + overrides +
   * tripOnly + Ghost). Keeps per-member overrides respected on shared Y.Doc road/hazard/report broadcasts.
   */
  private crewSharesLocation(id: string): boolean {
    if (useApp.getState().settings.ghost) return false;
    const onTrip = onTripNow();
    if (applyTripOnly(this.policy(id), onTrip).location !== 'exact') return false;
    const st = this.crews.get(id)?.circle.state;
    if (!st) return false;
    const others = [...st.members.keys()].filter((m) => m !== this.me.deviceId);
    return others.length > 0 && others.every((m) => applyTripOnly(this.effective(id, m), onTrip).location === 'exact');
  }

  /** Highest live location visibility `friendId` receives across all shared crews (multi-crew override transparency). */
  effectiveVisibilityOf(friendId: string): { location: 'exact' | 'approx' | 'city' | 'hidden'; viaCrew: string | null } {
    if (useApp.getState().settings.ghost) return { location: 'hidden', viaCrew: null };
    const onTrip = onTripNow();
    const rank: Record<'exact' | 'approx' | 'city' | 'hidden', number> = { hidden: 0, city: 1, approx: 2, exact: 3 };
    let best: 'exact' | 'approx' | 'city' | 'hidden' = 'hidden';
    let viaCrew: string | null = null;
    for (const [id, c] of this.crews) {
      if (!c.circle.state?.members.has(friendId)) continue;
      const loc = applyTripOnly(this.effective(id, friendId), onTrip).location;
      if (rank[loc] > rank[best]) {
        best = loc;
        viaCrew = c.circle.state.name;
      }
    }
    return { location: best, viaCrew };
  }

  /** Names of crews whose newest epoch key could not be opened on this device (crypto split-brain). */
  lockedOutCrews(): string[] {
    const out: string[] = [];
    for (const c of this.crews.values()) {
      if (c.circle.state?.lockedOut) out.push(c.circle.state.name);
    }
    return out;
  }

  /** Crew road knowledge (D81): writes my entries into every crew that shares location; hidden keeps them local. */
  putRoad(own: RoadEntries, nowMs: number): void {
    for (const [id, c] of this.crews) if (this.crewSharesLocation(id)) c.net.doc.putRoad(own, nowMs);
  }

  /** All crews' road entries merged, and crewmate names by driver tag. */
  roadAll(): { entries: RoadEntries; nameOf: (tag: string) => string | null } {
    let entries: RoadEntries = {};
    for (const c of this.crews.values()) entries = mergeEntries(entries, Object.fromEntries(c.net.doc.road));
    const nameOf = (tag: string): string | null => {
      for (const c of this.crews.values()) {
        for (const m of c.circle.state?.members.keys() ?? []) if (m !== this.me.deviceId && driverTag(m) === tag) return c.net.doc.profile(m)?.name ?? null;
      }
      return null;
    };
    return { entries, nameOf };
  }

  policy(id: string): SharingPolicy {
    return this.sharing[id] ?? DEFAULT_SHARING;
  }

  async setPolicy(id: string, p: Partial<SharingPolicy>): Promise<void> {
    if (!this.crews.has(id)) return;
    this.sharing[id] = { ...this.policy(id), ...p };
    await this.save();
    this.publishState();
    this.onPolicyChange(id);
    this.pushAggs(id);
  }

  /** Where a finished drive's ride card goes (D88). */
  rideCardTargets(): RideCardTarget[] {
    const list = this.order.flatMap((id) => {
      const st = this.crews.get(id)?.circle.state;
      return st ? [{ id, members: [...st.members.keys()], policy: this.policy(id) }] : [];
    });
    return planRideCards(list, this.me.deviceId, this.overrides, this.allFriendsOv);
  }

  /** Effective override for a friend: individual override > All Friends policy. */
  effectiveOverride(friend: string): UserOverride | null {
    return mergeOverrides(this.allFriendsOv, this.overrides[friend]);
  }

  /** What one friend may see through one crew: individual override > All Friends > crew policy. */
  effective(crewId: string, friend: string): SharingPolicy {
    return resolveShareChain(this.policy(crewId), this.allFriendsOv, this.overrides[friend]);
  }

  /** Set (or with null / empty fields, clear) the All-Friends-wide sharing override; re-publishes across every crew. */
  async setAllFriendsOverride(ov: UserOverride | null): Promise<void> {
    this.allFriendsOv = ov ? cleanOverride(ov) : null;
    // Publish synchronously before KV await so rapid consecutive toggles never read stale Zustand state.
    this.publishState();
    await this.save();
    this.onPolicyChange('');
    for (const cid of this.order) this.pushAggs(cid);
  }

  /** Set (or with every field unset, clear) a friend's override; re-publishes like a policy change. */
  async setOverride(friend: string, ov: UserOverride): Promise<void> {
    const clean = cleanOverride(ov);
    if (clean) this.overrides[friend] = clean;
    else delete this.overrides[friend];
    this.publishState();
    await this.save();
    this.onPolicyChange('');
    for (const cid of this.order) this.pushAggs(cid);
  }

  /** True if we can remove `friendId` from at least one crew (admin of a crew containing them, or a 1:1 crew). */
  canRemoveFriend(friendId: string): boolean {
    for (const c of this.crews.values()) {
      const st = c.circle.state;
      if (!st || !st.members.has(friendId)) continue;
      if (c.circle.isAdmin && st.ownerId !== friendId) return true;
      if (st.members.size === 2 && st.members.has(this.me.deviceId) && (!c.circle.isAdmin || st.ownerId === friendId)) return true;
    }
    return false;
  }

  /** Remove a friend from every crew we manage (and leave any 1:1 crew shared only with them). */
  async removeFriend(friendId: string): Promise<{ removedFrom: number; blocked: number }> {
    let removedFrom = 0;
    let blocked = 0;
    for (const id of [...this.order]) {
      const c = this.crews.get(id);
      const st = c?.circle.state;
      if (!c || !st || !st.members.has(friendId)) continue;
      if (c.circle.isAdmin && st.ownerId !== friendId) {
        await c.circle.remove(friendId);
        removedFrom++;
      } else if (st.members.size === 2 && st.members.has(this.me.deviceId) && (!c.circle.isAdmin || st.ownerId === friendId)) {
        await this.leave(id);
        removedFrom++;
      } else {
        blocked++;
      }
    }
    if (blocked === 0 && this.overrides[friendId]) {
      delete this.overrides[friendId];
      await this.save();
      this.publishState();
    }
    this.refreshFriends();
    return { removedFrom, blocked };
  }

  /** Pick (or create) an inviteable crew for the quick "Add friend" flow. */
  async ensureFriendCrew(defaultName = 'Friends', opts: { checkIn?: boolean } = {}): Promise<{ crewId: string; name: string }> {
    const inviteable = this.order
      .map((id) => this.crews.get(id))
      .filter((c): c is Crew => !!c?.circle.state && c.circle.canInvite);
    const preferred = inviteable.find((c) => c.circle.state!.name.toLowerCase() === defaultName.toLowerCase()) ?? inviteable[0];
    if (preferred?.circle.state) return { crewId: preferred.circle.state.circleId, name: preferred.circle.state.name };
    const myName = useApp.getState().me?.name || 'Me';
    const crewId = await this.create(defaultName, myName, opts);
    return { crewId, name: defaultName };
  }

  /** Create a 1-tap invite link/QR for adding a friend; auto-creates a Friends crew if none is inviteable. */
  async addFriendInvite(defaultName = 'Friends', opts: { checkIn?: boolean; ttlMs?: number } = {}): Promise<{ crewId: string; name: string; link: string }> {
    const { crewId, name } = await this.ensureFriendCrew(defaultName, opts);
    const { link } = await this.crews.get(crewId)!.circle.invite(opts.ttlMs);
    return { crewId, name, link };
  }

  /** Create a short timed join code for adding a friend; auto-creates a Friends crew if none is inviteable. */
  async addFriendCode(defaultName = 'Friends', ttlMs?: number, opts: { checkIn?: boolean } = {}): Promise<{ crewId: string; name: string; code: string; expiresAt: number }> {
    const { crewId, name } = await this.ensureFriendCrew(defaultName, opts);
    const created = await this.crews.get(crewId)!.circle.codeInvite(ttlMs);
    return { crewId, name, ...created };
  }

  setFilter(id: string | null): void {
    useApp.getState().set({ crewFilter: id && !isAllFriendsCrew(id) && this.crews.has(id) ? id : null });
    this.refreshFriends();
  }

  // --- store ------------------------------------------------------------------------------------------------------

  focused(): CircleState | null {
    const f = useApp.getState().crewFilter;
    const id = f && this.crews.has(f) ? f : this.order[0];
    return id ? (this.crews.get(id)?.circle.state ?? null) : null;
  }

  private publishState(): void {
    const crews: CrewInfo[] = [];
    for (const id of this.order) {
      const c = this.crews.get(id);
      const st = c?.circle.state;
      if (!c || !st) continue;
      crews.push({ id, name: st.name, ownerId: st.ownerId, epoch: st.epoch, memberIds: [...st.members.keys()], isAdmin: c.circle.isAdmin, canInvite: c.circle.canInvite, isOwner: c.circle.isOwner, inviters: [...st.members.values()].filter((m) => m.role === 'admin').map((m) => m.deviceId) });
    }
    const f = this.focused();
    useApp.getState().set({
      crews,
      sharing: { ...this.sharing },
      shareOverrides: { ...this.overrides },
      shareAllFriends: this.allFriendsOv ? { ...this.allFriendsOv } : null,
      circle: f ? { id: f.circleId, name: f.name, ownerId: f.ownerId, epoch: f.epoch } : null,
    });
  }

  refreshFriends(): void {
    const prev = useApp.getState().allFriends;
    let all: Record<string, FriendView> = {};
    for (const id of this.order) {
      const views = this.crews.get(id)?.net.friendViews() ?? {};
      for (const [fid, v] of Object.entries(views)) all[fid] = mergeFriend(all[fid], v);
    }
    for (const [fid, v] of Object.entries(all)) all[fid] = { ...v, etaS: prev[fid]?.etaS ?? null, routeM: prev[fid]?.routeM ?? null };
    all = keepUnchanged(prev, withOnceShares(all, useAsks.getState().entries, Date.now()));
    const friends = keepUnchanged(useApp.getState().friends, this.filtered(all));
    if (all === prev && friends === useApp.getState().friends) return;
    useApp.getState().set({ allFriends: all, friends });
  }

  private filtered(all: Record<string, FriendView>): Record<string, FriendView> {
    const f = useApp.getState().crewFilter;
    if (!f) return all;
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v.crews.includes(f)));
  }

  private patchFriend(id: string, p: Partial<FriendView>): void {
    const all = useApp.getState().allFriends;
    const cur = all[id];
    if (!cur) return;
    const next = { ...all, [id]: { ...cur, ...p } };
    useApp.getState().set({ allFriends: next, friends: this.filtered(next) });
  }

  // --- outgoing (policy-enforced) ---------------------------------------------------------------------------------

  // --- leaderboard aggregates (protocol 9, D57) ---------------------------------------------------------------------

  private myAggs: AggSet | null = null;

  /** My full aggregates; each crew seals a copy per friend with only the groups that friend may see. */
  publishStatsAgg(aggs: AggSet): void {
    this.myAggs = aggs;
    for (const id of this.order) this.pushAggs(id);
    void this.refreshEtaBias();
  }

  /** My own road-group ETA multipliers from my drive samples, sent with the stats aggregates (D60). */
  private async refreshEtaBias(): Promise<void> {
    const obs = sampleObs(await kvGet<DriveSample[]>(DRIVE_SAMPLES_KEY, []));
    if (obs.length === 0) return;
    const eb = crewBiasOf(fitClassModels(obs));
    for (const c of this.crews.values()) c.net.aggs?.setEtaBias(eb);
  }

  private pushAggs(crewId: string): void {
    const c = this.crews.get(crewId);
    const full = this.myAggs;
    if (!c?.net.aggs || !full) return;
    c.net.aggs.publish((peer) => {
      const pol = this.effective(crewId, peer);
      if (!pol.stats) return null;
      const out: AggSet = {};
      for (const [p, a] of Object.entries(full) as [Period, NonNullable<AggSet[Period]>][]) out[p] = restrictAgg(a, (g) => statsAllowed(pol, g));
      return out;
    });
  }

  private onAgg(sender: string, aggs: AggSet): void {
    const cur = useApp.getState().friendAggs;
    const next = { ...cur, [sender]: { t: Date.now(), a: aggs } };
    useApp.getState().set({ friendAggs: next });
    void kvSet(AGG_KEY, next);
  }

  /** My full profile into every crew doc, reduced per crew policy. */
  publishProfile(p: Partial<Profile>): void {
    const cur = useApp.getState().me;
    const next: Profile = {
      deviceId: this.me.deviceId,
      name: cur?.name ?? 'Me',
      avatar: cur?.avatar ?? DEFAULT_AVATAR,
      car: cur?.car ?? DEFAULT_CAR,
      ...cur,
      ...p,
    };
    useApp.getState().set({ me: next });
    for (const c of this.crews.values()) c.net.writeProfile(next);
  }

  async publishPresence(p: Presence, opts?: { onlyHidden?: boolean }): Promise<void> {
    await Promise.all([...this.crews.values()].map((c) => c.net.publishPresence(p, opts).catch(() => undefined)));
  }

  /** Each crew's collab store (shared editable places, D89) with its membership test. */
  collabStores(): { crewId: string; store: StampedStore; isMember(id: string): boolean }[] {
    return [...this.crews].map(([crewId, c]) => ({ crewId, store: c.net.doc.collab as unknown as StampedStore, isMember: (m: string) => c.net.has(m) }));
  }

  /** Every crew as a place-sharing target (its doc map + places policy). */
  private placeTargets(): (CrewPlaceTarget & { isMember(id: string): boolean })[] {
    return [...this.crews].map(([id, c]) => ({ id, allowsPlaces: this.policy(id).places, places: c.net.doc.places, isMember: (m: string) => c.net.has(m) }));
  }

  /** Crews that may carry an arrival about `placeId` to `to` (place in that crew doc, policy allows places). */
  arrivalCrewsFor(placeId: string, to: string): string[] {
    return arrivalCrews(placeId, to, this.placeTargets());
  }

  private allowedCrews(kind: Kind, to?: string): Crew[] {
    return this.order
      .map((id) => this.crews.get(id))
      .filter((c): c is Crew => {
        const id = c?.circle.state?.circleId ?? '';
        const effOv = to ? this.effectiveOverride(to) : null;
        // A friend hidden by crew policy, All Friends, override, or off-trip tripOnly gets no arrival / departure / driving-home.
        if (to && kind === 'arrival' && (effOv?.location === 'hidden' || applyTripOnly(this.effective(id, to), onTripNow()).location === 'hidden')) return false;
        if (to && kind === 'check-in' && !checkInAllowed(this.effective(id, to), this.overrides[to], this.allFriendsOv)) return false;
        if (!to && (kind === 'hazards' || kind === 'pois') && !this.crewSharesLocation(id)) return false;
        return !!c && !!c.net.router && (!to || c.net.has(to)) && kindAllowed(kind, to ? this.effective(id, to) : this.policy(id));
      });
  }

  /** Crew-wide message into one crew only (crew chat), if its policy allows the kind. */
  async broadcastIn(crewId: string, kind: Kind, payload: Uint8Array): Promise<string> {
    const c = this.crews.get(crewId);
    if (!c?.net.router || !kindAllowed(kind, this.policy(crewId))) return '';
    return c.net.router.broadcast(kind, payload);
  }

  /** Someone would get my check-in alerts (D66). Config only: true while the radio governor has the routers closed. */
  checkInConfigured(): boolean {
    for (const [id, c] of this.crews)
      for (const m of c.circle.state?.members.keys() ?? []) {
        if (m === this.me.deviceId) continue;
        const pol = this.effective(id, m);
        if (kindAllowed('check-in', pol) && checkInAllowed(pol, this.overrides[m], this.allFriendsOv)) return true;
      }
    return false;
  }

  /** Crewmates (deduped over crews) who get my safety check-in alerts (D66). */
  checkInRecipients(): string[] {
    const out = new Set<string>();
    for (const c of this.crews.values())
      for (const m of c.circle.state?.members.keys() ?? []) if (m !== this.me.deviceId && !out.has(m) && this.companionAllowed('check-in', m)) out.add(m);
    return [...out];
  }

  /**
   * SOS (D73) to every current crewmate, once each (first online crew we share), box-sealed per recipient. An explicit
   * SOS ignores sharing policy, like a one-time share. Returns the device ids it went to.
   */
  async sosSend(msg: SosMsg): Promise<string[]> {
    const sent = new Set<string>();
    const b = beaconCodec.fromSos(msg);
    const jobs: Promise<void>[] = [];
    for (const id of this.order) {
      const c = this.crews.get(id);
      const st = c?.circle.state;
      if (!c?.net.router || !st) continue;
      for (const r of sosRecipients([st], this.me.deviceId, useApp.getState().settings.sosRecipients)) {
        if (sent.has(r.deviceId)) continue;
        sent.add(r.deviceId);
        jobs.push(
          c.net.router
            .sendTo(r.deviceId, 'sos', sealSos(r.boxPk, msg))
            .catch(() => '')
            .then((envId) => (b ? this.beaconIfStranded(c, envId, r.deviceId, r.boxPk, b) : undefined)),
        );
      }
    }
    await Promise.all(jobs);
    return [...sent];
  }

  /**
   * Dead-zone micro-beacon (D106): the full message reached nobody, so the same news also goes as 40 sealed bytes,
   * only to a peer that advertises `beacon` (unknown or older builds get just the normal message, retried).
   */
  private async beaconIfStranded(c: Crew, envId: string, to: string, boxPk: string, b: Beacon): Promise<void> {
    if (!envId || !this.stranded.has(envId) || peerSupports(c.net.presenceBook?.get(to), 'beacon') !== true) return;
    const sealed = beaconCodec.seal(boxPk, b);
    if (sealed) await c.net.router?.sendTo(to, 'beacon', sealed).catch(() => '');
  }

  /** Dead-zone outbox (D106): every acked unicast send, per crew, with whether anything took it. */
  onOutgoing(h: (crewId: string, o: Outgoing) => void): () => void {
    this.outgoingHandlers.add(h);
    return () => this.outgoingHandlers.delete(h);
  }

  /** Re-sends a stored envelope through the crew that sealed it; false when that crew is not online. */
  async resend(crewId: string, to: string, kind: Kind, env: Uint8Array): Promise<boolean> {
    const r = this.crews.get(crewId)?.net.router;
    return r ? r.resend(to, kind, env) : false;
  }

  /** Whether some crew shared with `to` may carry this companion kind (D31). */
  companionAllowed(kind: Kind, to: string): boolean {
    return this.allowedCrews(kind, to).length > 0;
  }

  /** The policy `companionSend` would hand `build` for this friend (null = no crew can carry the kind now). */
  companionPolicy(kind: Kind, to: string): SharingPolicy | null {
    const id = this.allowedCrews(kind, to)[0]?.circle.state?.circleId;
    return id ? this.effective(id, to) : null;
  }

  /**
   * Companion message to one friend (D31): carried by the first crew we share with them whose policy allows the kind;
   * `build` gets THAT crew's policy with the friend's override (null = nothing may be sent); box-sealed to the recipient.
   */
  async companionSend(to: string, kind: Kind, build: (pol: SharingPolicy) => unknown, beacon?: Beacon): Promise<boolean> {
    const c = this.allowedCrews(kind, to)[0];
    const id = c?.circle.state?.circleId;
    const pk = c?.circle.state?.members.get(to)?.boxPk;
    if (!c?.net.router || !id || !pk) return false;
    const value = build(this.effective(id, to));
    if (value === null || value === undefined) return false;
    const envId = await c.net.router.sendTo(to, kind, sealJson(unb64(pk), value));
    if (beacon) await this.beaconIfStranded(c, envId, to, pk, beacon);
    return true;
  }

  /**
   * Live companion op (co-pilot sync / ping, D107): gated like `gate` (e.g. 'drive-along') but sent on the ephemeral
   * `kind` through `Router.sendLive`: direct link, else ≤ 1 non-stored relay event per 10 s, never acked or outboxed.
   */
  async liveSend(to: string, gate: Kind, kind: Kind, value: unknown, relayGapMs?: number): Promise<boolean> {
    const c = this.allowedCrews(gate, to)[0];
    const pk = c?.circle.state?.members.get(to)?.boxPk;
    if (!c?.net.router || !pk) return false;
    return (await c.net.router.sendLive(to, kind, sealJson(unb64(pk), value), relayGapMs)) !== 'dropped';
  }

  /** A member's public box key (1:1 chat sealing), from any crew we share with them. */
  boxPkOf(deviceId: string): string | null {
    for (const c of this.crews.values()) {
      const m = c.circle.state?.members.get(deviceId);
      if (m) return m.boxPk;
    }
    return null;
  }

  /** Router-shaped facade; null until at least one crew is online. */
  get router(): CrewRouter | null {
    if (![...this.crews.values()].some((c) => c.net.router)) return null;
    return this.routerFacade;
  }

  private readonly routerFacade: CrewRouter = ((self: Crews): CrewRouter => ({
    on: (kind, h) => {
      let hs = this.handlers.get(kind);
      if (!hs) {
        hs = new Set();
        this.handlers.set(kind, hs);
        for (const [id, c] of this.crews) {
          const set = hs;
          const off = c.net.router?.on(kind, (m) => this.dispatch(id, kind, m, set));
          if (off) this.attached.get(id)?.push(off);
        }
      }
      hs.add(h);
      return () => hs.delete(h);
    },
    /** One crew carries it: the first we share with `to` whose policy allows this kind. */
    sendTo: async (to, kind, payload, via) => {
      const c = this.allowedCrews(kind, to).find((x) => !via || via.includes(x.circle.state?.circleId ?? ''));
      return c?.net.router ? c.net.router.sendTo(to, kind, payload) : '';
    },
    broadcast: async (kind, payload) => {
      const ids = await Promise.all(this.allowedCrews(kind).map((c) => c.net.router!.broadcast(kind, payload)));
      return ids[0] ?? '';
    },
    onDelivery: (h) => {
      this.deliveryHandlers.add(h);
    },
    get stats() {
      return self.statsSum();
    },
  }))(this);

  /** Transport health over all crews (the relay pool is shared, so its sockets count once). */
  connectivity(): { started: boolean; queued: number; relaysUp: number; relaysTotal: number; relays: { url: string; up: boolean }[] } {
    const byUrl = new Map<string, boolean>();
    let started = false;
    let queued = 0;
    let relaysUp = 0;
    let relaysTotal = 0;
    for (const c of this.crews.values()) {
      const k = c.net.connectivity();
      started ||= k.started;
      queued += k.queued;
      relaysUp = Math.max(relaysUp, k.relaysUp);
      relaysTotal = Math.max(relaysTotal, k.relaysTotal);
      for (const r of k.relays) byUrl.set(r.url, byUrl.get(r.url) || r.up);
    }
    return { started, queued, relaysUp, relaysTotal, relays: [...byUrl].map(([url, up]) => ({ url, up })) };
  }

  /** Summed transport counters over all crews (developer screen). */
  statsSum(): RouterStats {
    const out: RouterStats = { sentDirect: 0, sentNostr: 0, sentRelay: 0, received: 0, rejected: 0, wakes: 0, bytesOut: 0, sentHub: 0 };
    for (const c of this.crews.values()) {
      const st = c.net.router?.stats;
      if (st) for (const k of Object.keys(out) as (keyof RouterStats)[]) out[k] += st[k];
    }
    return out;
  }

  /** Doc-shaped facade over every crew doc. */
  readonly doc: CrewDocView = {
    sharedPlaces: () => {
      const seen = new Map<string, Place>();
      for (const c of this.crews.values()) for (const p of c.net.doc.sharedPlaces(this.me.deviceId)) if (!seen.has(p.id)) seen.set(p.id, p);
      return [...seen.values()];
    },
    places: { get: (id) => this.firstOf((c) => { const w = c.net.doc.places.get(id); return w ? placeFromWire(w) : undefined; }) },
    profile: (id) => this.firstOf((c) => c.net.doc.profile(id) ?? undefined) ?? null,
    /** My shared places only enter docs of crews whose policy shares places. */
    putPlace: (p) => {
      applyPlaceSharing(p, this.placeTargets());
      // The owner's edits flow into the shared editable record too (only fields that changed).
      for (const { store } of this.collabStores()) if (readSharedPlace(store, p.id)?.owner === this.me.deviceId) editSharedPlace(store, p.id, this.me.deviceId, placeFields(p), Date.now());
    },
    removePlace: (id) => {
      for (const { store } of this.collabStores()) unsharePlace(store, id, this.me.deviceId);
      for (const c of this.crews.values()) c.net.doc.removePlace(id);
    },
    subscriptions: {
      values: () => {
        const seen = new Map<string, ArrivalSubscription>();
        for (const c of this.crews.values()) for (const [k, s] of c.net.doc.subscriptions) if (!seen.has(k)) seen.set(k, s);
        return seen.values();
      },
      set: (id, s) => {
        for (const c of this.crews.values()) if (c.net.has(s.target) || c.net.has(s.subscriber)) c.net.doc.subscriptions.set(id, s);
      },
      delete: (id) => {
        for (const c of this.crews.values()) c.net.doc.subscriptions.delete(id);
      },
    },
    reports: {
      get: (id) => this.firstOf((c) => c.net.doc.reports.get(id)),
      set: (id, r) => {
        const myVote = r.votes?.[this.me.deviceId] !== undefined;
        const involvesMe = r.by === this.me.deviceId || myVote;
        for (const [cid, c] of this.crews) if (!involvesMe || this.crewSharesLocation(cid)) c.net.doc.reports.set(id, r);
      },
    },
    allReports: () => {
      const seen = new Map<string, FriendReport>();
      for (const c of this.crews.values()) for (const r of c.net.doc.allReports()) if (!seen.has(r.id)) seen.set(r.id, r);
      return [...seen.values()];
    },
    pruneReports: (alive) => {
      for (const c of this.crews.values()) c.net.doc.pruneReports(alive);
    },
    onChange: (cb) => {
      this.docListeners.add(cb);
      const offs = [...this.crews.entries()].map(([id, c]) => {
        const off = c.net.doc.onChange(cb);
        this.attached.get(id)?.push(off);
        return off;
      });
      return () => {
        this.docListeners.delete(cb);
        for (const o of offs) o();
      };
    },
    config: {
      get: (k) => this.focusedCrew()?.net.doc.config.get(k),
      set: (k, v) => this.focusedCrew()?.net.doc.config.set(k, v),
    },
  };

  /** Focused crew's membership (hazard config signer = its owner). */
  readonly circle = ((self: Crews) => ({
    get state(): CircleState | null {
      return self.focused();
    },
  }))(this);

  private focusedCrew(): Crew | null {
    const st = this.focused();
    return st ? (this.crews.get(st.circleId) ?? null) : null;
  }

  private firstOf<T>(f: (c: Crew) => T | undefined): T | undefined {
    for (const id of this.order) {
      const c = this.crews.get(id);
      const v = c ? f(c) : undefined;
      if (v !== undefined) return v;
    }
    return undefined;
  }

  /** Friend card open: that friend's drive time refreshes at once (D45). */
  etaFocus: string | null = null;

  /**
   * F3 / D45: routed ETA + distance from me to friends, demand-driven (`planEtaRefresh`): nothing when no surface
   * shows them, never re-queried while both are still, staleness scaled by distance while someone moves. One Matrix
   * call covers all due friends; between calls the shown number is dead-reckoned from P2P positions.
   */
  async refreshEtas(ctx: { view: EtaView; navEtaToMe?: ReadonlyMap<string, number> }): Promise<void> {
    const { fix, allFriends, friends: visibleFriends } = useApp.getState();
    if (!fix || ctx.view === 'off' || !hasMapboxToken() || this.etaInFlight) return;
    const now = Date.now();
    const inputs: EtaFriendInput[] = [];
    const byId = new Map<string, FriendPresence>();
    for (const f of Object.values(allFriends)) {
      const p = f.presence;
      if (!p || f.paused) continue;
      byId.set(p.deviceId, p);
      const nav = ctx.navEtaToMe?.get(p.deviceId);
      inputs.push({ id: p.deviceId, pos: p, spd: p.spd, shown: !!visibleFriends[p.deviceId], ...(nav !== undefined ? { navEtaToMe: nav } : {}) });
    }
    const due = planEtaRefresh({ now, view: ctx.view, me: fix, mySpd: fix.speed ?? null, friends: inputs, base: this.etaBase, lastCallAt: this.etaCallAt, focusId: this.etaFocus });
    if (due.length) {
      const targets = due.map((id) => byId.get(id)!);
      this.etaCallAt = now;
      this.etaInFlight = true;
      try {
        const m = await matrixFrom(fix, targets);
        targets.forEach((p, i) => {
          const me = { lat: fix.lat, lng: fix.lng };
          this.etaBase.set(p.deviceId, { at: now, etaS: m.durationS[i] ?? null, straightM: haversineM(me, p), me, friend: { lat: p.lat, lng: p.lng } });
          if (m.distanceM[i] != null) this.etaRouteM.set(p.deviceId, m.distanceM[i]!);
        });
      } catch {
        // Offline or quota: keep the last values.
      } finally {
        this.etaInFlight = false;
      }
    }
    const cur = useApp.getState().allFriends;
    let next: Record<string, FriendView> | null = null;
    for (const f of inputs) {
      const etaS = displayEtaS(this.etaBase.get(f.id), fix, f.pos, now, f.navEtaToMe);
      const routeM = this.etaRouteM.get(f.id) ?? null;
      const was = cur[f.id];
      if (was && (was.etaS !== etaS || was.routeM !== routeM)) {
        next ??= { ...cur };
        next[f.id] = { ...was, etaS, routeM };
      }
    }
    if (next) useApp.getState().set({ allFriends: next, friends: this.filtered(next) });
  }
}

type RouterStats = Router['stats'];

/** Incoming handler; `crewId` is the crew whose router (epoch key) opened the message. */
export type CrewHandler = (m: Incoming, crewId: string) => void;

export interface CrewRouter {
  on(kind: Kind, h: CrewHandler): () => void;
  /** `via`: only these crews may carry it. */
  sendTo(to: string, kind: Kind, payload: Uint8Array, via?: string[]): Promise<string>;
  broadcast(kind: Kind, payload: Uint8Array): Promise<string>;
  onDelivery(h: (r: DeliveryReport) => void): void;
  readonly stats: RouterStats;
}

export interface CrewDocView {
  sharedPlaces(): Place[];
  places: { get(id: string): Place | undefined };
  profile(id: string): Profile | null;
  putPlace(p: Place): void;
  removePlace(id: string): void;
  subscriptions: {
    values(): IterableIterator<ArrivalSubscription> | MapIterator<ArrivalSubscription>;
    set(id: string, s: ArrivalSubscription): void;
    delete(id: string): void;
  };
  reports: { get(id: string): FriendReport | undefined; set(id: string, r: FriendReport): void };
  allReports(): FriendReport[];
  pruneReports(alive: (r: FriendReport) => boolean): void;
  onChange(cb: () => void): () => void;
  config: { get(k: 'hazards'): SignedHazardConfig | undefined; set(k: 'hazards', v: SignedHazardConfig): void };
}
