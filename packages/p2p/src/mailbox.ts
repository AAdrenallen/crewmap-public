import { canonical, mergeLogs, opHash, replay, type CircleOp } from './crypto/circle';
import { openFrom, sealTo } from './crypto/envelope';
import type { DeviceIdentity } from './crypto/identity';
import type { InviteShare } from './crypto/invite';
import { fromUtf8, hex, sodium, u32be, unb64, utf8, concat } from './crypto/sodium';
import { publishSealed, subscribeSealedMany } from './transport/inviteChannel';
import type { RelayPool } from './transport/types';

/**
 * Per-device mailbox for membership logs (independent of epoch keys, so a member who was offline across rotations
 * still catches up). Topic = BLAKE2b(boxPk || week) → relays can't link weeks. Payloads are sealed to the device.
 */
const WEEK_MS = 7 * 86_400_000;
export const MAILBOX_TTL_S = 30 * 86_400;
/** Keep each relay event under ~40 KB. */
const CHUNK_BYTES = 30_000;

export function mailboxTopic(boxPk: Uint8Array, week: number): string {
  return hex(sodium().crypto_generichash(16, concat(utf8('crewmap/mailbox/v1'), boxPk, u32be(week))));
}

export const weekIndex = (t: number) => Math.floor(t / WEEK_MS);

type MailMsg =
  | { type: 'log'; circleId: string; ops: CircleOp[]; part: number; parts: number; batch: string }
  | { type: 'log-request'; circleId: string; from: string; fromSeq: number }
  /**
   * D137: a pending invite shared with another inviter. It also carries an empty log chunk (ops [], one part) because
   * older builds read every non-'log-request' message as a log chunk: to them it is an empty log, a no-op.
   */
  | { type: 'invite-share'; circleId: string; share: InviteShare; ops: CircleOp[]; part: 0; parts: 1; batch: string };

function chunkOps(ops: CircleOp[]): CircleOp[][] {
  const out: CircleOp[][] = [];
  let cur: CircleOp[] = [];
  let size = 0;
  for (const op of ops) {
    const s = canonical(op).length;
    if (cur.length > 0 && size + s > CHUNK_BYTES) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(op);
    size += s;
  }
  if (cur.length) out.push(cur);
  return out;
}

export class Mailbox {
  private sub: { close(): void } | null = null;
  private readonly partial = new Map<string, { parts: number; got: Map<number, CircleOp[]> }>();

  constructor(
    private readonly pool: RelayPool,
    private readonly relays: () => string[],
    private readonly me: DeviceIdentity,
    private readonly onLog: (circleId: string, ops: CircleOp[]) => void,
    private readonly onLogRequest: (circleId: string, from: string, fromSeq: number) => void,
    private readonly onInviteShare: (circleId: string, share: InviteShare) => void = () => undefined,
  ) {}

  /** Listen on this and the previous 4 weeks' topics in one combined subscription. */
  start(now: number, sinceS: number): void {
    this.sub?.close();
    const w = weekIndex(now);
    const topics = [0, 1, 2, 3, 4].map((d) => mailboxTopic(this.me.boxPk, w - d));
    this.sub = subscribeSealedMany(this.pool, this.relays(), topics, sinceS, (sealed) => {
      try {
        this.handle(JSON.parse(fromUtf8(openFrom(this.me, sealed))) as MailMsg);
      } catch {
        // not for us
      }
    });
  }

  stop(): void {
    this.sub?.close();
    this.sub = null;
  }

  /** Admin → member: send the log (or its tail) sealed to that member's box key. */
  async sendLog(to: { boxPk: string }, circleId: string, ops: CircleOp[], now: number): Promise<boolean> {
    const pk = unb64(to.boxPk);
    const chunks = chunkOps(ops);
    const batch = hex(sodium().randombytes_buf(8));
    const topic = mailboxTopic(pk, weekIndex(now));
    let ok = true;
    for (let i = 0; i < chunks.length; i++) {
      const msg: MailMsg = { type: 'log', circleId, ops: chunks[i]!, part: i, parts: chunks.length, batch };
      ok = (await publishSealed(this.pool, this.relays(), topic, sealTo(pk, utf8(JSON.stringify(msg))), MAILBOX_TTL_S, now)) && ok;
    }
    return ok;
  }

  /** Member → admin: "my log stops at fromSeq, send me the rest". */
  async requestLog(admin: { boxPk: string }, circleId: string, fromSeq: number, now: number): Promise<boolean> {
    const pk = unb64(admin.boxPk);
    const msg: MailMsg = { type: 'log-request', circleId, from: this.me.deviceId, fromSeq };
    return publishSealed(this.pool, this.relays(), mailboxTopic(pk, weekIndex(now)), sealTo(pk, utf8(JSON.stringify(msg))), 7 * 86_400, now);
  }

  /** D137 inviter → inviter: a pending invite (sealed to that device; signed inside, checked on receipt). */
  async shareInvite(to: { boxPk: string }, share: InviteShare, now: number): Promise<boolean> {
    const pk = unb64(to.boxPk);
    const msg: MailMsg = { type: 'invite-share', circleId: share.circleId, share, ops: [], part: 0, parts: 1, batch: hex(sodium().randombytes_buf(8)) };
    const ttlS = Math.max(60, Math.ceil((share.expiresAt - now) / 1000));
    return publishSealed(this.pool, this.relays(), mailboxTopic(pk, weekIndex(now)), sealTo(pk, utf8(JSON.stringify(msg))), ttlS, now);
  }

  private handle(m: MailMsg): void {
    if (m.type === 'invite-share') {
      if (m.share) this.onInviteShare(m.circleId, m.share);
      return;
    }
    if (m.type === 'log-request') {
      this.onLogRequest(m.circleId, m.from, m.fromSeq);
      return;
    }
    if (!Array.isArray(m.ops) || !Number.isInteger(m.parts) || m.parts < 1 || m.parts > 64 || !Number.isInteger(m.part) || m.part < 0 || m.part >= m.parts) {
      return;
    }
    let p = this.partial.get(m.batch);
    if (!p) {
      if (this.partial.size >= 16) {
        const oldest = this.partial.keys().next().value;
        if (oldest !== undefined) this.partial.delete(oldest);
      }
      p = { parts: m.parts, got: new Map<number, CircleOp[]>() };
    }
    if (p.parts !== m.parts) return;
    p.got.set(m.part, m.ops);
    this.partial.set(m.batch, p);
    if (p.got.size < p.parts) return;
    this.partial.delete(m.batch);
    const ops = [...p.got.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, o]) => o);
    this.onLog(m.circleId, ops);
  }
}

/** Join attempts by crew id. A mailed log may only bring in a crew this phone asked to join (`g`: its first op). */
export type JoinAsks = Record<string, { at: number; g?: string }>;
/** A little over the mailbox's 30 days, so a reply that was missed can still arrive. */
export const JOIN_ASK_MS = 35 * 86_400_000;

/** Records a join attempt and drops expired ones. */
export function noteJoinAsk(asks: JoinAsks, circleId: string, now: number, g?: string): JoinAsks {
  return { ...Object.fromEntries(Object.entries(asks).filter(([, a]) => now - a.at < JOIN_ASK_MS)), [circleId]: { at: now, g } };
}

/** Anyone who knows my box key can mail me a crew that lists me; joining it would share my location with them. */
export function askedToJoin(asks: JoinAsks, ops: readonly CircleOp[], now: number): boolean {
  const first = ops[0];
  const ask = first && asks[first.circleId];
  return !!ask && now - ask.at < JOIN_ASK_MS && (!ask.g || opHash(first) === ask.g);
}

/**
 * Merge a received (possibly partial) log into ours. Returns the new full log, or 'gap' if theirs starts after our
 * head (we need the missing range), or null if nothing changed / invalid.
 */
export function absorbLog(ours: CircleOp[], received: CircleOp[], me: DeviceIdentity): CircleOp[] | 'gap' | null {
  if (received.length === 0) return null;
  const first = received[0]!.seq;
  let candidate: CircleOp[];
  if (first === 0) candidate = received;
  else {
    if (first > ours.length) return 'gap';
    candidate = [...ours.slice(0, first), ...received];
  }
  try {
    const merged = ours.length === 0 ? (replay(candidate, me), candidate) : mergeLogs(ours, candidate, me);
    return merged === ours ? null : merged;
  } catch {
    return null;
  }
}
