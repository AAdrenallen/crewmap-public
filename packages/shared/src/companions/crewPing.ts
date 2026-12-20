/**
 * "Ping crew" (D139), pure. A sealed one-to-one op on the `where-ask` wire kind (like Ring), sent to every crewmate
 * of one crew: a short, high-priority "come look" notification, not the 20 s ring. Stateless on the wire: rate
 * limits on both ends, a freshness window (relays keep `where-ask` 30 min) and a clock-skew check.
 */
export const CREW_PING = {
  /** The sender may ping the same crew again after this. */
  sendGapMs: 30_000,
  /** The receiver drops a second ping from the same sender sooner than this (one alert per burst). */
  recvGapMs: 30_000,
  /** A ping older than this when it arrives (relay catch-up after a long sleep) is not alerted. */
  maxAgeMs: 10 * 60_000,
  /** A ping stamped further in the future than this is a bad clock or a forgery: dropped. */
  skewMs: 2 * 60_000,
} as const;

export interface CrewPingOp {
  v: 1;
  op: 'ping';
  id: string;
  t: number;
  /** Crew (circle id) the ping was sent in, so the receiver can name it. */
  c: string;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export function crewPingOp(id: string, crewId: string, now: number): CrewPingOp {
  return { v: 1, op: 'ping', id, t: now, c: crewId };
}

export function parseCrewPingOp(raw: unknown): CrewPingOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || o.op !== 'ping' || typeof o.id !== 'string' || o.id.length === 0 || o.id.length > 64 || !finite(o.t)) return null;
  if (typeof o.c !== 'string' || o.c.length === 0 || o.c.length > 128) return null;
  return { v: 1, op: 'ping', id: o.id, t: o.t, c: o.c };
}

export type CrewPingVerdict = 'alert' | 'drop';

/**
 * May a ping from this sender alert now? `last` = when the previous accepted ping from this sender alerted.
 * `muted` covers the per-crewmate mutes; `allowed` is the receiver's "Allow crew pings" setting.
 */
export function crewPingAccepted(op: CrewPingOp, last: number | null, now: number, opts: { muted: boolean; allowed: boolean }): CrewPingVerdict {
  if (opts.muted || !opts.allowed) return 'drop';
  if (now - op.t > CREW_PING.maxAgeMs || op.t - now > CREW_PING.skewMs) return 'drop';
  if (last !== null && now - last < CREW_PING.recvGapMs) return 'drop';
  return 'alert';
}

/** May I ping this crew again? `last` = when I last pinged it. Returns ms to wait (0 = now). */
export function crewPingWaitMs(last: number | null, now: number): number {
  if (last === null) return 0;
  return Math.max(0, CREW_PING.sendGapMs - (now - last));
}

/** Per-crewmate outcome of one ping, as the sender sees it. */
export type CrewPingPeerState = 'sending' | 'delivered' | 'waiting' | 'old' | 'unreachable';

export interface CrewPingSummary {
  total: number;
  delivered: number;
  /** Handed to a direct link or relay, not acked yet (the relay holds it; the phone may be asleep). */
  waiting: number;
  /** Known older build: got the data refresh only. */
  old: string[];
  /** No key, no crew can carry it, or every retry failed. */
  unreachable: string[];
}

export function summarizeCrewPing(peers: Readonly<Record<string, CrewPingPeerState>>): CrewPingSummary {
  const out: CrewPingSummary = { total: 0, delivered: 0, waiting: 0, old: [], unreachable: [] };
  for (const [id, st] of Object.entries(peers)) {
    out.total++;
    if (st === 'delivered') out.delivered++;
    else if (st === 'waiting' || st === 'sending') out.waiting++;
    else if (st === 'old') out.old.push(id);
    else out.unreachable.push(id);
  }
  return out;
}
