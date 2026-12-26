import { fromUtf8, hex, utf8 } from './crypto/sodium';
import { KIND_DURABLE, type Clock, type NostrEvent } from './transport/types';

/**
 * D135 group relay hub. Crewmates with direct links to each other (one place, one car) elect one phone that holds the
 * relay subscription for the group and forwards:
 * - uplink: a member hands the hub its outgoing event as a compact frame (its sealed envelope, its own Nostr signature,
 *   created_at / kind / expiration); the hub rebuilds the byte-identical event (content = base64 of the envelope, the
 *   member's derived author key), checks the member's signature and publishes it. Nothing is re-signed.
 * - downlink: the hub passes inbound envelopes down unchanged; the member opens them and verifies the original sender's
 *   ed25519 signature itself, so a modified or forged forward is rejected.
 * Election runs on small beat frames over direct links only (hub <-> members once a hub stands, everyone while forming);
 * any direct message from a peer also proves it is alive, so beats go only to peers nothing else went to lately.
 * Frames travel raw on the data channel, whose DTLS identity is bound to the member by the signed signalling: forwarded
 * envelopes self-authenticate, uplinked events carry the member's own Nostr signature, beats carry only claims.
 */
export const HUB = {
  /** Local check (link still up, peer heard recently): costs no bytes. */
  tickMs: 3_000,
  /** A beat goes to a group peer only when nothing else went to it for this long (and at once on any role change). */
  beatMs: 10_000,
  /** A peer (or the hub) silent this long is out of the group; a member falls back to its own relays. */
  timeoutMs: 25_000,
  /** Score lead a challenger needs over the sitting hub (hysteresis against churn). */
  marginScore: 15,
  /** Below this battery (and not charging) a phone never hubs. */
  minBatteryPct: 25,
  /** Wi-Fi first (the hub's relay traffic then costs no mobile data), then the charger, then battery. */
  wifiBonus: 200,
  chargingBonus: 100,
  /** Modest durability bonus for OSes with a persistent background FGS (Android), reducing hub churn on phone lock. */
  bgBonus: 60,
  /** Peers considered for one group (the best-scored); beat entries kept is twice this. */
  maxGroup: 8,
  /** Home Wi-Fi warm links (D135 part 1). */
  maxWarm: 6,
  /** A member falling back replays its own relays from the last moment its hub was known good, minus this. */
  replayMarginS: 30,
  /** The hub replays this far back when its follower set changes (picks up a new follower's inbox). */
  joinReplayS: 60,
  /** Largest forwarded envelope, bytes. */
  maxEnvelopeBytes: 72_000,
} as const;

/** First byte of a raw hub frame on a direct link (a sealed envelope starts with ENVELOPE_VERSION = 1). */
export const HUB_FRAME = 0xc7;

export interface HubStatus {
  /** Battery %, null = unknown. */
  bat: number | null;
  chg: boolean;
  wifi: boolean;
  /** True when the OS keeps the app's background relay reliably alive (Android FGS); optional for legacy callers. */
  bgStable?: boolean;
}

/** Hub fitness: Wi-Fi, then charging, then background durability & battery. null = never a hub (low battery off charger, or unknown). */
export function hubScore(s: HubStatus): number | null {
  const known = s.bat !== null && Number.isFinite(s.bat);
  if (!s.chg && (!known || s.bat! < HUB.minBatteryPct)) return null;
  const bat = known ? Math.max(0, Math.min(100, Math.round(s.bat!))) : 50;
  return (s.wifi ? HUB.wifiBonus : 0) + (s.chg ? HUB.chargingBonus : 0) + (s.bgStable ? HUB.bgBonus : 0) + bat;
}

export interface HubCandidate {
  id: string;
  score: number | null;
  /** Says it is the hub now (its own last beat). */
  claims: boolean;
}

/**
 * Deterministic and order-independent: every phone with the same view picks the same hub. The best claimer stays
 * unless a challenger leads it by more than `HUB.marginScore`; ties go to the lower device id.
 */
export function electHub(cands: readonly HubCandidate[]): string | null {
  const better = (a: HubCandidate, b: HubCandidate) => a.score! > b.score! || (a.score === b.score && a.id < b.id);
  let best: HubCandidate | null = null;
  let sitting: HubCandidate | null = null;
  for (const c of cands) {
    if (c.score === null || !Number.isFinite(c.score)) continue;
    if (!best || better(c, best)) best = c;
    if (c.claims && (!sitting || better(c, sitting))) sitting = c;
  }
  if (!best) return null;
  if (sitting && best.score! - sitting.score! <= HUB.marginScore) return sitting.id;
  return best.id;
}

/** What an uplink frame carries besides the envelope: enough for the hub to rebuild the member's exact event. */
export interface UplinkTicket {
  createdAt: number;
  durable: boolean;
  expiration: number | null;
  presenceTopic: boolean;
  /** Relay copies (0 = every relay). */
  copies: number;
  to: string | null;
  /** The member's Nostr signature (hex). */
  sig: string;
}

const unhex = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** A beat frame: [C7][3][JSON]. */
export function encodeBeat(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + body.length);
  out.set([HUB_FRAME, 3]);
  out.set(body, 2);
  return out;
}

/** Frame layouts (all integers big-endian). Down: [C7][2][flags][id:32][env]. Up: [C7][1][flags][created:u32][exp:u32][copies][sig:64][toLen][to][env]. */
export function encodeDown(evId: string, env: Uint8Array, historic: boolean): Uint8Array {
  const out = new Uint8Array(3 + 32 + env.length);
  out.set([HUB_FRAME, 2, historic ? 1 : 0]);
  out.set(unhex(evId).subarray(0, 32), 3);
  out.set(env, 35);
  return out;
}

export function encodeUp(t: UplinkTicket, env: Uint8Array): Uint8Array {
  const to = t.to ? utf8(t.to) : new Uint8Array(0);
  const out = new Uint8Array(3 + 4 + 4 + 1 + 64 + 1 + to.length + env.length);
  const dv = new DataView(out.buffer);
  out.set([HUB_FRAME, 1, (t.durable ? 1 : 0) | (t.presenceTopic ? 2 : 0) | (t.expiration !== null ? 4 : 0)]);
  dv.setUint32(3, t.createdAt >>> 0);
  dv.setUint32(7, (t.expiration ?? 0) >>> 0);
  out[11] = Math.max(0, Math.min(255, t.copies));
  out.set(unhex(t.sig).subarray(0, 64), 12);
  out[76] = to.length;
  out.set(to, 77);
  out.set(env, 77 + to.length);
  return out;
}

type Frame = { up: false; evId: string; historic: boolean; env: Uint8Array } | { up: true; t: UplinkTicket; env: Uint8Array } | { beat: Uint8Array };

export function decodeFrame(b: Uint8Array): Frame | null {
  if (b.length >= 2 && b[0] === HUB_FRAME && b[1] === 3) return { beat: b.subarray(2) };
  if (b.length < 3 || b[0] !== HUB_FRAME) return null;
  if (b[1] === 2) {
    if (b.length < 36) return null;
    return { up: false, historic: (b[2]! & 1) === 1, evId: hex(b.subarray(3, 35)), env: b.subarray(35) };
  }
  if (b[1] !== 1 || b.length < 78) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const flags = b[2]!;
  const toLen = b[76]!;
  if (b.length < 77 + toLen + 1) return null;
  const t: UplinkTicket = {
    createdAt: dv.getUint32(3),
    durable: (flags & 1) === 1,
    presenceTopic: (flags & 2) === 2,
    expiration: flags & 4 ? dv.getUint32(7) : null,
    copies: b[11]!,
    sig: hex(b.subarray(12, 76)),
    to: toLen ? fromUtf8(b.subarray(77, 77 + toLen)) : null,
  };
  return { up: true, t, env: b.subarray(77 + toLen) };
}

/** The ticket of an event this phone built (member side). */
export function ticketOf(ev: NostrEvent, opts: { presenceTopic: boolean; copies: number; to: string | null }): UplinkTicket {
  const exp = ev.tags.find((x) => x[0] === 'expiration')?.[1];
  return {
    createdAt: ev.created_at,
    durable: ev.kind === KIND_DURABLE,
    expiration: exp !== undefined && /^\d+$/.test(exp) ? Number(exp) : null,
    presenceTopic: opts.presenceTopic,
    copies: opts.copies,
    to: opts.to,
    sig: ev.sig,
  };
}

interface Beat {
  score: number | null;
  hub: string | null;
  /** The hub's own list of followers (from its beats). */
  followers: string[];
  pi: boolean;
  links: string[];
  /** Last time anything was heard from this peer over the direct link. */
  at: number;
}

export type HubRole = 'off' | 'hub' | 'member';

export interface HubChange {
  /** Relay subscription carried by the hub now (role member and the hub lists me as a follower). */
  covered: boolean;
  wasCovered: boolean;
  /** Last second the followed hub was known good (replay point on fallback). */
  okAtS: number;
  followersChanged: boolean;
}

export interface HubHost {
  readonly self: string;
  readonly clock: Clock;
  /** Current, non-removed circle member (not self). */
  isMember(id: string): boolean;
  connected(): string[];
  /** Advertises `groupHub` (unknown = no). */
  capable(id: string): boolean;
  /** Raw frame over the direct link. */
  sendFrame(peer: string, frame: Uint8Array): boolean;
  publish(relays: string[], ev: NostrEvent): Promise<boolean>;
  /** Sender and kind of a circle envelope after decrypt + signature check (no handlers run), null if it does not open. */
  opened(env: Uint8Array): { sender: string; kind: string } | null;
  /** The member's exact event rebuilt from an uplink, with its signature checked against its author key; null if not. */
  rebuild(sender: string, t: UplinkTicket, env: Uint8Array): NostrEvent | null;
  /** Publish targets for a kind (my own transport config), first `copies` and the fall-through rest. */
  relaysFor(kind: string, copies: number, presenceTopic: boolean): { first: string[]; rest: string[] };
  /** Unicast recipient of an event (a follower id or self), 'presence' / 'circle' for broadcasts, null if not ours. */
  topicOf(ev: NostrEvent, followers: readonly string[]): string | 'presence' | 'circle' | null;
  /** A forwarded envelope reached this member: the normal receive path (verifies it); `evId` marks the relay copy held. */
  deliverDown(evId: string, env: Uint8Array, historic: boolean): void;
  /** The hub's own copy of a member's uplinked envelope (circle / presence / to me only). */
  deliverUp(ev: NostrEvent, env: Uint8Array, from: string): void;
  presenceInterest(): boolean;
  /** A follower's presence interest changed (the hub's presence stream may need to open or close). */
  interestChanged(): void;
  changed(c: HubChange): void;
}

const isStr = (x: unknown): x is string => typeof x === 'string';

/** Election, membership and forwarding state of one circle's router. Its timer runs only while a group is possible (L10). */
export class GroupHub {
  private enabled = true;
  private active = false;
  private status: HubStatus = { bat: null, chg: false, wifi: false };
  private readonly beats = new Map<string, Beat>();
  private readonly lastSentTo = new Map<string, number>();
  private roleNow: HubRole = 'off';
  private hubId: string | null = null;
  private coveredNow = false;
  private okAt = 0;
  private followerSet: string[] = [];
  private timer: unknown = null;
  private lastLinks = '';
  readonly stats = { beatsOut: 0, uplinks: 0, forwarded: 0, published: 0, rejected: 0, fallbacks: 0 };

  constructor(private readonly h: HubHost) {}

  get role(): HubRole {
    return this.roleNow;
  }

  /** Hub this phone hands its events to (null unless role is 'member'). */
  get following(): string | null {
    return this.roleNow === 'member' ? this.hubId : null;
  }

  /** The hub carries my inbox: my own relay subscription can close. */
  get covered(): boolean {
    return this.coveredNow;
  }

  /** Followers this phone serves as hub. */
  followers(): readonly string[] {
    return this.roleNow === 'hub' ? this.followerSet : [];
  }

  /** Some follower wants presence-topic fixes. */
  followersWantPresence(): boolean {
    return this.followers().some((f) => this.beats.get(f)?.pi === true);
  }

  /** Beat entries held (bounded by 2 × maxGroup). */
  get tracked(): number {
    return this.beats.size;
  }

  get armed(): boolean {
    return this.timer !== null;
  }

  setEnabled(on: boolean): void {
    if (!on && this.enabled) this.farewell();
    this.enabled = on;
    if (!on) this.beats.clear();
    this.evaluate();
    if (on) this.poke();
    else this.disarm();
  }

  setStatus(s: HubStatus): void {
    if (s.bat === this.status.bat && s.chg === this.status.chg && s.wifi === this.status.wifi && s.bgStable === this.status.bgStable) return;
    this.status = { ...s };
    this.evaluate(true);
    this.poke();
  }

  /** Router running and not in sentinel: only then can this phone be in a group. */
  setActive(on: boolean): void {
    if (this.active === on) return;
    if (!on) this.farewell();
    this.active = on;
    if (!on) {
      this.beats.clear();
      this.lastSentTo.clear();
      this.evaluate();
      this.disarm();
    } else this.poke();
  }

  /** Leaving the group (setting off, sentinel, stop): say so now, so followers fall back at once, not after the timeout. */
  private farewell(): void {
    if (!this.usable || this.roleNow === 'off') return;
    const frame = encodeBeat(utf8(JSON.stringify({ s: null, h: null, pi: 0, f: [] })));
    for (const p of this.beatTargets()) if (this.h.sendFrame(p, frame)) this.stats.beatsOut++;
  }

  /** My presence interest changed: a member tells its hub now (the hub forwards presence fixes only on interest). */
  interestChanged(): void {
    if (this.following) this.sendBeats([this.following]);
  }

  private get usable(): boolean {
    return this.enabled && this.active;
  }

  /** Something may have changed the direct links: arm the tick if a capable peer is connected. */
  poke(): void {
    if (!this.usable || this.timer !== null) return;
    if (this.beatTargets().length === 0) return;
    this.tick();
  }

  /** Any direct message from a peer: it is alive (no beat needed while traffic flows). */
  heard(peer: string): void {
    const b = this.beats.get(peer);
    if (b) b.at = this.h.clock.now();
  }

  /** Any direct message to a peer: no beat needed to it for `beatMs`. */
  sent(peer: string): void {
    if (this.usable && this.lastSentTo.size < HUB.maxGroup * 4) this.lastSentTo.set(peer, this.h.clock.now());
    else if (this.usable && this.lastSentTo.has(peer)) this.lastSentTo.set(peer, this.h.clock.now());
  }

  private disarm(): void {
    if (this.timer !== null) this.h.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private tick(): void {
    this.disarm();
    if (!this.usable) return;
    this.prune();
    this.evaluate();
    const peers = this.beatTargets();
    if (peers.length === 0 && this.roleNow === 'off') return;
    this.sendBeats(peers, false);
    this.timer = this.h.clock.setTimeout(() => {
      this.timer = null;
      this.tick();
    }, HUB.tickMs);
  }

  /** Capable linked peers (forming); a member beats only its hub, a hub only the group it serves. */
  private beatTargets(): string[] {
    const all = this.h
      .connected()
      .filter((p) => this.h.isMember(p) && (this.h.capable(p) || this.beats.has(p)))
      .slice(0, HUB.maxGroup);
    if (this.roleNow === 'member' && this.hubId) return all.includes(this.hubId) ? [this.hubId] : [];
    return all;
  }

  /** `force`: to every target now (role / score / follower change); else only to peers nothing went to for `beatMs`. */
  private sendBeats(peers = this.beatTargets(), force = true): void {
    if (!this.usable || peers.length === 0) return;
    const now = this.h.clock.now();
    const links = this.h.connected().slice(0, HUB.maxGroup).sort();
    const linksKey = links.join(',');
    // Changed links go to every target now: the hub skips forwards on them, so a stale list would lose broadcasts.
    if (linksKey !== this.lastLinks) force = true;
    const due = force ? peers : peers.filter((p) => now - (this.lastSentTo.get(p) ?? -Infinity) >= HUB.beatMs);
    if (due.length === 0) return;
    const body: Record<string, unknown> = { s: hubScore(this.status), h: this.roleNow === 'hub' ? this.h.self : this.following, pi: this.h.presenceInterest() ? 1 : 0 };
    // Links only when they changed (or on a forced beat): receivers keep the last list.
    if (force || linksKey !== this.lastLinks) body.l = links;
    if (this.roleNow === 'hub') body.f = this.followerSet;
    const bytes = utf8(JSON.stringify(body));
    const frame = encodeBeat(bytes);
    let allOk = true;
    for (const p of due) {
      if (this.h.sendFrame(p, frame)) {
        this.stats.beatsOut++;
        this.lastSentTo.set(p, now);
      } else {
        allOk = false;
      }
    }
    if (allOk) this.lastLinks = linksKey;
  }

  private prune(): void {
    const now = this.h.clock.now();
    for (const [id, b] of this.beats) if (now - b.at > HUB.timeoutMs * 2 || !this.h.isMember(id)) this.beats.delete(id);
    const conn = new Set(this.h.connected());
    for (const id of this.lastSentTo.keys()) if (!conn.has(id)) this.lastSentTo.delete(id);
  }

  /** A beat from a directly linked member. */
  private onBeat(sender: string, payload: Uint8Array): void {
    if (!this.usable || !this.h.isMember(sender)) return;
    let b: { s?: unknown; h?: unknown; pi?: unknown; l?: unknown; f?: unknown };
    try {
      b = JSON.parse(fromUtf8(payload)) as typeof b;
    } catch {
      return;
    }
    if (!b || typeof b !== 'object') return;
    const prev = this.beats.get(sender);
    const wasPi = prev?.pi ?? false;
    if (!prev && this.beats.size >= HUB.maxGroup * 2) {
      let old: string | null = null;
      for (const [id, x] of this.beats) if (old === null || x.at < this.beats.get(old)!.at) old = id;
      if (old !== null) this.beats.delete(old);
    }
    const list = (x: unknown) => (Array.isArray(x) ? x.filter(isStr).slice(0, HUB.maxGroup) : null);
    const maxScore = HUB.wifiBonus + HUB.chargingBonus + HUB.bgBonus + 100;
    const rawScore = typeof b.s === 'number' && Number.isInteger(b.s) && b.s >= HUB.minBatteryPct && b.s <= maxScore ? b.s : null;
    this.beats.set(sender, {
      score: rawScore,
      hub: isStr(b.h) ? b.h : null,
      followers: list(b.f) ?? [],
      pi: b.pi === 1 || b.pi === true,
      links: list(b.l) ?? prev?.links ?? [],
      at: this.h.clock.now(),
    });
    this.evaluate();
    if (wasPi !== this.beats.get(sender)!.pi && this.followerSet.includes(sender)) this.h.interestChanged();
    this.poke();
  }

  /** Peers in the group right now: linked, members, heard from recently; the best `maxGroup` by score. */
  private group(): string[] {
    const now = this.h.clock.now();
    const conn = new Set(this.h.connected());
    return [...this.beats]
      .filter(([id, b]) => conn.has(id) && this.h.isMember(id) && now - b.at <= HUB.timeoutMs)
      .sort((a, b) => (b[1].score ?? -1) - (a[1].score ?? -1) || (a[0] < b[0] ? -1 : 1))
      .slice(0, HUB.maxGroup)
      .map(([id]) => id);
  }

  /** Recompute the role from the current view; tell the router when coverage or the follower set changed. */
  evaluate(statusChanged = false): void {
    const prevRole = this.roleNow;
    const prevHub = this.hubId;
    const prevFollowers = this.followerSet;
    const wasCovered = this.coveredNow;
    let role: HubRole = 'off';
    let hub: string | null = null;
    let followers: string[] = [];
    const group = this.usable ? this.group() : [];
    if (group.length) {
      const cands: HubCandidate[] = [
        { id: this.h.self, score: hubScore(this.status), claims: prevRole === 'hub' },
        ...group.map((id) => ({ id, score: this.beats.get(id)!.score, claims: this.beats.get(id)!.hub === id })),
      ];
      const w = electHub(cands);
      if (w === this.h.self) {
        role = 'hub';
        hub = this.h.self;
        followers = group.filter((id) => this.beats.get(id)!.hub === this.h.self).sort();
      } else if (w !== null && this.beats.get(w)?.hub === w) {
        // Follow only a phone that says it hubs: until then keep my own relays.
        role = 'member';
        hub = w;
      }
    }
    // My own subscription closes only once the hub lists me (its join replay then carries my inbox).
    const covered = role === 'member' && this.beats.get(hub!)!.followers.includes(this.h.self);
    if (covered) this.okAt = wasCovered && prevHub === hub ? Math.max(this.okAt, this.beats.get(hub!)!.at) : this.h.clock.now();
    if (wasCovered && (!covered || prevHub !== hub)) this.stats.fallbacks++;
    this.roleNow = role;
    this.hubId = hub;
    this.followerSet = followers;
    this.coveredNow = covered;
    const followersChanged = followers.length !== prevFollowers.length || followers.some((f, i) => f !== prevFollowers[i]);
    const swap = wasCovered && covered && prevHub !== hub;
    if (covered !== wasCovered || swap || followersChanged) {
      this.h.changed({ covered, wasCovered, okAtS: Math.floor(this.okAt / 1000), followersChanged });
    }
    // Changes go out at once (members switch or fall back within one link latency, not one beat period).
    if (role !== prevRole || hub !== prevHub || followersChanged || statusChanged) {
      // Left a hub (switched or fell back): tell it too, or it keeps carrying and forwarding my inbox.
      const targets = this.beatTargets();
      if (prevHub && prevHub !== hub && prevHub !== this.h.self && !targets.includes(prevHub) && this.h.connected().includes(prevHub)) targets.push(prevHub);
      this.sendBeats(targets);
    }
  }

  /** Member side: hand an outgoing event to the hub. False = not following or the link failed (publish it yourself). */
  uplink(ev: NostrEvent, env: Uint8Array, opts: { presenceTopic: boolean; copies: number; to: string | null }): boolean {
    const hub = this.following;
    if (!hub || env.length > HUB.maxEnvelopeBytes) return false;
    if (this.h.sendFrame(hub, encodeUp(ticketOf(ev, opts), env))) {
      this.stats.uplinks++;
      return true;
    }
    // Link gone: drop the hub now (the caller publishes this one itself).
    this.beats.delete(hub);
    this.evaluate();
    return false;
  }

  /** A raw hub frame from a directly linked member: an uplink to me as hub, or a downlink from my hub. */
  onFrame(sender: string, bytes: Uint8Array): void {
    if (!this.h.isMember(sender)) return;
    this.heard(sender);
    const f = decodeFrame(bytes);
    if (f && 'beat' in f) return this.onBeat(sender, f.beat);
    if (!f || f.env.length > HUB.maxEnvelopeBytes) {
      this.stats.rejected++;
      return;
    }
    // Downlinks only from a peer that says it hubs (a forged id from any member would hide the real event; my own
    // role may lag the hub's follower list by a beat, so not only the one I follow). Uplinks are checked in full below.
    if (!f.up && this.beats.get(sender)?.hub !== sender) {
      this.stats.rejected++;
      return;
    }
    if (f.up) {
      if (!this.usable || this.roleNow !== 'hub') return;
      void this.onUplink(sender, f.t, f.env);
    } else this.h.deliverDown(f.evId, f.env, f.historic);
  }

  private async onUplink(sender: string, t: UplinkTicket, env: Uint8Array): Promise<void> {
    // Only the member's own traffic: the envelope must open and be signed by the member who handed it over, and the
    // rebuilt event must carry that member's valid Nostr signature.
    const o = this.h.opened(env);
    const ev = o && o.sender === sender ? this.h.rebuild(sender, t, env) : null;
    if (!o || !ev) {
      this.stats.rejected++;
      return;
    }
    // Group peers first (no relay round trip), then the hub's own copy, then the relays.
    this.forward(ev, env, sender, false, true);
    this.h.deliverUp(ev, env, sender);
    const { first, rest } = this.h.relaysFor(o.kind, t.copies, t.presenceTopic && !t.to);
    let ok = first.length ? await this.h.publish(first, ev) : false;
    if (!ok && rest.length) ok = await this.h.publish(rest, ev);
    if (ok) this.stats.published++;
  }

  /**
   * Hub side: pass an envelope down, unchanged, to the followers it concerns. `origin`: its sender (never sent back
   * to it). `uplinked`: also skip broadcast copies to followers that list the origin as a direct link (they had it directly).
   */
  forward(ev: NostrEvent, env: Uint8Array, origin: string | null, historic: boolean, uplinked = false): void {
    const fs = this.followers();
    if (!fs.length) return;
    const t = this.h.topicOf(ev, fs);
    if (t === null) return;
    const targets = t === 'circle' ? fs : t === 'presence' ? fs.filter((x) => this.beats.get(x)?.pi === true) : fs.filter((x) => x === t);
    let frame: Uint8Array | null = null;
    for (const f of targets) {
      if (f === origin) continue;
      // Both sides list the link (a half-known drop must not lose the broadcast).
      if (uplinked && origin && t !== f && this.beats.get(f)?.links.includes(origin) && this.beats.get(origin)?.links.includes(f)) continue;
      frame ??= encodeDown(ev.id, env, historic);
      if (this.h.sendFrame(f, frame)) this.stats.forwarded++;
    }
  }
}

