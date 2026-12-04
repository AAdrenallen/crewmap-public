/**
 * Walkie-horn (D110): a short voice clip or a horn emote to the convoy / nearby crew. Pure payload validation, the
 * per-sender rate limit and the bounded play queue. Clips are ephemeral: never stored, relayed once at most.
 */

export const WALKIE = {
  /** Longest clip. */
  maxClipMs: 4000,
  /** Largest clip (decoded bytes): 4 s @ 32 kbps AAC mono ≈ 18 KB + container headroom. */
  maxClipBytes: 36_000,
  /** One clip per sender per this window. */
  minGapMs: 3000,
  /** Clips waiting to play (the rest are dropped). */
  queueMax: 2,
  /** Older than this on arrival: dropped. */
  staleMs: 20_000,
  /** Shown when a crewmate is this close (no convoy). */
  nearM: 500,
  /** A press shorter than this is a tap (horn emote). */
  tapMs: 350,
  /** Default emote for a quick tap. */
  defaultEmote: 'honkHonk',
  /** Relay gap per peer when no direct link (the router's live throttle). */
  relayGapMs: 3000,
} as const;

export interface WalkieOp {
  v: 1;
  op: 'walkie';
  id: string;
  from: string;
  /** Driver of the sender's car (the sender itself when solo). */
  carDriverId: string;
  kind: 'voice' | 'emote';
  emoteId?: string;
  audioB64?: string;
  t: number;
}

const idOk = (x: unknown, max = 128): x is string => typeof x === 'string' && x.length > 0 && x.length <= max;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decoded byte size of a standard base64 string. */
const b64Bytes = (s: string): number => Math.floor((s.length * 3) / 4) - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);

/** Validates a received walkie op; null when malformed, oversized or not from the envelope sender. */
export function parseWalkieOp(raw: unknown, sender: string): WalkieOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || o.op !== 'walkie' || !idOk(o.id, 64) || !idOk(o.from) || o.from !== sender || !idOk(o.carDriverId)) return null;
  if (typeof o.t !== 'number' || !Number.isFinite(o.t)) return null;
  const base = { v: 1 as const, op: 'walkie' as const, id: o.id, from: o.from, carDriverId: o.carDriverId, t: o.t };
  if (o.kind === 'emote') return idOk(o.emoteId, 40) ? { ...base, kind: 'emote', emoteId: o.emoteId } : null;
  if (o.kind !== 'voice') return null;
  if (o.audioB64 === undefined) return { ...base, kind: 'voice' };
  if (typeof o.audioB64 !== 'string' || o.audioB64.length === 0 || !B64.test(o.audioB64) || b64Bytes(o.audioB64) > WALKIE.maxClipBytes) return null;
  return { ...base, kind: 'voice', audioB64: o.audioB64 };
}

/** Too old to be worth playing (clock skew both ways counts). */
export const walkieStale = (op: Pick<WalkieOp, 't'>, now: number): boolean => Math.abs(now - op.t) > WALKIE.staleMs;

/** Per-sender limiter: at most one clip per `WALKIE.minGapMs`. */
export class WalkieLimiter {
  private readonly last = new Map<string, number>();
  allow(sender: string, now: number): boolean {
    const l = this.last.get(sender);
    if (l !== undefined && now - l < WALKIE.minGapMs) return false;
    this.last.set(sender, now);
    if (this.last.size > 64) for (const [k, v] of this.last) if (now - v > WALKIE.minGapMs) this.last.delete(k);
    return true;
  }
}

/** Bounded queue (playing + waiting ≤ `WALKIE.queueMax`); `push` returns false when full (dropped). */
export class WalkieQueue<T> {
  private readonly items: T[] = [];
  push(x: T): boolean {
    if (this.items.length >= WALKIE.queueMax) return false;
    this.items.push(x);
    return true;
  }
  /** The item at the head (playing). */
  peek(): T | undefined {
    return this.items[0];
  }
  /** Done with the head; returns the next one. */
  shift(): T | undefined {
    this.items.shift();
    return this.items[0];
  }
  get size(): number {
    return this.items.length;
  }
}
