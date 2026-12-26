import { CircleAdmin, canonical, replay, type CircleOp, opHash, type CircleState } from './circle';
import { openFrom, sealTo } from './envelope';
import type { DeviceIdentity, PublicIdentity } from './identity';
import { verifyPublicIdentity } from './identity';
import { b64, bytesEqual, fromUtf8, hex, keyedHash, sodium, unb64, utf8 } from './sodium';

/** What the QR code / one-time link carries. Never sent to a server: links put it in the URL fragment. */
export interface InviteToken {
  v: 1;
  /** circle id */
  c: string;
  /** circle name (display only) */
  n: string;
  /** invite id */
  i: string;
  /** one-time secret */
  k: string;
  /** issuer device id, box pk, sign pk */
  o: string;
  b: string;
  s: string;
  /** expires at (epoch ms) */
  e: number;
  /** relay hints */
  r: string[];
  /** Hash of the crew's first op (D162): another log under the same id is not this crew. Absent in older invites. */
  g?: string;
}

/** Longest invite or code the app offers (7 days), plus a day of clock difference. */
const SHARE_MAX_MS = 8 * 86_400_000;

export interface PendingInvite {
  inviteId: string;
  secret: Uint8Array;
  expiresAt: number;
  used: boolean;
  /**
   * D137 crew-level invite: a per-invite box key pair. The link's `b` is its public half, so any inviter holding the
   * secret half (shared sealed to inviters only) can open join requests. Absent = pre-D137 invite sealed to the
   * issuing device, which only that device can answer.
   */
  boxPk?: Uint8Array;
  boxSk?: Uint8Array;
}

export const INVITE_TTL_MS = 24 * 3600_000;
const LINK_PREFIX = 'crewmap://join#';

export function createInvite(
  st: CircleState,
  issuer: DeviceIdentity,
  now: number,
  relays: string[],
  ttlMs = INVITE_TTL_MS,
): { token: InviteToken; pending: PendingInvite } {
  const s = sodium();
  const secret = s.randombytes_buf(32);
  const inviteId = b64(s.randombytes_buf(9));
  // D137: the request is sealed to a per-invite key, not the issuer's device key, so any inviter can answer. Old
  // joiners only ever read `b` as "seal to this", so the token shape is unchanged (v stays 1).
  const box = s.crypto_box_keypair();
  const token: InviteToken = {
    v: 1,
    c: st.circleId,
    n: st.name,
    i: inviteId,
    k: b64(secret),
    o: issuer.deviceId,
    b: b64(box.publicKey),
    s: b64(issuer.signPk),
    e: now + ttlMs,
    r: relays,
    g: opHash(st.ops[0]!),
  };
  return { token, pending: { inviteId, secret, expiresAt: now + ttlMs, used: false, boxPk: box.publicKey, boxSk: box.privateKey } };
}

/** D137: an inviter's pending invite, shared sealed to the crew's other inviters so any of them can answer a join. */
export interface InviteShare {
  circleId: string;
  inviteId: string;
  secret: string;
  boxPk: string;
  boxSk: string;
  expiresAt: number;
  /** Admin sanctions the sharer's log held (D162): a share from before one is void. Absent from older builds. */
  n?: number;
  /** Sharing device (must be owner/admin when received) and its signature over the rest. */
  by: string;
  sig: string;
}

const SHARE_DOMAIN = 'crewmap/invite-share/v1';

export function signInviteShare(st: CircleState, me: DeviceIdentity, p: PendingInvite): InviteShare | null {
  if (!p.boxPk || !p.boxSk) return null;
  const unsigned = { circleId: st.circleId, inviteId: p.inviteId, secret: b64(p.secret), boxPk: b64(p.boxPk), boxSk: b64(p.boxSk), expiresAt: p.expiresAt, n: st.sanctions, by: me.deviceId };
  const sig = b64(sodium().crypto_sign_detached(utf8(SHARE_DOMAIN + canonical(unsigned)), me.signSk));
  return { ...unsigned, sig };
}

/**
 * Receiver side: accept a share only from a current owner/admin of this crew, signed by it, unexpired, and only if
 * we can invite ourselves (a demoted or plain member never holds invite secrets). The box key pair must match.
 */
export function openInviteShare(st: CircleState, self: string, share: InviteShare, now: number): PendingInvite | null {
  const s = sodium();
  try {
    if (share.circleId !== st.circleId || share.expiresAt < now || share.expiresAt > now + SHARE_MAX_MS || share.by === self || (share.n ?? 0) < st.sanctions!) return null;
    const meRole = st.members.get(self)?.role;
    if (meRole !== 'owner' && meRole !== 'admin') return null;
    const sender = st.members.get(share.by);
    if (!sender || (sender.role !== 'owner' && sender.role !== 'admin')) return null;
    const { sig, ...unsigned } = share;
    if (!s.crypto_sign_verify_detached(unb64(sig), utf8(SHARE_DOMAIN + canonical(unsigned)), unb64(sender.signPk))) return null;
    const boxPk = unb64(share.boxPk);
    const boxSk = unb64(share.boxSk);
    // Pair check with the primitives react-native-libsodium has (no scalarmult): a probe sealed to pk opens with sk.
    const probe = s.randombytes_buf(16);
    if (!bytesEqual(s.crypto_box_seal_open(s.crypto_box_seal(probe, boxPk), boxPk, boxSk), probe)) return null;
    return { inviteId: share.inviteId, secret: unb64(share.secret), expiresAt: share.expiresAt, used: false, boxPk, boxSk };
  } catch {
    return null;
  }
}

export function encodeInvite(t: InviteToken): string {
  return LINK_PREFIX + b64(utf8(canonical(t)));
}

/**
 * Newer builds may add fields (ignored here) and bump `v`; the fields below are the stable core every version keeps,
 * so an invite from a newer or older build still opens. Tolerates surrounding whitespace.
 */
export function decodeInvite(raw: string): InviteToken {
  const link = raw.trim();
  const i = link.indexOf('#');
  if (!link.startsWith('crewmap://join') || i < 0) throw new Error('not a CrewMap invite');
  let t: InviteToken;
  try {
    t = JSON.parse(fromUtf8(unb64(link.slice(i + 1)))) as InviteToken;
  } catch {
    throw new Error('malformed invite');
  }
  if (typeof t.v !== 'number' || t.v < 1 || !t.c || !t.i || !t.k || !t.b || !t.s || typeof t.e !== 'number') throw new Error('malformed invite');
  if (!Array.isArray(t.r)) t.r = [];
  return t;
}

/** Nostr topics (tag values) for the join handshake, derived from the secret so only holders can find them. */
export function inviteTopics(secret: Uint8Array): { request: string; reply: string } {
  return {
    request: hex(keyedHash(secret, 'invite-request')).slice(0, 32),
    reply: hex(keyedHash(secret, 'invite-reply')).slice(0, 32),
  };
}

interface JoinRequestBody {
  inviteId: string;
  proof: string;
  member: PublicIdentity;
  name: string;
  sig: string;
}

/** Joiner → inviter, sealed to the link's `b` (the invite's own box key since D137, the issuer's device key before). */
export function buildJoinRequest(token: InviteToken, me: DeviceIdentity, name: string): Uint8Array {
  const s = sodium();
  const secret = unb64(token.k);
  const member: PublicIdentity = { deviceId: me.deviceId, signPk: b64(me.signPk), boxPk: b64(me.boxPk) };
  const unsigned = { inviteId: token.i, proof: b64(keyedHash(secret, 'join-proof', me.signPk)), member, name };
  const sig = b64(s.crypto_sign_detached(utf8(canonical(unsigned)), me.signSk));
  return sealTo(unb64(token.b), utf8(JSON.stringify({ ...unsigned, sig } satisfies JoinRequestBody)));
}

export class InviteError extends Error {}

/** Why an inviter refused a join (D137). Sent sealed so the joiner stops waiting; older joiners ignore it and time out as before. */
export type JoinRefusal = 'removed' | 'expired' | 'used';

/**
 * What an inviter does with a valid join request:
 * - `admit`: new member, `ops` to append, `reply` = the full log.
 * - `resend`: already a member (a retry after a lost reply, a second inviter answering, a reinstall that kept its
 *   identity): no ops, `reply` = the current full log. Idempotent.
 * - `refuse`: removed device / expired / spent invite: `reply` = a sealed refusal.
 */
export interface JoinAnswer {
  status: 'admit' | 'resend' | 'refuse';
  ops: CircleOp[];
  reply: Uint8Array;
  member: PublicIdentity;
  name: string;
  refusal?: JoinRefusal;
}

/**
 * Inviter side: validate a join request against a pending one-time invite and produce the membership ops plus the
 * sealed reply (the full op log, so the joiner can replay and open its epoch key). Throws InviteError only for
 * requests that are not for this invite or fail authentication; anything authentic gets an answer (D137: the old
 * code threw on "already a member" and a removed device, so the joiner waited 10 minutes for nothing).
 * `CircleAdmin.add` replays the result, so a signer who is not owner/admin can never produce an admit.
 */
export function acceptJoinRequest(st: CircleState, accepter: DeviceIdentity, pending: PendingInvite, wire: Uint8Array, now: number): JoinAnswer {
  const s = sodium();
  let body: JoinRequestBody;
  try {
    const plain = pending.boxPk && pending.boxSk ? s.crypto_box_seal_open(wire, pending.boxPk, pending.boxSk) : openFrom(accepter, wire);
    body = JSON.parse(fromUtf8(plain)) as JoinRequestBody;
  } catch {
    throw new InviteError('cannot open join request');
  }
  if (body.inviteId !== pending.inviteId) throw new InviteError('wrong invite');
  if (!verifyPublicIdentity(body.member)) throw new InviteError('bad identity');
  const signPk = unb64(body.member.signPk);
  if (!bytesEqual(unb64(body.proof), keyedHash(pending.secret, 'join-proof', signPk))) throw new InviteError('bad proof');
  const { sig, ...unsigned } = body;
  if (!s.crypto_sign_verify_detached(unb64(sig), utf8(canonical(unsigned)), signPk)) throw new InviteError('bad signature');
  const name = body.name.trim().slice(0, 40) || 'Friend';
  const memberBox = unb64(body.member.boxPk);
  const refuse = (refusal: JoinRefusal): JoinAnswer => ({
    status: 'refuse',
    ops: [],
    reply: sealTo(memberBox, utf8(JSON.stringify({ refused: refusal, c: st.circleId }))),
    member: body.member,
    name,
    refusal,
  });
  if (st.members.has(body.member.deviceId)) {
    return { status: 'resend', ops: [], reply: sealTo(memberBox, utf8(JSON.stringify(st.ops))), member: body.member, name };
  }
  // Every build rejects re-adding a removed device id in replay: a reinstall must come back with a fresh identity.
  if (st.removed.has(body.member.deviceId)) return refuse('removed');
  if (now > pending.expiresAt) return refuse('expired');
  if (pending.used) return refuse('used');
  const ops = new CircleAdmin(accepter).add(st, body.member, name, now, 'member', pending.inviteId);
  pending.used = true;
  const fullLog = [...st.ops, ...ops];
  const reply = sealTo(memberBox, utf8(JSON.stringify(fullLog)));
  return { status: 'admit', ops, reply, member: body.member, name };
}

/** Joiner side: open the reply and replay the log (verifies every op and opens our epoch key). Throws `refused: <why>` for a refusal. */
export function completeJoin(me: DeviceIdentity, token: InviteToken, reply: Uint8Array): CircleState {
  const parsed = JSON.parse(fromUtf8(openFrom(me, reply))) as CircleOp[] | { refused?: string; c?: string };
  if (!Array.isArray(parsed)) {
    if (parsed && typeof parsed.refused === 'string' && parsed.c === token.c) throw new InviteError(`refused: ${parsed.refused}`);
    throw new InviteError('not a reply');
  }
  const st = replay(parsed, me);
  if (st.circleId !== token.c || (token.g && opHash(st.ops[0]!) !== token.g)) throw new InviteError('reply is for another circle');
  const issuer = st.members.get(token.o);
  if (!issuer || issuer.signPk !== token.s) throw new InviteError('issuer mismatch');
  if (!st.members.has(me.deviceId) || !st.epochKeys.has(st.epoch) || st.lockedOut) throw new InviteError('not added');
  return st;
}
