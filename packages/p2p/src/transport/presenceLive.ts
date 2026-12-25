import type { Clock, NostrEvent, NostrFilter, RelayPool } from './types';

/** Tunables of the one-relay stream below (D153). */
export const PRESENCE_LIVE = {
  /** Fixes at most this far apart (s, sender's clock) are a stream: a crewmate driving while someone looks (5 s). */
  fastS: 7,
  /** Fast fixes in a row before the other relays' copies are dropped; doubled after each stream that broke early. */
  runs: 3,
  maxDoublings: 4,
  /** No fix for this long in a stream: ask the other relays. Below the ~10 s a cellular radio stays awake after traffic. */
  stallMs: 7_500,
  /** One fix can be several events (a broadcast plus sharing tiers): some of them missing this long is a stall too. */
  partMs: 2_000,
  /** A stream that lasted less than this broke early. */
  earlyMs: 60_000,
  /** Wait before splitting the subscription: streams that start together go in one step, and a 45 s wake window never pays for it. */
  regroupMs: 60_000,
  /** A relay that was down when a subscription belonged there is looked at again this often (a local check, no traffic). */
  retryMs: 30_000,
  /** ...but not for a friend who has been quiet this long. */
  retryForMs: 10 * 60_000,
  /** The old subscription stays open this long after the split, for what was already on its way. */
  overlapMs: 5_000,
  /** A fix stamped this much (s) before the newest one means the sender's clock was set back. */
  clockBackS: 60,
} as const;

interface Sub {
  close(): void;
}

interface Stream {
  /** created_at (s) of the newest fix (its first and last part), and when it (or the last action) happened on our clock. */
  first: number;
  last: number;
  at: number;
  /** Events seen of the newest fix, of the one before, and how many a whole one has. */
  parts: number;
  before: number;
  whole: number;
  run: number;
  solo: boolean;
  soloAt: number;
  early: number;
  /** Relays (index) that must serve this friend on their own after a stall, and the subscriptions there. */
  wanted: number[];
  extra: Map<number, Sub>;
}

/**
 * Live presence of a crew. Senders write every fix to two relays, so a phone listening on all of them downloads each
 * fix twice. This starts with one subscription on every relay. Once a friend's fixes stream in fast it is split: everyone
 * on the first relay, and on the others everyone except those friends. A missing fix shows within seconds in a stream,
 * and is then fetched from the other relays, which keep serving that friend until the stream runs again. Slow presence
 * keeps both copies: a lost one would go unnoticed.
 *
 * The pool repeats a subscription after a dropped socket, but forgets one opened while its relay was down. So nothing is
 * moved to a relay that is down: the split waits, and a stand-by subscription is opened when the relay is back.
 */
export class PresenceLive {
  private readonly streams = new Map<string, Stream>();
  private readonly grouped: Set<string>;
  private open = true;
  /** Every friend on the first relay, and the shared subscription on the others; before the split, `all` is both. */
  private all: Sub | null;
  private primary: Sub | null = null;
  private group: Sub | null = null;
  /** Last time the first relay delivered anything (a copy already held counts); unknown before the split. */
  private primaryAt = Infinity;
  /** Relays seen connected: one that never was (dead address) does not hold up the split. */
  private readonly seenUp = new Set<number>();
  private old: { sub: Sub; until: number } | null = null;
  private timer: unknown = null;
  private timerAt = Infinity;
  private regroupAt = Infinity;
  private retryAt = Infinity;

  constructor(
    private readonly pool: RelayPool,
    private readonly relays: readonly string[],
    private readonly ids: readonly string[],
    private readonly o: {
      filterFor: (ids: string[], sinceS: number) => NostrFilter;
      have: (id: string) => boolean;
      /** Hands the event on; who sealed it and when (their clock, ms), or nothing when it does not open. */
      onevent: (e: NostrEvent) => { sender: string; sentAt: number } | void;
      /** How far back (s) a new subscription must reach so that no friend's slow clock hides a fix; Infinity = unknown yet. */
      marginS: () => number;
      clock: () => number;
      timers: Pick<Clock, 'setTimeout' | 'clearTimeout'>;
    },
  ) {
    this.grouped = new Set(ids);
    this.all = this.listen(relays, o.filterFor([...ids], Math.floor(o.clock() / 1000)));
  }

  /** Friends heard on one relay only right now. */
  get solo(): string[] {
    return [...this.streams].filter(([, s]) => s.solo).map(([id]) => id);
  }

  close(): void {
    this.open = false;
    if (this.timer !== null) this.o.timers.clearTimeout(this.timer);
    this.timer = null;
    for (const x of [this.all, this.primary, this.group, this.old?.sub]) x?.close();
    this.all = this.primary = this.group = this.old = null;
    for (const s of this.streams.values()) this.dropExtra(s);
    this.streams.clear();
  }

  private listen(relays: readonly string[], filter: NostrFilter, first = false): Sub {
    return this.pool.subscribe([...relays], filter, {
      alreadyHaveEvent: (id) => {
        const had = this.o.have(id);
        if (had && first) this.primaryAt = this.o.clock();
        return had;
      },
      onevent: (e) => {
        if (first) this.primaryAt = this.o.clock();
        // Not every pool asks `alreadyHaveEvent` first: a second copy is not another part of the fix.
        if (this.o.have(e.id)) return;
        // Only what is sealed inside counts: a relay can put any author key and time on the outside.
        const m = this.o.onevent(e);
        if (m) this.note(m.sender, Math.floor(m.sentAt / 1000));
      },
    });
  }

  /** Socket state per relay; a pool that does not tell counts as connected. */
  private upNow(): (i: number) => boolean {
    const status = this.pool.listConnectionStatus?.();
    if (!status) return () => true;
    const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();
    const up = new Set([...status].filter(([, ok]) => ok).map(([u]) => norm(u)));
    const is = (i: number) => up.has(norm(this.relays[i]!));
    this.relays.forEach((_, i) => is(i) && this.seenUp.add(i));
    return is;
  }

  private note(id: string, t: number): void {
    if (!this.ids.includes(id) || this.relays.length < 2 || !this.open) return;
    const now = this.o.clock();
    let s = this.streams.get(id);
    if (!s) this.streams.set(id, (s = { first: -Infinity, last: -Infinity, at: now, parts: 0, before: 0, whole: 1, run: 0, solo: false, soloAt: 0, early: 0, wanted: [], extra: new Map() }));
    // Parts of one fix are stamped one by one, so they may straddle a second.
    if (t === s.last || t === s.last + 1 || (t === s.first && s.parts)) {
      s.parts++;
      s.last = Math.max(s.last, t);
      return;
    }
    // A late one; much older: their clock was set back, and this is their newest.
    if (t < s.last && s.last - t < PRESENCE_LIVE.clockBackS) return;
    // Two fixes in a row must agree: one early extra fix (a hard brake) right after another looks like a second part.
    const seen = Math.max(1, Math.min(s.before, s.parts));
    s.whole = s.solo ? Math.max(s.whole, seen) : seen;
    s.before = s.parts;
    s.run = t > s.last && t - s.last <= PRESENCE_LIVE.fastS ? s.run + 1 : 0;
    s.parts = 1;
    s.first = s.last = t;
    s.at = now;
    const need = PRESENCE_LIVE.runs * 2 ** Math.min(s.early, PRESENCE_LIVE.maxDoublings);
    // Only while the first relay is delivering: the fixes counted above may all have come from the others.
    if (!s.solo && s.run >= need && now - this.primaryAt <= PRESENCE_LIVE.stallMs) {
      s.solo = true;
      s.soloAt = now;
      this.dropExtra(s);
      if (this.grouped.has(id)) this.regroupAt = Math.min(this.regroupAt, now + PRESENCE_LIVE.regroupMs);
    }
    // Heard again after a long silence: look once more for the relays that were down.
    if (s.wanted.length > s.extra.size) this.retryAt = Math.min(this.retryAt, now);
    this.arm();
  }

  private dropExtra(s: Stream): void {
    for (const x of s.extra.values()) x.close();
    s.extra.clear();
    s.wanted = [];
  }

  /** When silence counts: a stream on one relay, or one just handed to the second relay, which may not have it either. */
  private due(s: Stream): number {
    if (s.solo) return s.at + (s.parts < s.whole ? PRESENCE_LIVE.partMs : PRESENCE_LIVE.stallMs);
    return s.wanted.length && s.wanted.length < this.relays.length - 1 ? s.at + PRESENCE_LIVE.stallMs : Infinity;
  }

  private arm(): void {
    let at = Math.min(this.regroupAt, this.retryAt, this.old?.until ?? Infinity);
    for (const s of this.streams.values()) at = Math.min(at, this.due(s));
    // A timer that fires early only re-arms: no clear/set per fix.
    if (at === Infinity || (this.timer !== null && this.timerAt <= at)) return;
    if (this.timer !== null) this.o.timers.clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = this.o.timers.setTimeout(() => this.check(), Math.max(0, at - this.o.clock()));
  }

  private check(): void {
    this.timer = null;
    this.timerAt = Infinity;
    if (!this.open) return;
    const now = this.o.clock();
    const up = this.upNow();
    this.retryAt = Infinity;
    if (this.old && now >= this.old.until) {
      this.old.sub.close();
      this.old = null;
    }
    for (const [id, s] of this.streams) {
      if (now >= this.due(s)) {
        const others = this.relays.slice(1).map((_, i) => i + 1);
        if (s.solo) {
          s.solo = false;
          s.early = now - s.soloAt < PRESENCE_LIVE.earlyMs ? s.early + 1 : 0;
          s.run = 0;
          // Still in the shared subscription (it leaves in batches): the other relays serve this friend already.
          if (!this.grouped.has(id)) s.wanted = others.slice(0, 1);
        } else s.wanted = others;
        s.at = now;
      }
      for (const i of s.wanted) {
        if (s.extra.has(i)) continue;
        // From the newest fix held (again, if parts of it are missing): brings what the first relay lost, stays for the next.
        if (up(i)) s.extra.set(i, this.listen([this.relays[i]!], this.o.filterFor([id], s.parts < s.whole ? s.first : s.last + 1)));
        else if (now - s.at < PRESENCE_LIVE.retryForMs) this.retryAt = now + PRESENCE_LIVE.retryMs;
      }
    }
    if (now >= this.regroupAt) this.regroup(now, up);
    this.arm();
  }

  private regroup(now: number, up: (i: number) => boolean): void {
    this.regroupAt = Infinity;
    const leaving = [...this.streams].filter(([id, s]) => s.solo && this.grouped.has(id)).map(([id]) => id);
    if (!leaving.length) return;
    const marginS = this.o.marginS();
    if (this.old || !Number.isFinite(marginS) || !up(0) || this.relays.some((_, i) => this.seenUp.has(i) && !up(i))) {
      this.regroupAt = now + PRESENCE_LIVE.regroupMs;
      return;
    }
    for (const id of leaving) this.grouped.delete(id);
    // Reaching back a little and overlapping with the old subscription: nothing falls between them, at the price of a few
    // copies once per split.
    const filter = (ids: Iterable<string>) => this.o.filterFor([...ids], Math.floor(now / 1000) - marginS);
    const old = this.all ?? this.group;
    if (this.all) {
      this.primaryAt = now;
      this.primary = this.listen(this.relays.slice(0, 1), filter(this.ids), true);
      this.all = null;
    }
    this.group = this.grouped.size ? this.listen(this.relays.slice(1), filter(this.grouped)) : null;
    if (old) this.old = { sub: old, until: now + PRESENCE_LIVE.overlapMs };
  }
}
