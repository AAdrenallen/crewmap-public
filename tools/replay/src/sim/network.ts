import { MemoryStore, RelayCore, type Ev, type Filter } from '@crewmap/relay';
import type { DirectLinks, NostrEvent, NostrFilter, RelayPool } from '@crewmap/p2p';
import { mulberry32 } from '../synth';
import type { SimClock } from './clock';

export interface LinkProfile {
  /** One-way latency range, ms. */
  latencyMs: [number, number];
  /** Probability a message is dropped. */
  loss: number;
  /** Fraction of time the relay is unreachable (outage windows). */
  downtime: number;
}

/** Public Nostr relays: variable latency, some loss, occasional outages. */
export const PUBLIC_RELAY: LinkProfile = { latencyMs: [60, 350], loss: 0.01, downtime: 0.02 };
/** Home PC relay through a tunnel: lower latency, rarely down. */
export const PC_RELAY: LinkProfile = { latencyMs: [30, 120], loss: 0.002, downtime: 0.01 };
/** Direct WebRTC data channel. */
export const DIRECT: LinkProfile = { latencyMs: [20, 90], loss: 0.005, downtime: 0 };

export type PhoneNet = 'online' | 'offline';

/** In-process Nostr relays (the real RelayCore) with simulated network conditions. */
export class SimRelayNet {
  private readonly relays = new Map<string, { core: RelayCore; profile: LinkProfile; downUntil: number }>();
  private readonly rnd: () => number;
  readonly online = new Map<string, PhoneNet>();
  /** Payload bytes per phone as relay frames (no TLS/TCP framing): events received (duplicates from several relays included), events published. */
  readonly bytesIn = new Map<string, number>();
  readonly bytesOut = new Map<string, number>();
  /** Inbound bytes per phone per class: 'dup' (an event id this phone already downloaded), 'ok' (publish answers), else the classifier's label. */
  readonly bytesInByClass = new Map<string, Map<string, number>>();
  private readonly gotIds = new Map<string, Set<string>>();
  private countClass(phone: string, cls: string, n: number): void {
    const m = this.bytesInByClass.get(phone) ?? new Map<string, number>();
    m.set(cls, (m.get(cls) ?? 0) + n);
    this.bytesInByClass.set(phone, m);
  }
  private count(m: Map<string, number>, phone: string, n: number): void {
    m.set(phone, (m.get(phone) ?? 0) + n);
  }
  private connSeq = 0;

  /** `seed`: network randomness (latency, loss, outage windows); scenarios derive it from their seed. */
  constructor(private readonly clock: SimClock, seed = 1234) {
    this.rnd = mulberry32(seed);
  }

  addRelay(url: string, profile: LinkProfile): void {
    const core = new RelayCore(new MemoryStore(), { trustSignatures: true, now: () => this.clock.now() });
    this.relays.set(url, { core, profile, downUntil: 0 });
    // Outage process: on average `downtime` fraction of time down, in 5–20 minute windows.
    if (profile.downtime > 0) {
      const meanWindow = 12 * 60_000;
      const meanUp = (meanWindow * (1 - profile.downtime)) / profile.downtime;
      const schedule = () => {
        const up = meanUp * (0.5 + this.rnd());
        this.clock.setTimeout(() => {
          const r = this.relays.get(url)!;
          r.downUntil = this.clock.now() + meanWindow * (0.4 + this.rnd() * 1.2);
          schedule();
        }, up);
      };
      schedule();
    }
  }

  /** Relay reachable now (the sim's stand-in for a keep-alive pong). */
  isUp(url: string): boolean {
    return this.up(url);
  }

  private up(url: string): boolean {
    const r = this.relays.get(url);
    return !!r && this.clock.now() >= r.downUntil;
  }

  private delay(p: LinkProfile): number {
    return p.latencyMs[0] + this.rnd() * (p.latencyMs[1] - p.latencyMs[0]);
  }

  private lost(p: LinkProfile): boolean {
    return this.rnd() < p.loss;
  }

  /** A RelayPool for one phone. Its subscriptions are live only while the phone is online. */
  poolFor(phone: string, classify: (ev: NostrEvent) => string = () => 'event'): RelayPool & { reconnect(): void } {
    const subs: { relays: string[]; filter: NostrFilter; onevent: (e: NostrEvent) => void; oneose?: () => void; conns: string[] }[] = [];
    const got = this.gotIds.get(phone) ?? new Set<string>();
    this.gotIds.set(phone, got);
    const attach = (s: (typeof subs)[number]) => {
      s.conns = [];
      for (const url of s.relays) {
        const r = this.relays.get(url);
        if (!r) continue;
        const conn = `${phone}#${this.connSeq++}`;
        s.conns.push(conn);
        r.core.connect(conn, (m) => {
          if (m[0] === 'EOSE') {
            if (s.oneose) this.clock.setTimeout(() => s.oneose?.(), this.delay(r.profile));
            return;
          }
          if (m[0] !== 'EVENT') return;
          if (this.online.get(phone) !== 'online' || !this.up(url) || this.lost(r.profile)) return;
          const ev = m[2] as unknown as NostrEvent;
          const len = JSON.stringify(m).length;
          this.count(this.bytesIn, phone, len);
          this.countClass(phone, got.has(ev.id) ? 'dup' : classify(ev), len);
          got.add(ev.id);
          this.clock.setTimeout(() => {
            if (this.online.get(phone) === 'online') s.onevent(ev);
          }, this.delay(r.profile));
        });
        // REQ out, EOSE in: subscription overhead counts too (author lists make some REQs large).
        this.count(this.bytesOut, phone, JSON.stringify(['REQ', 'sub', s.filter]).length);
        this.count(this.bytesIn, phone, 20);
        this.countClass(phone, 'eose', 20);
        r.core.handle(conn, ['REQ', 'sub', s.filter as Filter]);
      }
    };
    const detach = (s: (typeof subs)[number]) => {
      for (const c of s.conns) for (const r of this.relays.values()) r.core.disconnect(c);
      s.conns = [];
    };
    return {
      publish: (relays, ev) =>
        relays.map(
          (url) =>
            new Promise<string>((resolve, reject) => {
              const r = this.relays.get(url);
              if (!r || this.online.get(phone) !== 'online' || !this.up(url) || this.lost(r.profile)) {
                reject(new Error('publish failed'));
                return;
              }
              // Frame out + the relay's ["OK", id, true, ""] answer in.
              this.count(this.bytesOut, phone, JSON.stringify(['EVENT', ev]).length);
              this.count(this.bytesIn, phone, 90);
              this.countClass(phone, 'ok', 90);
              this.clock.setTimeout(() => {
                const conn = `pub-${phone}-${this.connSeq++}`;
                r.core.connect(conn, () => undefined);
                r.core.handle(conn, ['EVENT', ev as unknown as Ev]);
                r.core.disconnect(conn);
                resolve(url);
              }, this.delay(r.profile));
            }),
        ),
      subscribe: (relays, filter, params) => {
        const s = { relays, filter, onevent: params.onevent, oneose: params.oneose, conns: [] as string[] };
        subs.push(s);
        if (this.online.get(phone) === 'online') attach(s);
        return {
          close: () => {
            detach(s);
            if (subs.includes(s)) subs.splice(subs.indexOf(s), 1);
          },
        };
      },
      /** Re-open subscriptions after coming back online (what the app does on reconnect), replaying stored events. */
      reconnect: () => {
        for (const s of subs) {
          detach(s);
          attach(s);
        }
      },
    };
  }
}

/** Virtual direct links. A pair can connect only if both are online and NAT traversal succeeds for that pair. */
export class SimDirectNet {
  private readonly rnd: () => number;
  private readonly links = new Map<string, SimDirect>();
  readonly reachable = new Map<string, boolean>();
  /** Direct-link payload bytes per phone (D135: on cellular these are mobile data too). */
  readonly bytesOut = new Map<string, number>();
  readonly bytesIn = new Map<string, number>();

  /** Frozen phones (app hung, ICE consent not failed yet): their links look up, nothing gets through. */
  readonly muted = new Set<string>();
  private readonly lastAt = new Map<string, number>();

  /** Same place / same car: this pair can always open a channel while both are online. */
  forceReachable(a: string, b: string): void {
    this.reachable.set(this.pairKey(a, b), true);
  }

  constructor(
    private readonly clock: SimClock,
    private readonly online: Map<string, PhoneNet>,
    /** Probability that two phones can open a direct channel (carrier CGNAT often blocks it). */
    private readonly natSuccess = 0.55,
    seed = 99,
  ) {
    this.rnd = mulberry32(seed);
  }

  private pairKey(a: string, b: string): string {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  canConnect(a: string, b: string): boolean {
    const k = this.pairKey(a, b);
    if (!this.reachable.has(k)) this.reachable.set(k, this.rnd() < this.natSuccess);
    return this.reachable.get(k)! && this.online.get(a) === 'online' && this.online.get(b) === 'online';
  }

  linksFor(phone: string): SimDirect {
    const l = new SimDirect(phone, this);
    this.links.set(phone, l);
    return l;
  }

  get(phone: string): SimDirect | undefined {
    return this.links.get(phone);
  }

  deliver(from: string, to: string, bytes: Uint8Array): boolean {
    if (!this.canConnect(from, to) || this.rnd() < DIRECT.loss) return false;
    const target = this.links.get(to);
    if (!target) return false;
    if (this.muted.has(from) || this.muted.has(to)) return true;
    // Data-channel framing (SCTP/DTLS) adds ~60 bytes per message.
    this.bytesOut.set(from, (this.bytesOut.get(from) ?? 0) + bytes.length + 60);
    this.bytesIn.set(to, (this.bytesIn.get(to) ?? 0) + bytes.length + 60);
    // A data channel is ordered: a message never overtakes an earlier one on the same pair.
    const key = `${from}>${to}`;
    const at = Math.max(this.lastAt.get(key) ?? 0, this.clock.now() + DIRECT.latencyMs[0] + this.rnd() * (DIRECT.latencyMs[1] - DIRECT.latencyMs[0]));
    this.lastAt.set(key, at);
    this.clock.setTimeout(() => target.inbound(from, bytes), at - this.clock.now());
    return true;
  }

  /** Drop links involving a phone that went offline. */
  dropAll(phone: string): void {
    for (const l of this.links.values()) l.drop(phone);
    this.links.get(phone)?.dropEverything();
  }
}

export class SimDirect implements DirectLinks {
  private readonly open = new Set<string>();
  private msgHandler: (peer: string, bytes: Uint8Array) => void = () => undefined;
  private signalHandler: (peer: string, signal: unknown) => void = () => undefined;

  constructor(
    private readonly self: string,
    private readonly net: SimDirectNet,
  ) {}

  connected(): string[] {
    return [...this.open].filter((p) => this.net.canConnect(this.self, p));
  }
  send(peer: string, bytes: Uint8Array): boolean {
    return this.open.has(peer) && this.net.deliver(this.self, peer, bytes);
  }
  onMessage(h: (peer: string, bytes: Uint8Array) => void): void {
    this.msgHandler = h;
  }
  onSignal(h: (peer: string, signal: unknown) => void): void {
    this.signalHandler = h;
  }
  /** Simulated ICE: an offer travels via the router (Nostr), the answer comes back, then the channel opens. */
  connect(peer: string): void {
    if (this.open.has(peer)) return;
    this.signalHandler(peer, { type: 'offer', from: this.self });
  }
  handleSignal(peer: string, signal: unknown): void {
    const s = signal as { type: string };
    if (s.type === 'offer') {
      if (this.net.canConnect(this.self, peer)) {
        // Send answer over Nostr before marking the channel open so the initiator receives it.
        this.signalHandler(peer, { type: 'answer', from: this.self });
        this.open.add(peer);
      }
    } else if (s.type === 'answer') {
      if (this.net.canConnect(this.self, peer)) this.open.add(peer);
    }
  }
  disconnect(peer: string): void {
    this.open.delete(peer);
  }
  close(): void {
    this.open.clear();
  }
  inbound(from: string, bytes: Uint8Array): void {
    if (this.open.has(from)) this.msgHandler(from, bytes);
  }
  drop(peer: string): void {
    this.open.delete(peer);
  }
  dropEverything(): void {
    this.open.clear();
  }
}
