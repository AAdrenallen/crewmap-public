import type { CircleState } from './crypto/circle';
import { open, sealWithId, type Opened } from './crypto/envelope';
import type { DeviceIdentity } from './crypto/identity';
import { fromUtf8, utf8 } from './crypto/sodium';
import { GroupHub, HUB, HUB_FRAME, type HubChange, type HubRole, type HubStatus } from './hub';
import { raceRelays } from './outbox';
import { CAPS } from './protocol';
import { NostrCarrier, type ReplayCursors, type SealedInfo } from './transport/nostr';
import {
  DEFAULT_PUBLIC_RELAYS,
  DEFAULT_TRANSPORT_CONFIG,
  systemClock,
  type Clock,
  type DirectLinks,
  type FunctionName,
  type RelayPool,
  type TransportConfig,
  type WakeService,
} from './transport/types';

/** Message kinds carried inside envelopes, and which switchable function each belongs to. */
export const KINDS = {
  presence: { fn: 'presence', durable: true, ttlS: 28_800, ack: false },
  'presence-precise': { fn: 'presence', durable: false, ttlS: 0, ack: false },
  'sender-key': { fn: 'presence', durable: true, ttlS: 86_400, ack: true },
  // Per-friend overrides (D52): a tier key box-sealed to each tier member, then one secretbox presence per tier.
  'tier-key': { fn: 'presence', durable: true, ttlS: 86_400, ack: true },
  'presence-tier': { fn: 'presence', durable: true, ttlS: 28_800, ack: false },
  signal: { fn: 'presence', durable: false, ttlS: 0, ack: false },
  // Kept 72 h (NIP-40) so a friend who is offline still gets the build-up when they open the app.
  emote: { fn: 'emotes', durable: true, ttlS: 72 * 3600, ack: true },
  // Custom quips (quips.ts): manifest (acked) plus content-addressed blob chunks, kept 72 h like emotes.
  quip: { fn: 'emotes', durable: true, ttlS: 72 * 3600, ack: true },
  'quip-blob': { fn: 'emotes', durable: true, ttlS: 72 * 3600, ack: false },
  // Text chat (see chat.ts): kept on relays for the router's 3-day catch-up window.
  chat: { fn: 'emotes', durable: true, ttlS: 3 * 86_400, ack: true },
  arrival: { fn: 'arrivals', durable: true, ttlS: 3600, ack: true },
  // Safety check-in (D66): "didn't answer after a long stop" / "all fine", sealed to each opted-in crewmate.
  'check-in': { fn: 'arrivals', durable: true, ttlS: 6 * 3600, ack: true },
  'sync-update': { fn: 'sync', durable: true, ttlS: 7 * 86_400, ack: false },
  'sync-sv': { fn: 'sync', durable: false, ttlS: 0, ack: false },
  'sync-diff': { fn: 'sync', durable: true, ttlS: 86_400, ack: false },
  membership: { fn: 'sync', durable: true, ttlS: 30 * 86_400, ack: false },
  config: { fn: 'sync', durable: true, ttlS: 30 * 86_400, ack: false },
  hazards: { fn: 'chores', durable: true, ttlS: 3600, ack: false },
  // Map points (D64): fuel prices, chargers, traffic cameras fetched by the chore peer. Older builds ignore the kind.
  pois: { fn: 'chores', durable: true, ttlS: 3600, ack: false },
  chore: { fn: 'chores', durable: false, ttlS: 0, ack: false },
  ack: { fn: 'presence', durable: false, ttlS: 0, ack: false },
  // Drive-along (D31). Session ops are acked; the live stream is never stored, acked or woken for; payloads are sealed
  // to the one recipient (companions.ts), so other crew members who see the event cannot read it.
  'drive-along': { fn: 'presence', durable: true, ttlS: 900, ack: true },
  'presence-live': { fn: 'presence', durable: false, ttlS: 0, ack: false },
  // Same-car co-pilot live ops (D107: copilot-sync / copilot-ping), sealed to the one peer via `sendLive`: never acked,
  // stored or outboxed. Builds without the kind ignore it.
  'copilot-sync': { fn: 'presence', durable: false, ttlS: 0, ack: false },
  // Walkie-horn clips (D110): sealed to one peer via `sendLive`, never acked, stored or outboxed; only to peers with `walkie`.
  walkie: { fn: 'presence', durable: false, ttlS: 0, ack: false },
  'route-share': { fn: 'presence', durable: true, ttlS: 3600, ack: false },
  'loc-request': { fn: 'presence', durable: true, ttlS: 300, ack: true },
  // Location asks (D47): ask / answer / one-time share / decline, sealed to one recipient. Kept while an ask can still be pending.
  'where-ask': { fn: 'presence', durable: true, ttlS: 1800, ack: true },
  'eta-share': { fn: 'presence', durable: true, ttlS: 3600, ack: false },
  // Viewer demand (demand.ts): "my app is open until t". Short-TTL durable (3 min) so a sleeping peer woken 1–3 s later via UnifiedPush/BGAppRefresh still receives it and publishes immediately.
  watch: { fn: 'presence', durable: true, ttlS: 180, ack: false },
  // Leaderboard aggregates (statsAgg.ts, D56): counts only; kept a week so an offline friend still gets the latest.
  'stats-agg': { fn: 'sync', durable: true, ttlS: 7 * 86_400, ack: false },
  // Trip memories (memories.ts, D68): sealed to each outing member; kept a week so an offline crewmate still gets them.
  memory: { fn: 'emotes', durable: true, ttlS: 7 * 86_400, ack: true },
  'memory-photo': { fn: 'emotes', durable: true, ttlS: 7 * 86_400, ack: true },
  'memory-blob': { fn: 'emotes', durable: true, ttlS: 7 * 86_400, ack: false },
  'memory-react': { fn: 'emotes', durable: true, ttlS: 7 * 86_400, ack: false },
  // SOS (sos.ts, D73): sealed to each crewmate, acked and retried; kept for the max SOS duration.
  sos: { fn: 'arrivals', durable: true, ttlS: 900, ack: true },
  // Dead-zone micro-beacon (outbox.ts, D106): SOS / check-in in 40 bytes sealed to one peer, only to peers advertising `beacon`.
  beacon: { fn: 'arrivals', durable: true, ttlS: 6 * 3600, ack: true },
  // Fair meeting point (meetup.ts, D86): sealed to one recipient, acked; kept 1 h so a joiner offline for a while still gets the pick (stale invites are dropped by the receiver).
  meetup: { fn: 'presence', durable: true, ttlS: 3600, ack: true },
  // Regroup gate (regroup.ts, D90): sealed to one recipient, acked; 2 h like the gate itself (stale starts are dropped by the receiver).
  regroup: { fn: 'presence', durable: true, ttlS: 7200, ack: true },
  // Crew music queue (music.ts, D92): sealed to one recipient, acked; 1 h so a guest back online still gets the latest snapshot (stale ones are dropped by seq).
  music: { fn: 'presence', durable: true, ttlS: 3600, ack: true },
  // Benchmark probe: acked, never shown to the recipient.
  bench: { fn: 'emotes', durable: true, ttlS: 600, ack: true },
} as const satisfies Record<string, { fn: FunctionName; durable: boolean; ttlS: number; ack: boolean }>;

export type Kind = keyof typeof KINDS;

/** Broadcast kinds that move to the presence topic once every member advertises `presenceTopic` (superseded by the next fix). */
export const PRESENCE_TOPIC_KINDS: ReadonlySet<Kind> = new Set<Kind>(['presence', 'presence-tier']);
/**
 * Relay copies of one presence-topic fix (null = every relay, as before). Each subscriber downloads one copy per relay
 * that holds the event, so this is the inbound multiplier for the dominant traffic class. A failed publish falls
 * through to the remaining relays. Only presence-topic events use it: inbox kinds keep every relay.
 */
export const PRESENCE_RELAY_COPIES: number | null = 2;

export interface Incoming extends Opened {
  via: 'direct' | 'nostr' | 'relay';
  receivedAt: number;
}

/** Quiet for this long with no direct link: treated as asleep and woken as soon as something acked is sent. */
export const ASLEEP_AFTER_MS = 45_000;
/** Wake pings to one peer are at least this far apart (early send and retry share it). */
export const EARLY_WAKE_GAP_MS = 15_000;

/**
 * Sentinel mode (backgrounded + still): the fewest relays that still receive every function's traffic. Senders write
 * `p2p` functions to all public relays (backup copies to relay[0] only) and `relay` functions to the PC relays, so one
 * public relay (index 0) is needed while any function is `p2p`, plus the first PC relay while any is `relay`.
 */
export function sentinelRelays(config: TransportConfig, publicRelays: string[], pcRelays: string[], failover = 0): string[] {
  const modes = new Set(Object.values(config));
  const out: string[] = [];
  // `failover` > 0: relay[0] died under the sentinel; move to the next public relay (senders write to all of them).
  const pub = publicRelays.length ? publicRelays[failover % publicRelays.length] : undefined;
  if (modes.has('p2p') && pub) out.push(pub);
  if (modes.has('relay') && pcRelays[0] && !out.includes(pcRelays[0])) out.push(pcRelays[0]);
  return out;
}

/** Kinds that, arriving on the sentinel, should widen the radio (someone expects an answer or a live fix). */
export function wakesFromSentinel(kind: string): boolean {
  if (kind === 'ack') return false;
  return Boolean((KINDS as Record<string, { ack: boolean } | undefined>)[kind]?.ack);
}

export interface RouterOptions {
  self: DeviceIdentity;
  circle: () => CircleState;
  pool: RelayPool;
  publicRelays?: string[];
  /** Central-PC relay URLs (empty unless the optional relay is set up). */
  pcRelays?: string[];
  config?: TransportConfig;
  direct?: DirectLinks;
  wake?: WakeService;
  /** Wake endpoint of a peer (from the circle doc). */
  wakeEndpointOf?: (deviceId: string) => string | null;
  clock?: Clock;
  /** Retry delays for acked messages (ms). */
  retryMs?: number[];
  /** Optional persistent deduplication sets preserved across radio stop/start sleep cycles. */
  seenNostrIds?: Set<string>;
  seenEnvelopeIds?: Set<string>;
  /** D136 replay cursors + learned sender clock lag, kept across router restarts (one per crew). */
  replayCursors?: ReplayCursors;
  /** A member's advertised capability mask (from its last presence), undefined when unknown. Enables the presence topic. */
  peerCaps?: (deviceId: string) => number | null | undefined;
  /** Sender time (ms) of the newest fix already held from a member (persisted presence cache): the catch-up fetch starts there. */
  presenceHeldAt?: (deviceId: string) => number | null | undefined;
  /** D135 group relay hub: take part in hub election over direct links (off unless set; see `setGroupHub`). */
  groupHub?: boolean;
}

export interface DeliveryReport {
  id: string;
  kind: Kind;
  to: string;
  ok: boolean;
  latencyMs: number;
  attempts: number;
}

/** An acked unicast left the phone (`reached`: a direct link or a relay took it) or reached nobody (D106 outbox). */
export interface Outgoing {
  id: string;
  kind: Kind;
  to: string;
  env: Uint8Array;
  reached: boolean;
}

interface Pending {
  id: string;
  kind: Kind;
  to: string;
  env: Uint8Array;
  sentAt: number;
  attempts: number;
  timer: unknown;
}

/**
 * Routes encrypted messages per function: direct links first, Nostr (public relays, or the PC relay when that
 * function is switched to 'relay') for everything else and for durability. Handles acks, retries, wake-ups and
 * de-duplication. One instance per circle.
 */
export class Router {
  private readonly carrier: NostrCarrier;
  private readonly handlers = new Map<string, ((m: Incoming) => void)[]>();
  private readonly seenIds = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  private readonly lastSeen = new Map<string, number>();
  private readonly directRetry = new Map<string, { nextAt: number; step: number }>();
  private readonly wakeSentAt = new Map<string, number>();
  private readonly deliveryListeners = new Set<(r: DeliveryReport) => void>();
  private readonly outgoingListeners = new Set<(o: Outgoing) => void>();
  private config: TransportConfig;
  private pcRelays: string[];
  private readonly clock: Clock;
  private readonly retryMs: number[];
  private running = false;
  /** Sentinel mode: subscribe and publish on `sentinelRelays()` only, no direct links. */
  private sentinel = false;
  private readonly sentinelWakeListeners = new Set<(kind: Kind) => void>();
  get inSentinel(): boolean {
    return this.sentinel;
  }
  /** Messages sent and not yet acknowledged (retry queue). */
  get queued(): number {
    return this.pending.size;
  }
  readonly stats = { sentDirect: 0, sentNostr: 0, sentRelay: 0, received: 0, rejected: 0, wakes: 0, bytesOut: 0, sentHub: 0 };
  /** D135 group hub (null until enabled). */
  private hub: GroupHub | null = null;
  /** D135 home Wi-Fi: housemates whose direct links are kept warm (empty = old behaviour). */
  private warm = new Set<string>();
  /** `o.direct` with sends noted for the hub's liveness. */
  private readonly direct: DirectLinks | undefined;

  constructor(private readonly o: RouterOptions) {
    const clockOf = o.clock ?? systemClock;
    this.carrier = new NostrCarrier(o.pool, o.self.deviceId, o.seenNostrIds, o.replayCursors, () => clockOf.now(), clockOf);
    this.seenIds = o.seenEnvelopeIds ?? new Set<string>();
    this.config = o.config ?? { ...DEFAULT_TRANSPORT_CONFIG };
    this.pcRelays = [...(o.pcRelays ?? [])];
    this.clock = o.clock ?? systemClock;
    this.retryMs = o.retryMs ?? [4000, 10_000, 20_000];
    this.direct = o.direct ? this.watchDirect(o.direct) : undefined;
    o.direct?.onMessage((peer, bytes) => {
      // D135: a raw hub frame (uplink / downlink) rather than a sealed envelope.
      if (bytes[0] === HUB_FRAME) {
        if (this.hub) this.hub.onFrame(peer, bytes);
        else this.stats.rejected++;
        return;
      }
      this.receive(bytes, 'direct', peer);
    });
    o.direct?.onSignal((peer, signal) => {
      void this.sendTo(peer, 'signal', utf8(JSON.stringify(signal)));
    });
    this.on('signal', (m) => o.direct?.handleSignal(m.sender, JSON.parse(fromUtf8(m.payload))));
    this.on('ack', (m) => this.handleAck(m));
    if (o.groupHub) this.setGroupHub(true);
  }

  /** D135: take part in group relay hub election (direct links only). Off = old behaviour, own relays always. */
  setGroupHub(on: boolean): void {
    if (!on) {
      this.near.clear();
      this.hub?.setEnabled(false);
      return;
    }
    if (!this.hub) {
      this.hub = new GroupHub(this.hubHost());
    }
    this.hub.setEnabled(true);
    this.hub.setActive(this.running && !this.sentinel);
  }

  /** D135: battery, charger and Wi-Fi for hub election. */
  setHubStatus(s: HubStatus): void {
    this.hub?.setStatus(s);
  }

  /** D135 group hub role of this phone in this circle. */
  get hubRole(): HubRole {
    return this.hub?.role ?? 'off';
  }

  /** D135: the hub this phone follows in this circle (null = own relays, or it is the hub). */
  get hubOf(): string | null {
    return this.hub?.following ?? null;
  }

  /** D135: this phone's inbox is carried by its hub (its own relay subscription is closed). */
  get hubCovered(): boolean {
    return this.hub?.covered ?? false;
  }

  get hubStats(): GroupHub['stats'] | null {
    return this.hub?.stats ?? null;
  }

  /**
   * D135 home Wi-Fi: keep direct links to these housemates warm (dialled now and re-dialled with back-off; kept through
   * sentinel). Empty = old behaviour.
   */
  setWarmPeers(ids: string[]): void {
    const st = this.o.circle();
    const next = ids.filter((id) => id !== this.o.self.deviceId && st.members.has(id) && !st.removed.has(id)).slice(0, HUB.maxWarm);
    this.warm = new Set(next);
    if (!this.running || !this.direct || this.warm.size === 0) return;
    const conn = new Set(this.direct.connected());
    const now = this.clock.now();
    for (const p of this.warm) if (!conn.has(p)) this.dial(p, now);
    this.hub?.poke();
  }

  /** Housemates currently kept warm. */
  get warmPeers(): string[] {
    return [...this.warm];
  }

  /** D135 group hub: crewmates beside me (same place or car) that advertise `groupHub`; dialled so a group can form. */
  private near = new Set<string>();

  /**
   * D135: crewmates right beside me. Only with the group hub on and the radio fully up: their direct links are dialled
   * (back-off as for live traffic) so hub election can run; not kept through sentinel. Empty = old behaviour.
   */
  setNearPeers(ids: string[]): void {
    const st = this.o.circle();
    const caps = this.o.peerCaps;
    const capable = (id: string) => {
      const cp = caps?.(id);
      return typeof cp === 'number' && (cp & CAPS.groupHub) !== 0;
    };
    const next = ids.filter((id) => id !== this.o.self.deviceId && st.members.has(id) && !st.removed.has(id) && capable(id)).slice(0, HUB.maxGroup);
    this.near = new Set(next);
    if (!this.running || this.sentinel || !this.direct || !this.hub || this.near.size === 0) return;
    const conn = new Set(this.direct.connected());
    const now = this.clock.now();
    for (const p of this.near) if (!conn.has(p)) this.dial(p, now);
    this.hub.poke();
  }

  /** The links layer, with every successful send noted for the hub (no beat needed while traffic flows). */
  private watchDirect(d: DirectLinks): DirectLinks {
    return {
      connected: () => d.connected(),
      send: (peer, bytes) => {
        const ok = d.send(peer, bytes);
        if (ok) this.hub?.sent(peer);
        return ok;
      },
      onMessage: (h) => d.onMessage(h),
      handleSignal: (peer, sig) => d.handleSignal(peer, sig),
      onSignal: (h) => d.onSignal(h),
      connect: (peer) => d.connect(peer),
      disconnect: (peer) => d.disconnect(peer),
      close: () => d.close(),
    };
  }

  private hubHost(): ConstructorParameters<typeof GroupHub>[0] {
    const count = (ok: boolean, n: number) => {
      if (ok) {
        this.stats.sentDirect++;
        this.stats.bytesOut += n;
      }
      return ok;
    };
    return {
      self: this.o.self.deviceId,
      clock: this.clock,
      isMember: (id) => {
        const st = this.o.circle();
        return id !== this.o.self.deviceId && st.members.has(id) && !st.removed.has(id);
      },
      connected: () => this.direct?.connected() ?? [],
      capable: (id) => {
        const cp = this.o.peerCaps?.(id);
        return typeof cp === 'number' && (cp & CAPS.groupHub) !== 0;
      },
      sendFrame: (peer, frame) => !!this.direct && count(this.direct.send(peer, frame), frame.length),
      publish: async (relays, ev) => {
        const ok = await this.carrier.publish(relays, ev);
        if (ok) this.stats.bytesOut += ev.content.length;
        return ok;
      },
      opened: (env) => {
        try {
          const m = open(this.o.circle(), env);
          return { sender: m.sender, kind: m.kind };
        } catch {
          return null;
        }
      },
      rebuild: (sender, t, env) => this.carrier.rebuildEvent(this.o.circle(), sender, env, t),
      relaysFor: (kind, copies, presenceTopic) => {
        const spec = (KINDS as Record<string, { fn: FunctionName } | undefined>)[kind];
        const all = spec && this.config[spec.fn] === 'relay' ? this.pcRelays : (this.o.publicRelays ?? DEFAULT_PUBLIC_RELAYS);
        return { first: copies ? all.slice(0, copies) : all, rest: copies && presenceTopic ? all.slice(copies) : [] };
      },
      topicOf: (ev, followers) => this.carrier.classify(this.o.circle(), ev, this.clock.now(), followers),
      deliverUp: (ev, env, from) => {
        // The hub's own copy of a member's uplink: only if addressed to the circle or to me, never another's inbox.
        // Same peer list as the relay path (one classify cache entry); a follower's inbox classifies as that follower.
        const t = this.carrier.classify(this.o.circle(), ev, this.clock.now(), this.hub?.followers() ?? []);
        if (t === 'circle' || t === 'presence' || t === this.o.self.deviceId) this.receive(env, 'direct', from);
      },
      deliverDown: (evId, env, historic) => {
        // Down from my hub: open() checks the original sender's signature; held ids skip a later own replay.
        const r = this.accept(env, 'nostr', undefined, historic);
        if (r !== 'bad') this.carrier.noteSeen(evId);
      },
      presenceInterest: () => this.presenceInterest,
      interestChanged: () => {
        if (this.running) this.refreshPresence();
      },
      changed: (c) => this.onHubChange(c),
    };
  }

  private onHubChange(c: HubChange): void {
    if (!this.running) return;
    const nowS = Math.floor(this.clock.now() / 1000);
    // Fell back (or swapped hubs): replay my own relays from the last moment the hub was known good.
    if (c.wasCovered) this.resubscribe(Math.min(nowS - HUB.replayMarginS, c.okAtS - HUB.replayMarginS));
    else if (c.covered || c.followersChanged) this.resubscribe(nowS - HUB.joinReplayS);
  }

  /** Switch functions between P2P and the PC relay at runtime (no app changes). */
  setConfig(cfg: TransportConfig): void {
    this.config = { ...cfg };
    if (this.running) this.resubscribe(Math.floor(this.clock.now() / 1000) - 600);
  }

  /** Update PC relay URLs at runtime without restarting the app. */
  setPcRelays(relays: string[]): void {
    const next = relays.filter(Boolean);
    if (next.length === this.pcRelays.length && next.every((r, i) => r === this.pcRelays[i])) return;
    this.pcRelays = next;
    if (this.running) this.resubscribe(Math.floor(this.clock.now() / 1000) - 600);
  }

  start(sinceS: number): void {
    this.running = true;
    this.fetchedSinceStart = false;
    this.presenceGap = true;
    this.resubscribe(sinceS);
    this.scheduleDayRollover();
    this.hub?.setActive(true);
  }

  private rolloverTimer: unknown = null;

  /** Topics are per UTC day: re-subscribe shortly after each midnight. */
  private scheduleDayRollover(): void {
    if (this.rolloverTimer !== null) this.clock.clearTimeout(this.rolloverTimer);
    const now = this.clock.now();
    const next = (Math.floor(now / 86_400_000) + 1) * 86_400_000 + 5_000;
    this.rolloverTimer = this.clock.setTimeout(() => {
      if (!this.running) return;
      this.resubscribe(Math.floor(this.clock.now() / 1000) - 600);
      this.scheduleDayRollover();
    }, next - now);
  }

  /** Re-subscribe after an epoch rotation or day change. */
  resubscribe(sinceS: number): void {
    if (!this.running) return;
    // Alone in the crew: nobody can address us on these topics (joins and removals travel through the invite
    // topics and the mailbox), so no relay subscription is held until a member appears (the caller resubscribes then).
    // D135: a member of a group hub holds none either (the hub's subscription carries its inbox).
    const relays = this.hasPeers() && !this.hub?.covered ? this.subscribedRelays() : [];
    const followers = this.hub?.followers() ?? [];
    if (followers.length === 0) {
      this.carrier.subscribe(relays, this.o.circle(), this.clock.now(), sinceS, (env) => this.receive(env, 'nostr'));
    } else {
      this.carrier.subscribe(relays, this.o.circle(), this.clock.now(), sinceS, (env, ev) => this.fromRelay(env, ev, false), followers);
    }
    this.refreshPresence();
  }

  /** D135 hub: an event from my relays. A follower's inbox goes down only; the rest is mine and goes down too. */
  private fromRelay(env: Uint8Array, ev: Parameters<GroupHub['forward']>[0], historic: boolean): SealedInfo | void {
    const hub = this.hub;
    const fs = hub?.followers() ?? [];
    if (!hub || fs.length === 0) {
      return this.receive(env, 'nostr', undefined, historic);
    }
    const t = this.carrier.classify(this.o.circle(), ev, this.clock.now(), fs);
    if (t !== null && t !== 'circle' && t !== 'presence' && t !== this.o.self.deviceId) {
      hub.forward(ev, env, null, historic);
      return;
    }
    let info = undefined as SealedInfo | undefined;
    const r = this.accept(env, 'nostr', undefined, historic, (m) => (info = m));
    // 'dup' too: I may have had it directly from a peer my followers are not linked to (links decide in forward).
    if (r !== 'bad') hub.forward(ev, env, info?.sender ?? null, historic, r === 'dup');
    return info;
  }

  private foreground = true;
  /**
   * The presence-topic stream was off (start, sentinel, interest off) since the last newest-fix fetch, so fixes may be
   * missing. Cleared by a fetch, which runs only when someone may look at the map: the app is in the foreground, or the
   * first refresh after a start (cold start / closed-radio wake). A background widen only reopens the live stream.
   */
  private presenceGap = true;
  /** App in the foreground (default true: callers that never say keep the always-fresh behaviour). Opening fetches if there is a gap. */
  setForeground(open: boolean): void {
    const was = this.foreground;
    this.foreground = open;
    if (open && !was && this.running && this.presenceGap) this.refreshPresence();
  }

  private presenceInterest = true;
  private fetchedSinceStart = false;
  /**
   * Whether this phone wants friends' presence-topic fixes. Off (and always off in sentinel mode) = inbox only: acked,
   * unicast and circle-topic traffic (SOS, check-in, emotes, chat, asks, ETA, sync, membership, watch, and presence from
   * members still on the circle topic) is untouched.
   */
  setPresenceInterest(on: boolean): void {
    if (this.presenceInterest === on) return;
    this.presenceInterest = on;
    if (this.running) this.refreshPresence();
    this.hub?.interestChanged();
  }

  /** Re-issue the presence-topic live subscription, plus the newest-fix fetch when there is a gap someone may look at. */
  refreshPresence(): void {
    if (!this.running) return;
    const hubWants = this.hub?.followersWantPresence() ?? false;
    const on = this.running && (this.presenceInterest || hubWants) && !this.sentinel && this.hasPeers();
    if (!on) this.presenceGap = true;
    // Mixed crew (someone without the cap, as we see it): presence stays on the circle topic, which the main
    // subscription already replays, so no fetch. The live stream stays open either way (caps can disagree for a moment).
    const fetch = on && this.presenceGap && (this.foreground || !this.fetchedSinceStart) && this.presenceTopicReady();
    if (fetch) {
      this.presenceGap = false;
      this.fetchedSinceStart = true;
    }
    const st = this.o.circle();
    const relays = this.config.presence === 'relay' ? this.pcRelays : (this.o.publicRelays ?? DEFAULT_PUBLIC_RELAYS);
    // Fixes are written to the first PRESENCE_RELAY_COPIES relays (the rest only when those fail): fetch from those.
    const fetchRelays = fetch ? (PRESENCE_RELAY_COPIES ? relays.slice(0, PRESENCE_RELAY_COPIES) : relays) : [];
    // D135 hub: my followers' fixes reach me directly (I publish them), so their relay echoes are not fetched.
    const mine = new Set(this.hub?.followers() ?? []);
    const friends = [...st.members.keys()]
      .filter((m) => m !== this.o.self.deviceId && !mine.has(m))
      .map((id) => {
        const t = this.o.presenceHeldAt?.(id);
        return typeof t === 'number' && Number.isFinite(t) ? { id, heldS: Math.floor(t / 1000) } : { id };
      });
    // A fetched (historic) fix says nothing about whether its sender is awake now: it must not suppress the early wake.
    const following = !!this.hub?.covered;
    if (!hubWants) {
      this.carrier.subscribePresence(relays, st, this.clock.now(), friends, on, fetchRelays, (env, _ev, historic) => this.receive(env, 'nostr', undefined, historic), !following);
    } else {
      this.carrier.subscribePresence(relays, st, this.clock.now(), friends, on, fetchRelays, (env, ev, historic) => this.fromRelay(env, ev, historic));
    }
  }

  /** Every other member advertises `presenceTopic` (unknown = no): only then may presence leave the circle topic. */
  presenceTopicReady(): boolean {
    const caps = this.o.peerCaps;
    if (!caps) return false;
    const st = this.o.circle();
    let any = false;
    for (const id of st.members.keys()) {
      if (id === this.o.self.deviceId) continue;
      any = true;
      const cp = caps(id);
      if (typeof cp !== 'number' || (cp & CAPS.presenceTopic) === 0) return false;
    }
    return any;
  }

  stop(): void {
    this.running = false;
    if (this.rolloverTimer !== null) {
      this.clock.clearTimeout(this.rolloverTimer);
      this.rolloverTimer = null;
    }
    this.hub?.setActive(false);
    this.carrier.close();
    // Idle peer connections still send ICE consent checks every few seconds: a stopped router drops them.
    this.direct?.close();
    this.directRetry.clear();
    for (const p of this.pending.values()) if (p.timer) this.clock.clearTimeout(p.timer);
    this.pending.clear();
    this.sentinel = false;
  }

  /** Relays the sentinel keeps (empty when alone in the crew). */
  sentinelRelays(): string[] {
    return this.hasPeers() ? sentinelRelays(this.config, this.o.publicRelays ?? DEFAULT_PUBLIC_RELAYS, this.pcRelays, this.failover) : [];
  }

  private failover = 0;
  /**
   * The sentinel relay stopped answering (keep-alive failed / half-open socket): move to the next public relay and
   * replay from `sinceS` so nothing published during the gap is lost. Back to relay[0] on the next widen.
   */
  failoverSentinel(sinceS: number): void {
    if (!this.sentinel) return;
    const prev = this.sentinelRelays();
    this.failover++;
    const next = this.sentinelRelays();
    const stale = prev.filter((u) => !next.includes(u));
    if (stale.length) this.o.pool.close?.(stale);
    this.resubscribe(sinceS);
  }

  /**
   * Narrow to the sentinel relays: handlers, acks and retries keep running, direct links close, and every publish
   * goes to the sentinel set only (so the pool never reopens the other sockets behind the governor's back).
   */
  enterSentinel(sinceS: number): void {
    if (!this.running || this.sentinel) return;
    this.sentinel = true;
    // D135: no group hub while narrowed; home Wi-Fi keeps its housemates' links (a little battery, instant delivery).
    this.hub?.setActive(false);
    if (this.warm.size === 0) {
      this.direct?.close();
      this.directRetry.clear();
    } else if (this.direct) {
      for (const p of this.direct.connected()) if (!this.warm.has(p)) this.direct.disconnect(p);
      for (const p of [...this.directRetry.keys()]) if (!this.warm.has(p)) this.directRetry.delete(p);
    }
    this.resubscribe(sinceS);
  }

  /** Back to every relay, replaying from `sinceS` (the last stamp taken while fully online). */
  exitSentinel(sinceS: number): void {
    if (!this.sentinel) return;
    this.sentinel = false;
    this.failover = 0;
    if (this.running) this.resubscribe(sinceS);
    if (this.running) this.hub?.setActive(true);
  }

  /** A wake-worthy kind (see `wakesFromSentinel`) arrived while in sentinel mode. */
  onSentinelWake(h: (kind: Kind) => void): () => void {
    this.sentinelWakeListeners.add(h);
    return () => this.sentinelWakeListeners.delete(h);
  }

  /**
   * Publish targets in sentinel mode. Unacked kinds (acks, presence, sync) go to the sentinel set only, so replies
   * never reopen the other sockets. An acked kind is something the user sent and expects delivered: it goes to every
   * relay (a sentinel recipient may sit on a different relay after failover) and widens the radio for its retries.
   */
  private targets(all: string[], kind: Kind): string[] {
    if (!this.sentinel) return all;
    if (KINDS[kind].ack) {
      for (const l of this.sentinelWakeListeners) l(kind);
      return all;
    }
    const keep = new Set(this.sentinelRelays());
    return all.filter((r) => keep.has(r));
  }

  on(kind: Kind, h: (m: Incoming) => void): () => void {
    const list = this.handlers.get(kind) ?? [];
    list.push(h);
    this.handlers.set(kind, list);
    return () => {
      const l = this.handlers.get(kind);
      if (l) this.handlers.set(kind, l.filter((x) => x !== h));
    };
  }

  onDelivery(h: (r: DeliveryReport) => void): () => void {
    this.deliveryListeners.add(h);
    return () => this.deliveryListeners.delete(h);
  }

  /** Every acked unicast send and retry, with whether anything took it (D106 dead-zone outbox). */
  onOutgoing(h: (o: Outgoing) => void): () => void {
    this.outgoingListeners.add(h);
    return () => this.outgoingListeners.delete(h);
  }

  private emitOutgoing(p: Pending, reached: boolean): void {
    for (const l of this.outgoingListeners) l({ id: p.id, kind: p.kind, to: p.to, env: p.env, reached });
  }

  /**
   * Re-sends an envelope that reached nobody (D106), unchanged (same id: receivers dedupe and ack it once): direct
   * link if open, and the relays raced with a short per-socket timeout. True when something took it.
   */
  async resend(peer: string, kind: Kind, env: Uint8Array): Promise<boolean> {
    if (!this.running) return false;
    let direct = false;
    if (this.direct?.connected().includes(peer) && this.direct.send(peer, env)) {
      direct = true;
      this.stats.sentDirect++;
      this.stats.bytesOut += env.length;
    }
    const spec = KINDS[kind];
    const mode = this.config[spec.fn];
    const all = mode === 'relay' ? this.pcRelays : (this.o.publicRelays ?? DEFAULT_PUBLIC_RELAYS);
    const ev = this.carrier.buildEvent(this.o.circle(), env, this.clock.now(), { durable: spec.durable, ttlS: spec.ttlS, to: peer });
    const ok = await raceRelays(this.o.pool, this.targets(direct ? all.slice(0, 1) : all, kind), ev);
    if (ok) this.stats.bytesOut += ev.content.length;
    return ok || direct;
  }

  /** Send a content-free wake ping (UnifiedPush / ntfy) to peers so sleeping phones publish a fresh fix (rate-limited). */
  wakePeers(peers: string[], minGapMs = 60_000, urgent = false): void {
    if (!this.running || !this.o.wake || !this.o.wakeEndpointOf) return;
    const now = this.clock.now();
    for (const peer of peers) {
      if (now - (this.wakeSentAt.get(peer) ?? -Infinity) < minGapMs) continue;
      const ep = this.o.wakeEndpointOf(peer);
      if (!ep) continue;
      this.wakeSentAt.set(peer, now);
      this.stats.wakes++;
      void this.o.wake.ping(ep, urgent).catch(() => false);
    }
  }

  async broadcast(kind: Kind, payload: Uint8Array): Promise<string> {
    return (await this.broadcastReach(kind, payload)).id;
  }

  /** `broadcast`, also telling whether anything took it (a relay, a hub or every direct link). */
  async broadcastReach(kind: Kind, payload: Uint8Array): Promise<{ id: string; reached: boolean }> {
    if (!this.running) return { id: '', reached: false };
    const st = this.o.circle();
    const now = this.clock.now();
    const { id, wire: env } = sealWithId(st, this.o.self, kind, payload, now);
    this.markSeen(id);
    const spec = KINDS[kind];
    const members = [...st.members.keys()].filter((m) => m !== this.o.self.deviceId);
    if (members.length === 0) return { id, reached: false };
    const direct = new Set(this.direct?.connected() ?? []);
    let sentDirectCount = 0;
    // D135: the followed hub gets this broadcast inside the uplink below, not a second time directly.
    const viaHub = this.hub?.following ?? null;
    this.hub?.poke();
    for (const m of members) {
      if (m === viaHub && direct.has(m)) continue;
      if (direct.has(m) && this.direct!.send(m, env)) {
        sentDirectCount++;
        this.stats.sentDirect++;
        this.stats.bytesOut += env.length;
      }
    }
    const skippedHub = viaHub !== null && direct.has(viaHub);
    const allDirect = sentDirectCount === members.length - (skippedHub ? 1 : 0);
    // Everyone else got it directly and it is ephemeral: the hub just gets its direct copy (no relay, as without a hub).
    const hubDirect = skippedHub && allDirect && !spec.durable;
    // Everyone got it directly: a durable kind keeps one relay copy for catch-up instead of one per relay.
    const ok = hubDirect ? false : spec.durable || !allDirect ? await this.viaNostr(kind, env, now, undefined, allDirect ? 1 : undefined) : true;
    // The hub copy did not go (direct-only, or the link dropped mid-send): the hub still gets it directly when it can.
    let hubGot = !skippedHub;
    if (!ok && viaHub && direct.has(viaHub) && this.direct!.send(viaHub, env)) {
      hubGot = true;
      this.stats.sentDirect++;
      this.stats.bytesOut += env.length;
    }
    return { id, reached: ok || (allDirect && hubGot) };
  }

  async sendTo(peer: string, kind: Kind, payload: Uint8Array): Promise<string> {
    return (await this.sendToReach(peer, kind, payload)).id;
  }

  /** `sendTo`, also telling whether anything took it (a direct link or a relay). */
  async sendToReach(peer: string, kind: Kind, payload: Uint8Array): Promise<{ id: string; reached: boolean }> {
    if (!this.running) return { id: '', reached: false };
    const st = this.o.circle();
    const now = this.clock.now();
    const { id, wire: env } = sealWithId(st, this.o.self, kind, payload, now);
    this.markSeen(id);
    // Register before transmitting: on a fast link the ack can arrive before transmit() resolves.
    const p: Pending | null = KINDS[kind].ack ? { id, kind, to: peer, env, sentAt: now, attempts: 1, timer: null } : null;
    if (p) this.pending.set(id, p);
    // A peer that has gone quiet is probably dozing: start its wake-up now, in parallel with the send, instead of after
    // the first ack timeout. The message waits on the relay, so it is there the moment the phone connects.
    if (p && this.peerLooksAsleep(peer, now)) this.wakeEarly(peer, now);
    const reached = await this.transmit(peer, kind, env, now);
    if (p && (reached || this.pending.has(id))) this.emitOutgoing(p, reached); // an ack may have beaten transmit()
    if (p && this.pending.has(id)) this.scheduleRetry(p);
    return { id, reached };
  }

  /** No direct link and not heard from for `ASLEEP_AFTER_MS` (or never): likely backgrounded. */
  private peerLooksAsleep(peer: string, now: number): boolean {
    if (this.direct?.connected().includes(peer)) return false;
    const seen = this.lastSeen.get(peer);
    return seen === undefined || now - seen > ASLEEP_AFTER_MS;
  }

  /** One urgent wake ping per peer per `EARLY_WAKE_GAP_MS`; the retry's later ping skips if this one just went out. */
  private wakeEarly(peer: string, now: number): void {
    if (now - (this.wakeSentAt.get(peer) ?? -Infinity) < EARLY_WAKE_GAP_MS) return;
    this.wakePeers([peer], EARLY_WAKE_GAP_MS, true);
  }

  private readonly liveRelayAt = new Map<string, number>();

  /**
   * Live stream to one peer (co-pilot sync, D107): only for ephemeral kinds (never acked, retried, relay-stored or
   * outboxed). Direct link when open; otherwise at most one ephemeral relay event per `relayGapMs` per peer, the rest dropped.
   */
  async sendLive(peer: string, kind: Kind, payload: Uint8Array, relayGapMs = 10_000): Promise<'direct' | 'relay' | 'dropped'> {
    const spec = KINDS[kind];
    if (!this.running || spec.durable || spec.ack) return 'dropped';
    const now = this.clock.now();
    const direct = this.direct?.connected().includes(peer) ?? false;
    const key = `${kind} ${peer}`;
    if (!direct && now - (this.liveRelayAt.get(key) ?? -Infinity) < relayGapMs) return 'dropped';
    const env = sealWithId(this.o.circle(), this.o.self, kind, payload, now).wire;
    if (direct && this.direct!.send(peer, env)) {
      this.stats.sentDirect++;
      this.stats.bytesOut += env.length;
      return 'direct';
    }
    if (now - (this.liveRelayAt.get(key) ?? -Infinity) < relayGapMs) return 'dropped';
    this.liveRelayAt.set(key, now);
    return (await this.viaNostr(kind, env, now, peer)) ? 'relay' : 'dropped';
  }

  private async transmit(peer: string, kind: Kind, env: Uint8Array, now: number, attempt = 1): Promise<boolean> {
    const spec = KINDS[kind];
    let sentDirect = false;
    // Signalling must always travel over Nostr so half-open direct channels never deadlock.
    if (kind !== 'signal' && this.direct?.connected().includes(peer)) {
      sentDirect = this.direct.send(peer, env);
      if (sentDirect) {
        this.stats.sentDirect++;
        this.stats.bytesOut += env.length;
      }
    }
    // D135: a retry (attempt 2+) skips the hub and publishes itself, so a hub that drops traffic cannot black-hole it.
    if (!sentDirect || spec.durable) return (await this.viaNostr(kind, env, now, peer, sentDirect ? 1 : undefined, attempt >= 2)) || sentDirect;
    return sentDirect;
  }

  /** `maxRelays`: already delivered directly, so the relay copy is only a backup (fewer sockets and radio bursts). */
  private async viaNostr(kind: Kind, env: Uint8Array, now: number, to?: string, maxRelays?: number, skipHub = false): Promise<boolean> {
    const spec = KINDS[kind];
    const mode = this.config[spec.fn];
    const all = mode === 'relay' ? this.pcRelays : (this.o.publicRelays ?? DEFAULT_PUBLIC_RELAYS);
    const presenceTopic = !to && PRESENCE_TOPIC_KINDS.has(kind) && this.presenceTopicReady();
    const copies = maxRelays ?? (presenceTopic ? (PRESENCE_RELAY_COPIES ?? undefined) : undefined);
    const relays = this.targets(copies ? all.slice(0, copies) : all, kind);
    const opts = to ? { durable: spec.durable, ttlS: spec.ttlS, to } : { durable: spec.durable, ttlS: spec.ttlS, presenceTopic };
    const ev = this.carrier.buildEvent(this.o.circle(), env, now, opts);
    // D135: following a group hub: it publishes this exact event (my author key, my sealed and signed envelope).
    // For safety kinds, race BOTH the hub uplink AND our own relays (two carriers beat one); never skip own relays.
    const safetyKind = kind === 'sos' || kind === 'check-in' || kind === 'beacon';
    let hubOk = false;
    if (!skipHub && this.hub?.following) {
      hubOk = this.hub.uplink(ev, env, { presenceTopic: !!presenceTopic, copies: copies ?? 0, to: to ?? null });
      if (hubOk) {
        this.stats.sentHub++;
        if (!safetyKind) return true;
      }
    }
    let ok = await this.carrier.publish(relays, ev);
    // Presence-topic copies all failed: fall through to the remaining relays (subscribers listen on every relay).
    if (!ok && presenceTopic && copies && !maxRelays) {
      const rest = this.targets(all.slice(copies), kind);
      if (rest.length) ok = await this.carrier.publish(rest, ev);
    }
    if (ok) {
      if (mode === 'relay') this.stats.sentRelay++;
      else this.stats.sentNostr++;
      this.stats.bytesOut += ev.content.length;
    }
    // A hub uplink is only a write to a channel: a safety message counts as sent when a relay took it (SMS fallback).
    return safetyKind ? ok : ok || hubOk;
  }

  private scheduleRetry(p: Pending): void {
    const delay = this.retryMs[p.attempts - 1];
    if (delay === undefined) {
      p.timer = this.clock.setTimeout(() => this.fail(p), 10_000);
      return;
    }
    p.timer = this.clock.setTimeout(() => {
      if (!this.pending.has(p.id)) return;
      p.attempts++;
      void this.transmit(p.to, p.kind, p.env, this.clock.now(), p.attempts).then((reached) => {
        // Acked meanwhile: nothing to keep.
        if (reached || this.pending.has(p.id)) this.emitOutgoing(p, reached);
      });
      if (p.attempts >= 2) this.wakeEarly(p.to, this.clock.now());
      this.scheduleRetry(p);
    }, delay);
  }

  private fail(p: Pending): void {
    if (!this.pending.delete(p.id)) return;
    const r: DeliveryReport = { id: p.id, kind: p.kind, to: p.to, ok: false, latencyMs: this.clock.now() - p.sentAt, attempts: p.attempts };
    for (const l of this.deliveryListeners) l(r);
  }

  private handleAck(m: Incoming): void {
    const id = fromUtf8(m.payload);
    const p = this.pending.get(id);
    if (!p || p.to !== m.sender) return;
    this.pending.delete(id);
    if (p.timer) this.clock.clearTimeout(p.timer);
    this.emitOutgoing(p, true); // acknowledged, maybe by way of a hub: drop any queued copy and the SMS fallback
    const r: DeliveryReport = { id, kind: p.kind, to: p.to, ok: true, latencyMs: m.receivedAt - p.sentAt, attempts: p.attempts };
    for (const l of this.deliveryListeners) l(r);
  }

  /** Entry point for envelopes from any carrier. Returns what was inside (nothing = rejected). */
  receive(env: Uint8Array, via: Incoming['via'], directPeer?: string, historic = false): SealedInfo | void {
    let info: SealedInfo | undefined;
    this.accept(env, via, directPeer, historic, (m) => (info = m));
    return info;
  }

  /** `receive`, telling whether the envelope was new, a duplicate, or rejected (bad / not a member / wrong peer). */
  private accept(env: Uint8Array, via: Incoming['via'], directPeer?: string, historic = false, opened?: (m: SealedInfo) => void): 'new' | 'dup' | 'bad' {
    let m: Opened;
    try {
      m = open(this.o.circle(), env);
    } catch {
      this.stats.rejected++;
      return 'bad';
    }
    if (directPeer && m.sender !== directPeer) {
      this.stats.rejected++;
      return 'bad';
    }
    opened?.(m);
    const now = this.clock.now();
    if (!historic) {
      this.lastSeen.set(m.sender, Math.max(this.lastSeen.get(m.sender) ?? 0, now));
      // D136: how far this sender's clock runs behind ours sets the replay margin under the relay cursors.
      this.carrier.cursors.noteLag(m.sender, m.sentAt, now);
    }
    const kind = m.kind as Kind;
    // Ack even duplicates (the first ack may have been lost).
    if (KINDS[kind]?.ack) void this.sendTo(m.sender, 'ack', utf8(m.id));
    if (this.markSeen(m.id)) return 'dup';
    this.stats.received++;
    const inc: Incoming = { ...m, via, receivedAt: now };
    // A handler that chokes on a payload from a different app version must not drop the rest of the envelope.
    for (const h of this.handlers.get(kind) ?? []) {
      try {
        h(inc);
      } catch {
        this.stats.rejected++;
      }
    }
    if (this.sentinel && wakesFromSentinel(kind)) for (const l of this.sentinelWakeListeners) l(kind);
    if (via === 'direct' || this.direct?.connected().includes(m.sender)) {
      this.directRetry.delete(m.sender);
    }
    if (via === 'direct') {
      this.hub?.heard(m.sender);
      this.hub?.poke();
    }
    // Open a direct WebRTC link only for live/high-rate traffic (never on passive presence/watch/sync-sv), and to
    // home Wi-Fi housemates (D135, also while narrowed).
    const wantDirect = kind === 'presence-live' || kind === 'copilot-sync' || kind === 'walkie' || kind === 'drive-along';
    const warm = this.warm.has(m.sender);
    const near = !!this.hub && this.near.has(m.sender);
    // Either side may dial: live traffic is often one-way (the watched phone sends, the viewer only receives), and the
    // links layer resolves glare (both offering) by device id, so restricting this to the lower id lost one direction.
    if (!historic && (((wantDirect || near) && !this.sentinel) || warm) && via !== 'direct' && this.direct && !this.direct.connected().includes(m.sender)) {
      this.dial(m.sender, now);
    }
    return 'new';
  }

  /** Dial a direct link with per-peer back-off (15 s doubling to 5 min). */
  private dial(peer: string, now: number): void {
    if (!this.direct) return;
    const retry = this.directRetry.get(peer);
    if (retry && now < retry.nextAt) return;
    const step = retry ? Math.min(retry.step + 1, 5) : 0;
    const backoffMs = Math.min(5 * 60_000, 15_000 * 2 ** step);
    this.directRetry.set(peer, { nextAt: now + backoffMs, step });
    this.direct.connect(peer);
  }

  private hasPeers(): boolean {
    const st = this.o.circle();
    for (const id of st.members.keys()) if (id !== this.o.self.deviceId) return true;
    return false;
  }

  private subscribedRelays(): string[] {
    if (this.sentinel) return this.sentinelRelays();
    const set = new Set<string>();
    const modes = new Set(Object.values(this.config));
    if (modes.has('p2p')) for (const r of this.o.publicRelays ?? DEFAULT_PUBLIC_RELAYS) set.add(r);
    if (modes.has('relay')) for (const r of this.pcRelays) set.add(r);
    return [...set];
  }

  private markSeen(id: string): boolean {
    if (this.seenIds.has(id)) return true;
    this.seenIds.add(id);
    if (this.seenIds.size > 10_000) {
      const oldest = this.seenIds.values().next().value;
      if (oldest !== undefined) this.seenIds.delete(oldest);
    }
    return false;
  }
}
