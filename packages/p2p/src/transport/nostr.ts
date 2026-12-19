import { finalizeEvent, getEventHash, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import type { CircleState } from '../crypto/circle';
import { b64, hex, keyedHash, u32be, unb64, utf8 } from '../crypto/sodium';
import { KIND_DURABLE, KIND_EPHEMERAL, type NostrEvent, type NostrFilter, type RelayPool } from './types';

const DAY_MS = 86_400_000;

export function dayIndex(t: number): number {
  return Math.floor(t / DAY_MS);
}

/**
 * Per-device, per-circle, per-day pseudonymous Nostr author key: relays can't link a device across days or circles.
 * Derived from the epoch key, so it also changes on every rotation.
 */
export function authorKey(st: CircleState, epoch: number, deviceId: string, day: number): Uint8Array {
  const key = st.epochKeys.get(epoch);
  if (!key) throw new Error('no epoch key');
  for (let ctr = 0; ctr < 8; ctr++) {
    const sk = keyedHash(key, 'nostr-author', utf8(deviceId), u32be(day), u32be(ctr));
    try {
      getPublicKey(sk); // throws if not a valid secp256k1 scalar (probability ~2^-128)
      return sk;
    } catch {
      continue;
    }
  }
  throw new Error('could not derive author key');
}

/** Circle broadcast topic for a day (only members can compute it). */
export function circleTopic(st: CircleState, epoch: number, day: number): string {
  return hex(keyedHash(st.epochKeys.get(epoch)!, 'topic', u32be(day))).slice(0, 32);
}

/**
 * Presence-only broadcast topic (cap `presenceTopic`): live fixes travel apart from the inbox traffic, so a phone that
 * is not showing the map skips them and a phone that opens it fetches only the latest fix per friend.
 */
export function presenceTopic(st: CircleState, epoch: number, day: number): string {
  return hex(keyedHash(st.epochKeys.get(epoch)!, 'presence-topic', u32be(day))).slice(0, 32);
}

/** How far back a catch-up fetch looks for a friend's latest fix (the presence TTL). */
export const LATEST_PRESENCE_LOOKBACK_S = 28_800;

/** Unicast hint for a recipient on a day. */
export function recipientTopic(st: CircleState, epoch: number, deviceId: string, day: number): string {
  return hex(keyedHash(st.epochKeys.get(epoch)!, 'to', utf8(deviceId), u32be(day))).slice(0, 32);
}

export interface PublishOptions {
  durable: boolean;
  /** For durable events: NIP-40 expiration, seconds from now. */
  ttlS: number;
  /** Unicast recipient device id. */
  to?: string;
  /** Broadcast on the presence topic instead of the circle topic (every member advertises `presenceTopic`). */
  presenceTopic?: boolean;
}

/**
 * Carries sealed envelopes over Nostr relays. Relays see: an ephemeral or regular kind, a random-looking author,
 * an opaque topic tag, an expiration, and base64 ciphertext. Nothing else.
 */
export class NostrCarrier {
  private subs: { close(): void }[] = [];
  private presenceSubs: { close(): void }[] = [];
  private readonly seen: Set<string>;
  private authorCache: { epoch: number; day: number; sk: Uint8Array } | null = null;
  private topicCache = new Map<string, string>();
  private topicCacheDay = -1;
  private topicCacheEpoch = -1;

  constructor(
    private readonly pool: RelayPool,
    private readonly selfId: string,
    seen = new Set<string>(),
  ) {
    this.seen = seen;
  }

  private cachedAuthor(st: CircleState, day: number): Uint8Array {
    if (this.authorCache && this.authorCache.epoch === st.epoch && this.authorCache.day === day) return this.authorCache.sk;
    const sk = authorKey(st, st.epoch, this.selfId, day);
    this.authorCache = { epoch: st.epoch, day, sk };
    return sk;
  }

  private cachedTopic(st: CircleState, day: number, to?: string, presence = false): string {
    if (this.topicCacheDay !== day || this.topicCacheEpoch !== st.epoch) {
      this.topicCache.clear();
      this.topicCacheDay = day;
      this.topicCacheEpoch = st.epoch;
    }
    const key = to ?? (presence ? ' presence' : '');
    let topic = this.topicCache.get(key);
    if (!topic) {
      topic = to ? recipientTopic(st, st.epoch, to, day) : presence ? presenceTopic(st, st.epoch, day) : circleTopic(st, st.epoch, day);
      this.topicCache.set(key, topic);
    }
    return topic;
  }

  buildEvent(st: CircleState, envelope: Uint8Array, now: number, opts: PublishOptions): NostrEvent {
    const day = dayIndex(now);
    const sk = this.cachedAuthor(st, day);
    const tags: string[][] = [['t', this.cachedTopic(st, day, opts.to, !opts.to && !!opts.presenceTopic)]];
    if (opts.durable) tags.push(['expiration', String(Math.floor(now / 1000) + opts.ttlS)]);
    return finalizeEvent(
      { kind: opts.durable ? KIND_DURABLE : KIND_EPHEMERAL, created_at: Math.floor(now / 1000), tags, content: b64(envelope) },
      sk,
    ) as NostrEvent;
  }

  /** Publish to all relays with a 4 s per-relay cap so a hung socket never stalls a background wake. */
  async publish(relays: string[], ev: NostrEvent): Promise<boolean> {
    if (relays.length === 0) return false;
    // Record our own event id first so relay echoes are dropped in alreadyHaveEvent before JSON.parse / Schnorr verify.
    this.markSeen(ev.id);
    const bounded = this.pool.publish(relays, ev).map((p) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      return Promise.race([
        p.then(() => true, () => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 4000);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    });
    const results = await Promise.all(bounded);
    return results.some(Boolean);
  }

  /**
   * Subscribe to the circle topics for yesterday, today and tomorrow (clock skew around midnight), for the current and previous epoch (rotation grace),
   * plus our unicast topics. `sinceS` replays durable events we missed while offline.
   */
  subscribe(
    relays: string[],
    st: CircleState,
    now: number,
    sinceS: number,
    onEnvelope: (env: Uint8Array, ev: NostrEvent) => void,
    /** D135 hub: also the unicast topics of these followers (their inbox comes down through this phone). */
    alsoFor: readonly string[] = [],
  ): void {
    for (const s of this.subs) s.close();
    this.subs = [];
    if (relays.length === 0) return;
    const day = dayIndex(now);
    const topics: string[] = [];
    for (const ep of [st.epoch, st.epoch - 1]) {
      if (!st.epochKeys.has(ep)) continue;
      for (const d of [day - 1, day, day + 1]) {
        topics.push(circleTopic(st, ep, d), recipientTopic(st, ep, this.selfId, d));
        for (const f of alsoFor) topics.push(recipientTopic(st, ep, f, d));
      }
    }
    const filter: NostrFilter = { kinds: [KIND_EPHEMERAL, KIND_DURABLE], '#t': topics, since: sinceS };
    this.subs.push(
      this.pool.subscribe(relays, filter, {
        alreadyHaveEvent: (id) => this.seen.has(id),
        onevent: (e) => {
          if (this.markSeen(e.id)) return;
          try {
            onEnvelope(unb64(e.content), e);
          } catch {
            // Not base64 / not ours: ignore.
          }
        },
      }),
    );
  }

  /**
   * Presence-topic interest: a live subscription from now (no history) plus, per friend, one small REQ for the newest
   * fix not already held (`since` = the held fix's second, else the presence TTL; `limit` covers the broadcast plus
   * every tier copy of one fix). Both filter on the friends' derived author keys, so our own echoes are never
   * downloaded. `historic` marks events from the per-friend fetch. `on` false (or no friends) closes it.
   */
  subscribePresence(
    relays: string[],
    st: CircleState,
    now: number,
    friends: { id: string; heldS?: number }[],
    on: boolean,
    fetchRelays: string[],
    onEnvelope: (env: Uint8Array, ev: NostrEvent, historic: boolean) => void,
    /** False (D135 member of a hub): no live stream, only the per-friend newest-fix fetch. */
    live = true,
  ): void {
    this.closePresence();
    if (!on || relays.length === 0 || friends.length === 0) return;
    const day = dayIndex(now);
    const nowS = Math.floor(now / 1000);
    const epochs = [st.epoch, st.epoch - 1].filter((ep) => st.epochKeys.has(ep));
    // Topics and author keys follow the sender's UTC day. Live stream: today, plus the neighbouring day within an hour of
    // midnight (skew grace; the router re-subscribes just after midnight). Fetch: every day the lookback window touches.
    const msInDay = now - day * DAY_MS;
    const tomorrow = msInDay > DAY_MS - 3_600_000 ? [day + 1] : [];
    const liveDays = [day, ...(msInDay < 3_600_000 ? [day - 1] : []), ...tomorrow];
    const firstFetchDay = dayIndex(now - LATEST_PRESENCE_LOOKBACK_S * 1000 - 3_600_000);
    const fetchDays = [...Array.from({ length: day - firstFetchDay + 1 }, (_, i) => firstFetchDay + i), ...tomorrow];
    const topicsFor = (days: number[]) => epochs.flatMap((ep) => days.map((d) => presenceTopic(st, ep, d)));
    const authorsFor = (id: string, days: number[]) => epochs.flatMap((ep) => days.map((d) => getPublicKey(authorKey(st, ep, id, d))));
    const handler = (historic: boolean) => (e: NostrEvent) => {
      if (this.markSeen(e.id)) return;
      try {
        onEnvelope(unb64(e.content), e, historic);
      } catch {
        // Not base64 / not ours: ignore.
      }
    };
    const have = (id: string) => this.seen.has(id);
    const liveFilter: NostrFilter = { kinds: [KIND_EPHEMERAL, KIND_DURABLE], '#t': topicsFor(liveDays), authors: friends.flatMap((f) => authorsFor(f.id, liveDays)), since: nowS };
    if (live) this.presenceSubs.push(this.pool.subscribe(relays, liveFilter, { alreadyHaveEvent: have, onevent: handler(false) }));
    const limit = friends.length + 2;
    for (const f of fetchRelays.length ? friends : []) {
      const sinceS = Math.max(nowS - LATEST_PRESENCE_LOOKBACK_S, f.heldS ?? 0);
      if (sinceS >= nowS) continue;
      // Only the days from the held fix (or the lookback) on.
      const days = fetchDays.filter((d) => d >= dayIndex(sinceS * 1000) - 1);
      const filter: NostrFilter = { kinds: [KIND_DURABLE], '#t': topicsFor(days), authors: authorsFor(f.id, days), since: sinceS, until: nowS - 1, limit };
      const box: { sub: { close(): void } | null; done: boolean } = { sub: null, done: false };
      box.sub = this.pool.subscribe(fetchRelays, filter, {
        alreadyHaveEvent: have,
        onevent: handler(true),
        oneose: () => {
          box.done = true;
          box.sub?.close();
        },
      });
      if (box.done) box.sub.close();
      else this.presenceSubs.push(box.sub);
    }
  }

  closePresence(): void {
    for (const s of this.presenceSubs) s.close();
    this.presenceSubs = [];
  }

  close(): void {
    for (const s of this.subs) s.close();
    this.subs = [];
    this.closePresence();
  }

  /**
   * D135: what an event's topic tag is to this circle: a unicast recipient among `peers` (or self), the presence topic,
   * the circle topic, or null (not ours). Cached per day / epoch / peer set.
   */
  classify(st: CircleState, ev: NostrEvent, now: number, peers: readonly string[]): string | 'presence' | 'circle' | null {
    const t = ev.tags.find((x) => x[0] === 't')?.[1];
    if (!t) return null;
    const day = dayIndex(now);
    const key = `${day}|${st.epoch}|${peers.join(',')}`;
    if (this.classKey !== key) {
      this.classKey = key;
      this.classMap = new Map();
      for (const ep of [st.epoch, st.epoch - 1]) {
        if (!st.epochKeys.has(ep)) continue;
        for (const d of [day - 1, day, day + 1]) {
          this.classMap.set(circleTopic(st, ep, d), 'circle');
          this.classMap.set(presenceTopic(st, ep, d), 'presence');
          for (const p of [this.selfId, ...peers]) this.classMap.set(recipientTopic(st, ep, p, d), p);
        }
      }
    }
    return this.classMap.get(t) ?? null;
  }

  /**
   * D135 hub: a member's event rebuilt from its uplink (its envelope, its signature, created_at / kind / expiration).
   * Byte-identical to what the member built with `buildEvent` (same author key, topic, tags, content); null unless the
   * member's signature verifies. Nothing is signed here.
   */
  rebuildEvent(
    st: CircleState,
    sender: string,
    envelope: Uint8Array,
    t: { createdAt: number; durable: boolean; expiration: number | null; presenceTopic: boolean; to: string | null; sig: string },
  ): NostrEvent | null {
    if (t.to !== null && !st.members.has(t.to)) return null;
    // Current epoch, then the previous one (a member that has not seen a rotation yet signs with its old author key).
    for (const ep of [st.epoch, st.epoch - 1]) {
      if (!st.epochKeys.has(ep)) continue;
      const ev = this.rebuildAt(st, ep, sender, envelope, t);
      if (ev) return ev;
    }
    return null;
  }

  private rebuildAt(
    st: CircleState,
    ep: number,
    sender: string,
    envelope: Uint8Array,
    t: { createdAt: number; durable: boolean; expiration: number | null; presenceTopic: boolean; to: string | null; sig: string },
  ): NostrEvent | null {
    const day = dayIndex(t.createdAt * 1000);
    const pkKey = `${sender}|${ep}|${day}`;
    let pubkey = this.pubkeyCache.get(pkKey);
    if (!pubkey) {
      pubkey = getPublicKey(authorKey(st, ep, sender, day));
      if (this.pubkeyCache.size >= 64) this.pubkeyCache.delete(this.pubkeyCache.keys().next().value!);
      this.pubkeyCache.set(pkKey, pubkey);
    }
    const topic = t.to ? recipientTopic(st, ep, t.to, day) : t.presenceTopic ? presenceTopic(st, ep, day) : circleTopic(st, ep, day);
    const tags: string[][] = [['t', topic]];
    if (t.expiration !== null) tags.push(['expiration', String(t.expiration)]);
    const base = { kind: t.durable ? KIND_DURABLE : KIND_EPHEMERAL, created_at: t.createdAt, tags, content: b64(envelope), pubkey };
    const ev = { ...base, id: getEventHash(base), sig: t.sig } as NostrEvent;
    try {
      return verifyEvent(ev) ? ev : null;
    } catch {
      return null;
    }
  }

  private readonly pubkeyCache = new Map<string, string>();

  private classKey = '';
  private classMap = new Map<string, string>();

  /** Record an event id as held (D135: a forward from the hub, so a later own subscription skips it). */
  noteSeen(id: string): void {
    this.markSeen(id);
  }

  private markSeen(id: string): boolean {
    if (this.seen.has(id)) return true;
    this.seen.add(id);
    if (this.seen.size > 5000) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return false;
  }
}
