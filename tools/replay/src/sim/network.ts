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

/** FNV-1a: a stable 32-bit seed per named random stream. */
export function streamSeed(seed: number, key: string): number {
  let h = 0x811c9dc5 ^ seed;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * Independent random streams by name (D136): a relay's outage schedule, each phone's latency/loss draws and each pair's
 * NAT outcome never share a stream, so a change that sends fewer messages does not move another relay's outages or
 * another phone's draws (before/after runs face the same network).
 */
export class Streams {
  private readonly m = new Map<string, () => number>();
  constructor(private readonly seed: number) {}
  get(key: string): () => number {
    let r = this.m.get(key);
    if (!r) {
      r = mulberry32(streamSeed(this.seed, key));
      this.m.set(key, r);
    }
    return r;
  }
}

/** Device id → stable phone name ("P3"): device ids are random per run, names are not. */
export const SIM_NAMES = new Map<string, string>();

/**
 * Battery proxy (MODELLED): a cellular radio stays in its high-power state for `TAIL_MS` after the last packet (LTE RRC
 * tail, typically 5-12 s). Every packet that arrives after the tail has run out is one wake-up: the dominant battery
 * cost of small, spread-out messages. Bytes inside an open tail are nearly free.
 */
export class RadioMeter {
  static readonly TAIL_MS = 10_000;
  private readonly lastAt = new Map<string, number>();
  readonly wakeups = new Map<string, number>();
  constructor(private readonly clock: SimClock) {}
  touch(phone: string): void {
    const now = this.clock.now();
    const last = this.lastAt.get(phone);
    if (last === undefined || now - last > RadioMeter.TAIL_MS) this.wakeups.set(phone, (this.wakeups.get(phone) ?? 0) + 1);
    this.lastAt.set(phone, now);
  }
}

/** In-process Nostr relays (the real RelayCore) with simulated network conditions. */
export class SimRelayNet {
  private readonly relays = new Map<string, { core: RelayCore; profile: LinkProfile; downUntil: number }>();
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
    this.radio(phone);
  }
  /** Duplicate inbound bytes per phone by `<class>/<cause>` (cause: 'multi' = another relay's copy, 'replay' = re-sent on a re-subscribe). */
  readonly dupByClass = new Map<string, Map<string, number>>();
  private countDup(phone: string, key: string, n: number): void {
    const m = this.dupByClass.get(phone) ?? new Map<string, number>();
    m.set(key, (m.get(key) ?? 0) + n);
    this.dupByClass.set(phone, m);
  }
  /** Battery proxy: radio wake-ups (cellular idle → active, see `RadioMeter`). Direct links share it. */
  readonly meter: RadioMeter;
  radio(phone: string): void {
    this.meter.touch(phone);
  }
  /** Last inbound frame per phone and relay (keep-alive model: traffic proves the socket alive). */
  readonly lastRx = new Map<string, number>();
  private connSeq = 0;

  private readonly streams: Streams;

  /** `seed`: network randomness (latency, loss, outage windows); scenarios derive it from their seed. */
  constructor(private readonly clock: SimClock, private readonly seed = 1234) {
    this.streams = new Streams(seed);
    this.meter = new RadioMeter(clock);
  }

  private drawAt = -1;
  private readonly drawSeq = new Map<string, number>();
  /**
   * Latency / loss draws of ONE frame (D136): keyed by phone, relay, what it is and when, never by how many frames came
   * before. A change that drops some frames (fewer copies, a narrower replay) leaves every other frame's luck unchanged,
   * so the ratchet compares the change, not re-drawn noise. Frames alike in the same millisecond are told apart by order.
   */
  private draw(phone: string, url: string, tag: string): () => number {
    const now = this.clock.now();
    if (now !== this.drawAt) {
      this.drawAt = now;
      this.drawSeq.clear();
    }
    const k = `${SIM_NAMES.get(phone) ?? phone}|${url}|${tag}|${now}`;
    const n = (this.drawSeq.get(k) ?? 0) + 1;
    this.drawSeq.set(k, n);
    return mulberry32(streamSeed(this.seed, `${k}|${n}`));
  }

  addRelay(url: string, profile: LinkProfile): void {
    const core = new RelayCore(new MemoryStore(), { trustSignatures: true, now: () => this.clock.now() });
    this.relays.set(url, { core, profile, downUntil: 0 });
    // Outage process: on average `downtime` fraction of time down, in 5–20 minute windows (its own stream per relay).
    if (profile.downtime > 0) {
      const rnd = this.streams.get(`outage|${url}`);
      const meanWindow = 12 * 60_000;
      const meanUp = (meanWindow * (1 - profile.downtime)) / profile.downtime;
      const schedule = () => {
        const up = meanUp * (0.5 + rnd());
        this.clock.setTimeout(() => {
          const r = this.relays.get(url)!;
          r.downUntil = Math.max(r.downUntil, this.clock.now() + meanWindow * (0.4 + rnd() * 1.2));
          schedule();
        }, up);
      };
      schedule();
    }
  }

  /** Scripted outage (ratchet failover row): `url` is unreachable from `atMs` for `forMs`. */
  forceOutage(url: string, atMs: number, forMs: number): void {
    this.clock.setTimeout(() => {
      const r = this.relays.get(url);
      if (r) r.downUntil = Math.max(r.downUntil, this.clock.now() + forMs);
    }, Math.max(0, atMs - this.clock.now()));
  }

  /** Relay reachable now (the sim's stand-in for a keep-alive pong). */
  isUp(url: string): boolean {
    return this.up(url);
  }

  private up(url: string): boolean {
    const r = this.relays.get(url);
    return !!r && this.clock.now() >= r.downUntil;
  }

  private delay(p: LinkProfile, rnd: () => number): number {
    return p.latencyMs[0] + rnd() * (p.latencyMs[1] - p.latencyMs[0]);
  }

  private lost(p: LinkProfile, rnd: () => number): boolean {
    return rnd() < p.loss;
  }

  /** A RelayPool for one phone. Its subscriptions are live only while the phone is online. */
  poolFor(phone: string, classify: (ev: NostrEvent) => string = () => 'event'): RelayPool & { reconnect(): void } {
    const subs: { relays: string[]; filter: NostrFilter; onevent: (e: NostrEvent) => void; oneose?: () => void; conns: string[] }[] = [];
    const got = this.gotIds.get(phone) ?? new Set<string>();
    this.gotIds.set(phone, got);
    const firstOf = new Map<string, { url: string; t: number }>();
    const attach = (s: (typeof subs)[number]) => {
      s.conns = [];
      for (const url of s.relays) {
        const r = this.relays.get(url);
        if (!r) continue;
        const conn = `${phone}#${this.connSeq++}`;
        s.conns.push(conn);
        r.core.connect(conn, (m) => {
          if (m[0] === 'EOSE') {
            if (s.oneose) this.clock.setTimeout(() => s.oneose?.(), this.delay(r.profile, this.draw(phone, url, 'eose')));
            return;
          }
          if (m[0] !== 'EVENT') return;
          const ev = m[2] as unknown as NostrEvent;
          const rnd = this.draw(phone, url, `ev|${ev.kind}|${ev.created_at}`);
          if (this.online.get(phone) !== 'online' || !this.up(url) || this.lost(r.profile, rnd)) return;
          const len = JSON.stringify(m).length;
          this.count(this.bytesIn, phone, len);
          const cls = classify(ev);
          if (got.has(ev.id)) {
            this.countClass(phone, 'dup', len);
            // Why it came again: another relay's copy of a live event, or a replay (re-subscribe `since`) of one held.
            const first = firstOf.get(ev.id);
            const cause = first && first.url !== url && this.clock.now() - first.t < 120_000 ? 'multi' : 'replay';
            this.countDup(phone, `${cls}/${cause}`, len);
          } else {
            this.countClass(phone, cls, len);
            firstOf.set(ev.id, { url, t: this.clock.now() });
          }
          this.lastRx.set(`${phone}|${url}`, this.clock.now());
          got.add(ev.id);
          this.clock.setTimeout(() => {
            if (this.online.get(phone) === 'online') s.onevent(ev);
          }, this.delay(r.profile, rnd));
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
              const rnd = this.draw(phone, url, `pub|${ev.kind}|${ev.created_at}`);
              if (!r || this.online.get(phone) !== 'online' || !this.up(url) || this.lost(r.profile, rnd)) {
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
              }, this.delay(r.profile, rnd));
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
  private readonly streams: Streams;
  private readonly seed: number;
  private readonly links = new Map<string, SimDirect>();
  readonly reachable = new Map<string, boolean>();
  /** Direct-link payload bytes per phone (D135: on cellular these are mobile data too). */
  readonly bytesOut = new Map<string, number>();
  readonly bytesIn = new Map<string, number>();

  /** Frozen phones (app hung, ICE consent not failed yet): their links look up, nothing gets through. */
  readonly muted = new Set<string>();
  private readonly lastAt = new Map<string, number>();
  /** Radio wake-up meter shared with the relay net (set by the scenario). */
  meter: RadioMeter | null = null;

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
    this.streams = new Streams(seed);
    this.seed = seed;
  }

  // Latency / loss of one sender's direct traffic (its own stream).
  private rnd(phone: string): number {
    return this.streams.get(`direct|${SIM_NAMES.get(phone) ?? phone}`)();
  }

  private pairKey(a: string, b: string): string {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  canConnect(a: string, b: string): boolean {
    const k = this.pairKey(a, b);
    // NAT outcome per pair: a pure function of the two phone names and the seed (not of who dialled first).
    if (!this.reachable.has(k)) {
      const na = SIM_NAMES.get(a) ?? a;
      const nb = SIM_NAMES.get(b) ?? b;
      this.reachable.set(k, mulberry32(streamSeed(this.seed, na < nb ? `nat|${na}|${nb}` : `nat|${nb}|${na}`))() < this.natSuccess);
    }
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
    if (!this.canConnect(from, to) || this.rnd(from) < DIRECT.loss) return false;
    const target = this.links.get(to);
    if (!target) return false;
    if (this.muted.has(from) || this.muted.has(to)) return true;
    // Data-channel framing (SCTP/DTLS) adds ~60 bytes per message.
    this.bytesOut.set(from, (this.bytesOut.get(from) ?? 0) + bytes.length + 60);
    this.bytesIn.set(to, (this.bytesIn.get(to) ?? 0) + bytes.length + 60);
    this.meter?.touch(from);
    this.meter?.touch(to);
    // A data channel is ordered: a message never overtakes an earlier one on the same pair.
    const key = `${from}>${to}`;
    const at = Math.max(this.lastAt.get(key) ?? 0, this.clock.now() + DIRECT.latencyMs[0] + this.rnd(from) * (DIRECT.latencyMs[1] - DIRECT.latencyMs[0]));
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
