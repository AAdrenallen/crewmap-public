import {
  circleTopic,
  LOCAL_CAP_MASK,
  PROTOCOL_VERSION,
  presenceTopic,
  replay,
  Router,
  utf8,
  fromUtf8,
  type CircleOp,
  type CircleState,
  type DeviceIdentity,
  type TransportConfig,
  type WakeService,
} from '@crewmap/p2p';
import type { SimClock } from './clock';

/** Mirrors apps/mobile/src/core/relayPool.ts SENTINEL_PING_MS (the sim cannot import the app). */
export const SENTINEL_PING_MS = 270_000;
/** Mirrors apps/mobile/src/core/relayPool.ts PING_EVERY_MS. */
export const PING_EVERY_MS = 120_000;
/** REQ + EOSE + CLOSE of one nostr-tools keep-alive. */
export const PING_BYTES = 260;
import { SIM_NAMES, Streams, type SimDirectNet, type SimRelayNet } from './network';

/**
 * App states that matter for delivery:
 * - `foreground`: app open; connections up.
 * - `sharing`: backgrounded but the location foreground service keeps connections up (normal Android state).
 * - `doze`: backgrounded, not sharing; no connections except short wake windows (ntfy ping, 15-min periodic sync).
 * - `sentinel`: backgrounded + still with a live process: ONE relay socket per transport mode stays subscribed
 *   (router sentinel mode, engine.ts narrowRadio); wake-worthy arrivals widen to every relay for 45 s.
 * - `offline`: no network.
 */
export type PhoneState = 'foreground' | 'sharing' | 'doze' | 'sentinel' | 'offline';

export interface Received {
  kind: string;
  sender: string;
  sentAt: number;
  receivedAt: number;
  payload: string;
}

export class SimWakeNet {
  private readonly streams: Streams;
  readonly phones = new Map<string, SimPhone>();
  pings = 0;
  /** `push: false` models phones with no UnifiedPush distributor installed (pings go nowhere). */
  constructor(private readonly clock: SimClock, private readonly push = true, seed = 5) {
    this.streams = new Streams(seed);
  }
  serviceFor(): WakeService {
    return {
      endpoint: async () => null,
      ping: async (endpoint) => {
        this.pings++;
        const target = this.phones.get(endpoint);
        // Loss and delay per target phone (its own stream).
        const rnd = this.streams.get(`wake|${target?.name ?? endpoint}`);
        if (!this.push || !target || rnd() < 0.01) return false;
        this.clock.setTimeout(() => target.wake('push'), 500 + rnd() * 2500);
        return true;
      },
    };
  }
}

export class SimPhone {
  state: PhoneState = 'sharing';
  router: Router;
  circle: CircleState;
  readonly received: Received[] = [];
  private wakeUntil = 0;
  /** Sentinel phones: times a wake-worthy arrival widened the radio. */
  widens = 0;
  keepalives = 0;
  /** Doze phones: radio windows opened (push or periodic): each is a full reconnect + replay. */
  wakes = 0;
  failovers = 0;
  private lastOnlineS = 0;

  constructor(
    readonly name: string,
    readonly id: DeviceIdentity,
    log: CircleOp[],
    private readonly clock: SimClock,
    private readonly relays: SimRelayNet,
    private readonly direct: SimDirectNet,
    wakeNet: SimWakeNet,
    cfg: { config: TransportConfig; publicRelays: string[]; pcRelays: string[]; oldBuild?: boolean; groupHub?: boolean },
  ) {
    SIM_NAMES.set(id.deviceId, name);
    this.circle = replay(log, id);
    this.oldBuild = !!cfg.oldBuild;
    const pool = this.relays.poolFor(id.deviceId, (ev) => this.classify(ev));
    this.reconnectPool = pool.reconnect;
    wakeNet.phones.set(id.deviceId, this);
    this.router = new Router({
      self: id,
      circle: () => this.circle,
      pool,
      publicRelays: cfg.publicRelays,
      pcRelays: cfg.pcRelays,
      config: cfg.config,
      direct: direct.linksFor(id.deviceId),
      wake: wakeNet.serviceFor(),
      wakeEndpointOf: (peer) => peer,
      clock,
      // Old builds (protocol < 16) know no presence topic: never publish there, never subscribe to it.
      ...(this.oldBuild ? {} : { peerCaps: (peer: string) => this.caps.get(peer), presenceHeldAt: (peer: string) => this.heldAt.get(peer) }),
      // D135 group relay hub (old builds know nothing of it).
      groupHub: !this.oldBuild && !!cfg.groupHub,
    });
    if (this.oldBuild) this.router.setPresenceInterest(false);
    this.router.on('presence', (m) => {
      const { cp, t } = JSON.parse(fromUtf8(m.payload)) as { cp?: number; t: number };
      this.heldAt.set(m.sender, Math.max(this.heldAt.get(m.sender) ?? 0, t));
      if (typeof cp === 'number') this.caps.set(m.sender, cp);
      else this.caps.delete(m.sender);
    });
    for (const kind of ['presence', 'emote', 'arrival', 'sync-update'] as const) {
      this.router.on(kind, (m) =>
        this.received.push({ kind, sender: m.sender, sentAt: m.sentAt, receivedAt: m.receivedAt, payload: fromUtf8(m.payload) }),
      );
    }
    this.router.onSentinelWake(() => this.widen());
    this.setNet(true);
    this.router.start(Math.floor(clock.now() / 1000) - 60);
    // Sentinel keep-alive (relayPool.ts SENTINEL_PING_MS): one ping per interval; no pong → fail over + replay.
    clock.every(SENTINEL_PING_MS, () => {
      if (this.state !== 'sentinel' || !this.router.inSentinel || !this.connected) return;
      this.keepalives++;
      const dead = this.router.sentinelRelays().some((u) => !this.relays.isUp(u));
      if (dead) {
        this.failovers++;
        this.router.failoverSentinel(Math.floor(this.clock.now() / 1000) - 600);
      }
    });
    // WorkManager periodic sync while dozing (Android minimum interval: 15 min).
    clock.every(15 * 60_000, () => {
      if (this.state === 'doze') this.wake('periodic');
    });
    const modes = new Set(Object.values(cfg.config));
    this.allRelays = [...(modes.has('p2p') ? cfg.publicRelays : []), ...(modes.has('relay') ? cfg.pcRelays : [])];
    // Keep-alive pings per held relay socket (nostr-tools pingpong), sampled every 5 s.
    clock.every(5_000, () => this.keepaliveTick());
  }

  /** Relay URLs of this phone's sockets (p2p functions: public relays; relay functions: the PC relay). */
  private readonly allRelays: string[];
  /** Keep-alive payload bytes sent (REQ + EOSE + CLOSE, or a ping frame), and pings. */
  kaBytes = 0;
  kaPings = 0;
  private readonly kaLast = new Map<string, number>();

  /** Relay sockets held right now, by URL. */
  socketSet(): string[] {
    if (!this.connected) return [];
    if (this.state === 'sentinel' && this.router.inSentinel) return this.router.sentinelRelays();
    if (this.router.hubCovered) return [];
    return this.allRelays;
  }

  private keepaliveTick(): void {
    const now = this.clock.now();
    const held = new Set(this.socketSet());
    const interval = this.state === 'sentinel' && this.router.inSentinel ? SENTINEL_PING_MS : PING_EVERY_MS;
    for (const url of this.allRelays) {
      if (!held.has(url)) {
        this.kaLast.delete(url);
        continue;
      }
      const last = this.kaLast.get(url);
      // Socket (re)opened: its keep-alive interval starts now (nostr-tools starts setInterval on connect).
      if (last === undefined) {
        this.kaLast.set(url, now);
        continue;
      }
      if (now - last < interval) continue;
      this.kaLast.set(url, now);
      this.kaBytes += PING_BYTES;
      this.kaPings++;
      this.relays.radio(this.id.deviceId);
    }
  }

  private readonly reconnectPool: () => void;
  readonly oldBuild: boolean;
  private readonly caps = new Map<string, number>();
  /** Newest presence fix time held per friend. */
  readonly heldAt = new Map<string, number>();
  /** Newest fix this phone published (sender time). */
  lastSentT = 0;
  readonly widenListeners = new Set<() => void>();
  /** The app came to the foreground. */
  readonly openListeners = new Set<() => void>();

  /** Byte-report class of an inbound event, by its topic tag. */
  private classify(ev: { tags: string[][] }): string {
    const t = ev.tags.find((x) => x[0] === 't')?.[1];
    const day = Math.floor(this.clock.now() / 86_400_000);
    for (const d of [day - 1, day, day + 1]) {
      if (t === presenceTopic(this.circle, this.circle.epoch, d)) return 'presence-topic';
      if (t === circleTopic(this.circle, this.circle.epoch, d)) return 'circle-topic';
    }
    return 'unicast';
  }

  get connected(): boolean {
    return (
      this.state === 'foreground' ||
      this.state === 'sharing' ||
      this.state === 'sentinel' ||
      (this.state === 'doze' && this.clock.now() < this.wakeUntil)
    );
  }

  /** Relay sockets this phone holds right now (`all`: the full set), for the socket-time metric. */
  sockets(all: number): number {
    if (!this.connected) return 0;
    if (this.state === 'sentinel' && this.router.inSentinel) return this.router.sentinelRelays().length;
    // D135: a member of a group hub holds no relay subscription (the hub carries its traffic).
    if (this.router.hubCovered) return 0;
    return all;
  }

  setState(s: PhoneState): void {
    const since = Math.floor(this.clock.now() / 1000) - 60;
    if (this.state === 'sentinel' && s !== 'sentinel') this.router.exitSentinel(since);
    const opened = s === 'foreground' && this.state !== 'foreground';
    this.state = s;
    this.router.setForeground(s === 'foreground');
    this.setNet(this.connected);
    if (opened) for (const l of this.openListeners) l();
    if (s === 'sentinel') this.router.enterSentinel(since);
  }

  /** Sentinel: a wake-worthy arrival opens every relay for 45 s, then narrows again. */
  private widen(): void {
    if (this.state !== 'sentinel') return;
    this.widens++;
    for (const l of this.widenListeners) l();
    this.router.exitSentinel(Math.floor(this.clock.now() / 1000) - 600);
    this.wakeUntil = this.clock.now() + 45_000;
    this.clock.setTimeout(() => {
      if (this.state === 'sentinel' && this.clock.now() >= this.wakeUntil) this.router.enterSentinel(Math.floor(this.clock.now() / 1000) - 60);
    }, 45_000);
  }

  /** A wake-up opens connections for a short window and catches up on stored events. */
  wake(_reason: 'push' | 'periodic'): void {
    if (this.state !== 'doze') return;
    if (this.clock.now() >= this.wakeUntil) this.wakes++;
    this.wakeUntil = this.clock.now() + 45_000;
    this.setNet(true);
    this.clock.setTimeout(() => {
      if (this.state === 'doze' && this.clock.now() >= this.wakeUntil) this.setNet(false);
    }, 45_000);
  }

  private setNet(on: boolean): void {
    const was = this.relays.online.get(this.id.deviceId) === 'online';
    this.relays.online.set(this.id.deviceId, on ? 'online' : 'offline');
    if (on && !was) {
      // As the app's closed-radio wake (a fresh router started from lastOnline - 10 min, network.ts start()).
      this.router.resubscribe(this.lastOnlineS - 600);
    }
    if (!on && was) {
      this.lastOnlineS = Math.floor(this.clock.now() / 1000);
      this.direct.dropAll(this.id.deviceId);
    }
  }

  async sendPresence(lat: number, lng: number, speed: number): Promise<void> {
    if (!this.connected) return;
    this.lastSentT = this.clock.now();
    await this.router.broadcast('presence', utf8(JSON.stringify({ lat, lng, speed, t: this.clock.now(), ...(this.oldBuild ? {} : { pv: PROTOCOL_VERSION, cp: LOCAL_CAP_MASK }) })));
  }

  async sendEmote(to: string, preset: string): Promise<string | null> {
    if (!this.connected) return null;
    return this.router.sendTo(to, 'emote', utf8(JSON.stringify({ preset })));
  }

  async sendArrival(to: string, place: string): Promise<string | null> {
    if (!this.connected) return null;
    return this.router.sendTo(to, 'arrival', utf8(JSON.stringify({ place, event: 'arrive' })));
  }

  /** A durable, unacked circle-topic broadcast (as a CRDT sync update): its id, or null when not connected. */
  async sendSync(tag: string): Promise<string | null> {
    if (!this.connected) return null;
    return this.router.broadcast('sync-update', utf8(JSON.stringify({ tag })));
  }
}
