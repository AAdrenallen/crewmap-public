import { finalizeEvent, getEventHash, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import type { CircleState } from '../crypto/circle';
import { b64, hex, keyedHash, u32be, unb64, utf8 } from '../crypto/sodium';
import { PresenceLive } from './presenceLive';
import { KIND_DURABLE, KIND_EPHEMERAL, systemClock, type Clock, type NostrEvent, type NostrFilter, type RelayPool } from './types';

const DAY_MS = 86_400_000;
/** Sender clock skew (behind) the live circle subscription still accepts (D136 follow-up). */
export const LIVE_SKEW_S = 6 * 3600;

/** Longest a stored event waits for the rest of its relay's answer before it is handed on. */
export const STORED_HOLD_MS = 400;

export function dayIndex(t: number): number {
  return Math.floor(t / DAY_MS);
}

/**
 * Per-device, per-circle, per-day pseudonymous Nostr author key: relays can't link a device across days or circles.
 * Derived from the epoch key, so it also changes on every rotation.
 */
export function authorKey(st: CircleState, epoch: number, deviceId: string, day: number): Uint8Array {
  return authorPair(st, epoch, deviceId, day).sk;
}

function authorPair(st: CircleState, epoch: number, deviceId: string, day: number): { sk: Uint8Array; pk: string } {
  const key = st.epochKeys.get(epoch);
  if (!key) throw new Error('no epoch key');
  for (let ctr = 0; ctr < 8; ctr++) {
    const sk = keyedHash(key, 'nostr-author', utf8(deviceId), u32be(day), u32be(ctr));
    try {
      // Throws if not a valid secp256k1 scalar (probability ~2^-128).
      return { sk, pk: getPublicKey(sk) };
    } catch {
      continue;
    }
  }
  throw new Error('could not derive author key');
}

/**
 * Public author keys already worked out. One costs a secp256k1 multiplication in plain JS, and opening the presence
 * stream needs several per friend (days, previous epoch). Kept for the life of the process, and by the app on disk
 * (`entries` / `load`): the phone holds the epoch keys they come from anyway.
 */
export class AuthorKeys {
  private readonly m = new Map<string, string>();
  /** Something new since `entries()`. */
  dirty = false;

  of(st: CircleState, epoch: number, deviceId: string, day: number): string {
    const k = `${hex(keyedHash(st.epochKeys.get(epoch)!, 'author-cache')).slice(0, 16)}|${deviceId}|${day}`;
    let pk = this.m.get(k);
    if (!pk) {
      pk = authorPair(st, epoch, deviceId, day).pk;
      if (this.m.size >= AUTHOR_KEYS_MAX) this.m.delete(this.m.keys().next().value!);
      this.m.set(k, pk);
      this.dirty = true;
    }
    return pk;
  }

  /** Keys of days around `now` (the rest is never asked for again). */
  entries(now: number): [string, string][] {
    this.dirty = false;
    const day = dayIndex(now);
    return [...this.m].filter(([k]) => Math.abs(Number(k.slice(k.lastIndexOf('|') + 1)) - day) <= 2);
  }

  load(saved: unknown): void {
    if (!Array.isArray(saved)) return;
    for (const e of saved as unknown[]) if (Array.isArray(e) && typeof e[0] === 'string' && /^[0-9a-f]{64}$/.test(String(e[1])) && !this.m.has(e[0])) this.m.set(e[0], String(e[1]));
  }
}
const AUTHOR_KEYS_MAX = 1000;
/** Shared by every crew and router of this process. */
export const authorKeys = new AuthorKeys();

/**
 * What a relay hands us, before it is used. Our own kinds carry sealed payloads: whoever sent them is proven by the
 * envelope (or sealed box) inside, with libsodium. So only the id is checked here (it must be the hash of the content,
 * or a relay could make us skip the real event). Every other kind needs its Nostr signature, a slow pure-JS check.
 */
export function acceptEvent(ev: NostrEvent): boolean {
  if (ev.kind !== KIND_DURABLE && ev.kind !== KIND_EPHEMERAL) return verifyEvent(ev);
  try {
    return getEventHash(ev) === ev.id;
  } catch {
    return false;
  }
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

/**
 * D136 replay cursors. A re-subscribe used to replay every relay from the caller's `since` (last online − 10 min, or
 * an hour back): each relay re-sent everything already held in that overlap. Per relay we now keep the moment (our
 * clock) up to which its main subscription is known complete, and replay that relay only from there minus a margin.
 * "Known complete" = a live event (created after the subscription began, at least `settleMs` in) arrived on it: the
 * relay sends stored events before live ones on one ordered socket, so everything before was already received. A dead
 * or half-open socket stops advancing its cursor, so its gap is replayed in full. The caller's `since` stays a floor.
 */
export const REPLAY_CURSOR = {
  /** Margin under a cursor (s): covers small clock skew and publish delays; plus the largest lag learned from senders. */
  baseMarginS: 60,
  /** Never more than the old fixed overlap. */
  maxMarginS: 600,
  /** A live event this soon after subscribing may still be part of the stored burst (newest first): not proof yet. */
  settleMs: 10_000,
  /** A member whose clock runs further behind than this (or a late replay counted as live) turns narrowing off. */
  maxLagS: 600,
  /** A member's smallest lag is re-learned after this long, so a clock drifting behind is noticed. */
  lagWindowMs: 3_600_000,
};

/** Replay cursors and learned sender clock lag, kept by the app across router restarts (closed-radio wakes). */
export class ReplayCursors {
  /** Relay url → cursor (s, our clock) and the topics it is complete for. */
  readonly at = new Map<string, { s: number; topics: ReadonlySet<string> }>();
  /** A live skew REQ already went out once for this crew (D136 follow-up); later ones need a measured lag. */
  skewChecked = false;
  /** Member → smallest (our receive time − their send time) in the current hour, ms: how far behind their clock runs. */
  private readonly lag = new Map<string, { ms: number; at: number }>();

  /**
   * Margin (s) under a cursor: the base plus the worst lag of `members`, capped at the old fixed overlap. Infinity (=
   * no narrowing, the caller's window as before) while any member has no lag sample yet (never heard live) or its clock
   * ran more than `maxLagS` behind: nothing such a member sent that the old replay would have caught is skipped.
   */
  marginS(members: Iterable<string>): number {
    let behind = 0;
    for (const id of members) {
      const l = this.lag.get(id);
      if (!l) return Infinity;
      behind = Math.max(behind, l.ms);
    }
    if (behind > REPLAY_CURSOR.maxLagS * 1000) return Infinity;
    return Math.min(REPLAY_CURSOR.maxMarginS, REPLAY_CURSOR.baseMarginS + Math.ceil(Math.max(0, behind) / 1000));
  }

  /** Worst known lag (s) of `members`; null while any has no sample yet. */
  worstLagS(members: Iterable<string>): number | null {
    let behind = 0;
    for (const id of members) {
      const l = this.lag.get(id);
      if (!l) return null;
      behind = Math.max(behind, l.ms);
    }
    return Math.ceil(behind / 1000);
  }

  /** A live message from `sender`, sent at `sentAt` (their clock), received at `now` (ours). A clock that drifts further behind shows within the hour. */
  noteLag(sender: string, sentAt: number, now: number): void {
    const ms = now - sentAt;
    if (!Number.isFinite(ms)) return;
    const prev = this.lag.get(sender);
    if (!prev || ms < prev.ms || now - prev.at > REPLAY_CURSOR.lagWindowMs) this.lag.set(sender, { ms, at: now });
  }
}

/** What an opened envelope says about itself. */
export interface SealedInfo {
  kind: string;
  sender: string;
  sentAt: number;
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
    /** D136 replay cursors (the app keeps one per crew across router restarts). */
    readonly cursors = new ReplayCursors(),
    private readonly clock: () => number = () => Date.now(),
    private readonly timers: Pick<Clock, 'setTimeout' | 'clearTimeout'> = systemClock,
  ) {
    this.seen = seen;
  }

  /** Releases what the current main subscription still holds back (see `subscribe`). */
  private releaseStored: (drop?: boolean) => void = () => undefined;
  /** `drop`: the router is stopping and could not acknowledge anything: held events are forgotten, so the next replay brings them. */
  private closeMain(drop = false): void {
    for (const s of this.subs) s.close();
    this.subs = [];
    this.releaseStored(drop);
  }

  /** created_at of recently held event ids, so a duplicate copy from a slower relay still advances that relay's cursor. */
  private readonly createdOf = new Map<string, number>();
  private noteCreated(id: string, createdAt: number): void {
    if (this.createdOf.has(id)) return;
    this.createdOf.set(id, createdAt);
    if (this.createdOf.size > 4000) this.createdOf.delete(this.createdOf.keys().next().value!);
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

  /**
   * Publish to all relays with a 4 s per-relay cap and quorum-fast return (durable: 2 ACKs, ephemeral: 1 ACK, capped at
   * relays.length) so a single zombie public relay never stalls chat/presence/headless sync. Remaining relays finish in
   * the background.
   */
  async publish(relays: string[], ev: NostrEvent, quorum?: number): Promise<boolean> {
    if (relays.length === 0) return false;
    // Record our own event id first so relay echoes are dropped in alreadyHaveEvent before JSON.parse / Schnorr verify.
    this.markSeen(ev.id);
    this.noteCreated(ev.id, ev.created_at);
    const need = Math.max(1, Math.min(relays.length, quorum ?? (ev.kind === KIND_DURABLE ? 2 : 1)));
    const timers: ReturnType<typeof setTimeout>[] = [];
    const bounded = this.pool.publish(relays, ev).map((p) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      return Promise.race([
        p.then(() => true, () => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 4000);
          timers.push(timer);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    });
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let oks = 0;
      let remaining = bounded.length;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        for (const t of timers) clearTimeout(t);
        timers.length = 0;
        resolve(ok);
      };
      for (const p of bounded) {
        void p.then((ok) => {
          if (ok) {
            oks++;
            if (oks >= need) done(true);
          }
          remaining--;
          if (remaining === 0) done(oks > 0);
        });
      }
    });
  }

  /**
   * Subscribe to the circle topics for yesterday, today and tomorrow (clock skew around midnight), for the current and previous epoch (rotation grace),
   * plus our unicast topics. `sinceS` replays durable events we missed while offline.
   *
   * Relays answer with the newest stored event first. Many messages only make sense in the order they were sent (an
   * "all fine" after a check-in alert, a "close" after its "start"), so the stored part of an answer is held until that
   * relay says it is complete (EOSE), at most STORED_HOLD_MS, and handed on oldest first. (After a dropped socket the pool
   * repeats the request on its own; that answer still comes newest first.)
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
    this.closeMain();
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
    const kinds = [KIND_EPHEMERAL, KIND_DURABLE];
    const topicSet: ReadonlySet<string> = new Set(topics);
    const startMs = this.clock();
    const startS = Math.floor(startMs / 1000);
    const marginS = this.cursors.marginS([...st.members.keys()].filter((id) => id !== this.selfId && !st.removed.has(id)));
    // D136: a live event on `url` after the settle time proves that relay's stream complete up to now.
    const touch = (url: string, createdAt: number | undefined) => {
      if (createdAt === undefined || createdAt < startS) return;
      const t = this.clock();
      if (t - startMs < REPLAY_CURSOR.settleMs) return;
      this.cursors.at.set(url, { s: Math.floor(t / 1000), topics: topicSet });
    };
    const deliver = (e: NostrEvent) => {
      try {
        onEnvelope(unb64(e.content), e);
      } catch {
        // Not base64 / not ours: ignore.
      }
    };
    let held: NostrEvent[] = [];
    let timer: unknown = null;
    const release = (drop = false) => {
      if (timer !== null) this.timers.clearTimeout(timer);
      timer = null;
      const burst = held;
      held = [];
      if (drop) {
        for (const e of burst) this.seen.delete(e.id);
        return;
      }
      // Newest first as received: reversed, then sorted (stable), so events of one second keep their order too.
      for (const e of burst.reverse().sort((a, b) => a.created_at - b.created_at)) deliver(e);
    };
    this.releaseStored = release;
    const onevent = (url: string, answer: { complete: boolean }) => (e: NostrEvent) => {
      touch(url, e.created_at);
      this.noteCreated(e.id, e.created_at);
      if (this.markSeen(e.id)) return;
      if (answer.complete) return deliver(e);
      held.push(e);
      timer ??= this.timers.setTimeout(() => release(), STORED_HOLD_MS);
    };
    const params = (url: string, answer = { complete: false }) => ({
      oneose: () => {
        answer.complete = true;
        release();
      },
      alreadyHaveEvent: (id: string) => {
        if (!this.seen.has(id)) return false;
        touch(url, this.createdOf.get(id));
        return true;
      },
      onevent: onevent(url, answer),
    });
    // D136 follow-up: relays apply `since` to live events by the sender's created_at, so a sender whose clock runs
    // behind loses live events. Per main REQ, a second one with `limit: 0` (no stored events) ending just below its
    // `since` (disjoint: no duplicate download) takes live events stamped up to LIVE_SKEW_S in the past. Sent only where it
    // can matter (the ratchet counts every REQ frame): on the crew's first subscribe while a member's clock is not
    // yet measured, then only when a measured member lag exceeds that REQ's window.
    const lagS = this.cursors.worstLagS([...st.members.keys()].filter((id) => id !== this.selfId && !st.removed.has(id)));
    const cold = !this.cursors.skewChecked;
    this.cursors.skewChecked = true;
    const skew = (url: string, ts: string[], since: number) => {
      const from = startS - LIVE_SKEW_S;
      const needed = lagS === null ? cold : lagS > startS - since;
      if (needed && from < since) this.subs.push(this.pool.subscribe([url], { kinds, '#t': ts, since: from, until: since - 1, limit: 0 }, params(url)));
    };
    // Group relays by what they need: one REQ per relay as before, plus one for topics new since its cursor.
    const plain: string[] = [];
    for (const url of relays) {
      const c = Number.isFinite(marginS) ? this.cursors.at.get(url) : undefined;
      const held = c ? topics.filter((t) => c.topics.has(t)) : [];
      if (!c || held.length === 0) {
        plain.push(url);
        continue;
      }
      const fresh = topics.filter((t) => !c.topics.has(t));
      const since = Math.max(sinceS, c.s - marginS);
      this.subs.push(this.pool.subscribe([url], { kinds, '#t': held, since }, params(url)));
      skew(url, held, since);
      if (fresh.length) {
        this.subs.push(this.pool.subscribe([url], { kinds, '#t': fresh, since: sinceS }, params(url)));
        skew(url, fresh, sinceS);
      }
    }
    for (const url of plain) {
      this.subs.push(this.pool.subscribe([url], { kinds, '#t': topics, since: sinceS }, params(url)));
      skew(url, topics, sinceS);
    }
  }

  /**
   * Presence-topic interest: a live subscription from now (no history) plus, per friend, one small REQ for the newest
   * fix not already held (`since` = the held fix's second, else the presence TTL). `limit` 2 is the broadcast plus one
   * tier copy; a friend whose answer holds a tier copy may send more of them per fix (one per view), so ours may be
   * missing: only then the rest of that fix is asked for. Both filter on the friends' derived author keys, so our own echoes are never
   * downloaded. `historic` marks events from the per-friend fetch. `on` false (or no friends) closes it.
   */
  subscribePresence(
    relays: string[],
    st: CircleState,
    now: number,
    friends: { id: string; heldS?: number }[],
    on: boolean,
    fetchRelays: string[],
    /** Returns what was sealed inside; nothing when it does not open. */
    onEnvelope: (env: Uint8Array, ev: NostrEvent, historic: boolean) => SealedInfo | void,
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
    const authorsFor = (id: string, days: number[]) => epochs.flatMap((ep) => days.map((d) => authorKeys.of(st, ep, id, d)));
    const handler = (historic: boolean, tier: () => void = () => undefined) => (e: NostrEvent) => {
      if (this.markSeen(e.id)) return;
      try {
        const m = onEnvelope(unb64(e.content), e, historic);
        if (m?.kind === 'presence-tier') tier();
        return m;
      } catch {
        // Not base64 / not ours: ignore.
      }
    };
    const have = (id: string) => this.seen.has(id);
    if (live) {
      const keys = new Map(friends.map((f) => [f.id, authorsFor(f.id, liveDays)]));
      const topics = topicsFor(liveDays);
      this.live = new PresenceLive(this.pool, relays, friends.map((f) => f.id), {
        // Presence was stored before this topic existed: no build ever sends it as an ephemeral event.
        filterFor: (ids, since) => ({ kinds: [KIND_DURABLE], '#t': topics, authors: ids.flatMap((id) => keys.get(id) ?? []), since }),
        have,
        onevent: handler(false),
        marginS: () => this.cursors.marginS(friends.map((f) => f.id)),
        clock: this.clock,
        timers: this.timers,
      });
    }
    const fetch = (filter: NostrFilter, limit: number) => {
      let tiered = false;
      const box: { sub: { close(): void } | null; done: boolean } = { sub: null, done: false };
      const at = this.presenceSubs;
      box.sub = this.pool.subscribe(fetchRelays, { ...filter, limit }, {
        alreadyHaveEvent: have,
        onevent: handler(true, () => (tiered = true)),
        oneose: () => {
          if (box.done) return;
          box.done = true;
          box.sub?.close();
          // Not after this subscription was replaced or closed (closePresence swaps the list).
          if (tiered && limit === 2 && at === this.presenceSubs) fetch(filter, friends.length + 2);
        },
      });
      if (box.done) box.sub.close();
      else this.presenceSubs.push(box.sub);
    };
    for (const f of fetchRelays.length ? friends : []) {
      const sinceS = Math.max(nowS - LATEST_PRESENCE_LOOKBACK_S, f.heldS ? f.heldS + 1 : 0);
      if (sinceS >= nowS) continue;
      // Only the days from the held fix (or the lookback) on.
      const days = fetchDays.filter((d) => d >= dayIndex(sinceS * 1000) - 1);
      const filter: NostrFilter = { kinds: [KIND_DURABLE], '#t': topicsFor(days), authors: authorsFor(f.id, days), since: sinceS, until: nowS - 1 };
      fetch(filter, 2);
    }
  }

  private live: PresenceLive | null = null;

  closePresence(): void {
    this.live?.close();
    this.live = null;
    for (const s of this.presenceSubs) s.close();
    this.presenceSubs = [];
  }

  close(): void {
    this.closeMain(true);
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
    const pubkey = authorKeys.of(st, ep, sender, day);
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
