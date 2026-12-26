import type { DeviceIdentity, PublicIdentity } from './identity';
import { deviceIdOf, verifyPublicIdentity } from './identity';
import { b64, concat, sodium, unb64, utf8 } from './sodium';

export type Role = 'owner' | 'admin' | 'member';

export interface Member extends PublicIdentity {
  name: string;
  role: Role;
  joinedAt: number;
  /**
   * D137: an admin promoted only to invite. On the wire it is a plain 'admin' (every build since 2026-11-24 validates
   * admin-signed adds), so this narrows what this build's UI offers, never what replay accepts.
   */
  scope?: 'invite';
}

export type OpBody =
  | { type: 'create'; name: string; owner: PublicIdentity; ownerName: string }
  | { type: 'add'; member: PublicIdentity; name: string; role: 'admin' | 'member'; inviteId?: string }
  | { type: 'remove'; deviceId: string }
  | { type: 'role'; deviceId: string; role: 'admin' | 'member'; scope?: 'invite' }
  | { type: 'rename'; name: string }
  | { type: 'epoch'; epoch: number; sealed: Record<string, string> };

export interface CircleOp {
  circleId: string;
  seq: number;
  /** b64 BLAKE2b of the previous op's canonical bytes ('' for seq 0). */
  prev: string;
  at: number;
  by: string;
  body: OpBody;
  sig: string;
}

export interface CircleState {
  circleId: string;
  name: string;
  ownerId: string;
  members: Map<string, Member>;
  removed: Set<string>;
  epoch: number;
  /** Epoch keys this device could open (only populated when a `self` identity is given). */
  epochKeys: Map<number, Uint8Array>;
  seq: number;
  head: string;
  ops: CircleOp[];
  /** Times the owner removed or demoted an admin. A log with more of them wins a fork (mergeLogs). */
  sanctions?: number;
  /** The newest epoch key sealed to this device could not be opened (a modified app sealed it wrong). */
  lockedOut?: boolean;
}

/** Deterministic JSON (sorted keys) so signatures and hashes are stable across devices. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

const OP_DOMAIN = 'crewmap/op/v1';

function opBytes(op: Omit<CircleOp, 'sig'>): Uint8Array {
  return utf8(OP_DOMAIN + canonical(op));
}

export function opHash(op: CircleOp): string {
  return b64(sodium().crypto_generichash(32, utf8(canonical(op))));
}

export function signOp(unsigned: Omit<CircleOp, 'sig'>, signer: DeviceIdentity): CircleOp {
  const sig = sodium().crypto_sign_detached(opBytes(unsigned), signer.signSk);
  return { ...unsigned, sig: b64(sig) };
}

export class CircleError extends Error {}

function memberCanAdmin(st: CircleState, deviceId: string): boolean {
  const m = st.members.get(deviceId);
  return m !== undefined && (m.role === 'owner' || m.role === 'admin');
}

/**
 * Replays a membership log and returns the resulting state. Throws on any invalid op (bad signature, broken
 * hash chain, unauthorised signer). If `self` is given, epoch keys sealed to it are opened.
 */
export function replay(ops: CircleOp[], self?: DeviceIdentity): CircleState {
  const s = sodium();
  if (ops.length === 0) throw new CircleError('empty log');
  const first = ops[0]!;
  if (first.body.type !== 'create' || first.seq !== 0 || first.prev !== '') throw new CircleError('log must start with create');
  const st: CircleState = {
    circleId: first.circleId,
    name: '',
    ownerId: '',
    members: new Map(),
    removed: new Set(),
    epoch: -1,
    epochKeys: new Map(),
    seq: -1,
    head: '',
    ops: [],
    sanctions: 0,
    lockedOut: false,
  };
  for (const op of ops) {
    if (op.circleId !== st.circleId) throw new CircleError('circle id mismatch');
    if (op.seq !== st.seq + 1) throw new CircleError(`bad seq ${op.seq}`);
    if (op.prev !== st.head) throw new CircleError(`broken chain at ${op.seq}`);
    // A later "create" is signed by whoever it names, so it would hand the crew to anyone holding the log.
    if ((op.body.type === 'create') !== (op.seq === 0)) throw new CircleError('create only starts a log');
    // Resolve signer key: for create it's the embedded owner; otherwise a current member.
    let signerPk: Uint8Array;
    if (op.body.type === 'create') {
      if (!verifyPublicIdentity(op.body.owner) || op.body.owner.deviceId !== op.by) throw new CircleError('bad owner identity');
      signerPk = unb64(op.body.owner.signPk);
    } else {
      const m = st.members.get(op.by);
      if (!m) throw new CircleError(`signer ${op.by} is not a member`);
      if (!memberCanAdmin(st, op.by)) throw new CircleError(`signer ${op.by} is not an admin`);
      signerPk = unb64(m.signPk);
    }
    const { sig, ...unsigned } = op;
    if (!s.crypto_sign_verify_detached(unb64(sig), opBytes(unsigned), signerPk)) throw new CircleError(`bad signature at ${op.seq}`);

    const b = op.body;
    switch (b.type) {
      case 'create':
        st.name = b.name;
        st.ownerId = b.owner.deviceId;
        st.members.set(b.owner.deviceId, { ...b.owner, name: b.ownerName, role: 'owner', joinedAt: op.at });
        break;
      case 'add':
        if (!verifyPublicIdentity(b.member)) throw new CircleError('bad member identity');
        if (st.removed.has(b.member.deviceId)) throw new CircleError('removed device cannot be re-added');
        if (b.role !== 'admin' && b.role !== 'member') throw new CircleError('add: bad role');
        if (b.role === 'admin' && op.by !== st.ownerId) throw new CircleError('only the owner can add admins');
        // Someone already in the crew keeps their role, name and keys: a re-add could demote the owner or an admin,
        // or swap the box key (the device id only covers the signing key). No build emits one; it stays in the chain.
        if (st.members.has(b.member.deviceId)) break;
        // The device id does not cover the box key, but I know mine: a log that gives me another one is forged.
        if (self && b.member.deviceId === self.deviceId && b.member.boxPk !== b64(self.boxPk)) throw new CircleError('add: not my box key');
        st.members.set(b.member.deviceId, { ...b.member, name: b.name, role: b.role, joinedAt: op.at });
        break;
      case 'remove': {
        const target = st.members.get(b.deviceId);
        if (!target) throw new CircleError('remove: not a member');
        if (target.role === 'owner') throw new CircleError('cannot remove the owner');
        if (target.role === 'admin' && op.by !== st.ownerId && op.by !== b.deviceId) {
          throw new CircleError('only the owner can remove admins');
        }
        if (target.role === 'admin' && op.by === st.ownerId) st.sanctions!++;
        st.members.delete(b.deviceId);
        st.removed.add(b.deviceId);
        break;
      }
      case 'role':
        if (op.by !== st.ownerId) throw new CircleError('only the owner changes roles');
        if (!st.members.has(b.deviceId) || b.deviceId === st.ownerId) throw new CircleError('role: bad target');
        {
          const m = st.members.get(b.deviceId)!;
          if (m.role === 'admin' && b.role !== 'admin') st.sanctions!++;
          m.role = b.role;
          // D137: additive field; older builds ignore it and see a plain admin.
          if (b.role === 'admin' && b.scope === 'invite') m.scope = 'invite';
          else delete m.scope;
        }
        break;
      case 'rename':
        st.name = b.name;
        break;
      case 'epoch': {
        if (b.epoch !== st.epoch + 1) throw new CircleError('epoch must increase by one');
        // The key must be sealed to exactly the current members.
        const ids = Object.keys(b.sealed).sort();
        const mem = [...st.members.keys()].sort();
        if (ids.length !== mem.length || ids.some((id, i) => id !== mem[i])) throw new CircleError('epoch sealed set ≠ members');
        st.epoch = b.epoch;
        if (self && b.sealed[self.deviceId]) {
          try {
            const key = s.crypto_box_seal_open(unb64(b.sealed[self.deviceId]!), self.boxPk, self.boxSk);
            if (key.length !== 32) throw new CircleError('bad epoch key');
            st.epochKeys.set(b.epoch, key);
            st.lockedOut = false;
          } catch {
            // Refusing the log here would cut this phone (the owner too) off from the crew for good. A random key reads
            // and reveals nothing until the owner rotates.
            st.epochKeys.set(b.epoch, s.crypto_aead_xchacha20poly1305_ietf_keygen());
            st.lockedOut = true;
          }
        }
        break;
      }
    }
    // Membership changes must be followed by a new epoch before any content can be sent; enforced by
    // CircleAdmin, which always appends 'epoch' right after add/remove.
    st.seq = op.seq;
    st.head = opHash(op);
    st.ops.push(op);
  }
  return st;
}

/** Fresh epoch key sealed to every current member. */
function epochBody(st: CircleState): OpBody {
  const s = sodium();
  const key = s.crypto_aead_xchacha20poly1305_ietf_keygen();
  const sealed: Record<string, string> = {};
  for (const m of st.members.values()) sealed[m.deviceId] = b64(s.crypto_box_seal(key, unb64(m.boxPk)));
  return { type: 'epoch', epoch: st.epoch + 1, sealed };
}

/** Operations an owner/admin device performs on its circle. Each returns the new ops to broadcast. */
export class CircleAdmin {
  constructor(private readonly me: DeviceIdentity) {}

  create(name: string, myName: string, now: number): CircleOp[] {
    const circleId = b64(sodium().randombytes_buf(16));
    const createOp = signOp(
      {
        circleId,
        seq: 0,
        prev: '',
        at: now,
        by: this.me.deviceId,
        body: {
          type: 'create',
          name,
          owner: { deviceId: this.me.deviceId, signPk: b64(this.me.signPk), boxPk: b64(this.me.boxPk) },
          ownerName: myName,
        },
      },
      this.me,
    );
    const st = replay([createOp], this.me);
    return [createOp, this.append(st, epochBody(st), now)];
  }

  add(st: CircleState, member: PublicIdentity, name: string, now: number, role: 'admin' | 'member' = 'member', inviteId?: string): CircleOp[] {
    const body: OpBody = { type: 'add', member, name, role };
    if (inviteId) body.inviteId = inviteId;
    return this.withRotation(st, body, now);
  }

  remove(st: CircleState, deviceId: string, now: number): CircleOp[] {
    return this.withRotation(st, { type: 'remove', deviceId }, now);
  }

  setRole(st: CircleState, deviceId: string, role: 'admin' | 'member', now: number, scope?: 'invite'): CircleOp[] {
    const body: OpBody = { type: 'role', deviceId, role };
    if (role === 'admin' && scope) body.scope = scope;
    return [this.append(st, body, now)];
  }

  rename(st: CircleState, name: string, now: number): CircleOp[] {
    return [this.append(st, { type: 'rename', name }, now)];
  }

  /** Scheduled rotation (weekly) without membership change. */
  rotate(st: CircleState, now: number): CircleOp[] {
    return [this.append(st, epochBody(st), now)];
  }

  private withRotation(st: CircleState, body: OpBody, now: number): CircleOp[] {
    const op1 = this.append(st, body, now);
    const st2 = replay([...st.ops, op1], this.me);
    const op2 = this.append(st2, epochBody(st2), now);
    return [op1, op2];
  }

  private append(st: CircleState, body: OpBody, now: number): CircleOp {
    return signOp({ circleId: st.circleId, seq: st.seq + 1, prev: st.head, at: now, by: this.me.deviceId, body }, this.me);
  }
}

/**
 * Merge an incoming log with ours. Logs are linear; the longer valid log that extends ours wins. On a fork, the branch
 * in which the owner removed or demoted more admins wins, so a sanctioned admin cannot undo it by forking, however
 * early. Otherwise (two admins appended concurrently) a branch that gives a crewmate another box key than ours is
 * refused (only a forged re-admission does that), and else the branch whose first divergent op has the lower hash wins.
 * Every device picks the same one, and the losing admin re-issues its change. A log with another first op is another
 * crew under our id and is ignored.
 */
export function mergeLogs(ours: CircleOp[], theirs: CircleOp[], self?: DeviceIdentity): CircleOp[] {
  let i = 0;
  while (i < ours.length && i < theirs.length && opHash(ours[i]!) === opHash(theirs[i]!)) i++;
  if (i === theirs.length) return ours;
  if (i === ours.length) {
    replay(theirs, self);
    return theirs;
  }
  const b = replay(theirs, self);
  if (i === 0) return ours;
  const a = replay(ours);
  if (b.sanctions !== a.sanctions) return b.sanctions! > a.sanctions! ? theirs : ours;
  if ([...b.members.values()].some((m) => (a.members.get(m.deviceId)?.boxPk ?? m.boxPk) !== m.boxPk)) return ours;
  return opHash(theirs[i]!) < opHash(ours[i]!) ? theirs : ours;
}

/** Our log beat a received fork on sanctions: whoever sent it is still on the losing branch and needs ours. */
export function outranks(ours: CircleOp[], received: CircleOp[]): boolean {
  try {
    // `received` may be a tail: complete it with our own start, as absorbLog does.
    const theirs = [...ours.slice(0, received[0]!.seq), ...received];
    if (theirs.every((o, i) => ours[i] && opHash(o) === opHash(ours[i]!))) return false;
    const a = replay(ours);
    const b = replay(theirs);
    return a.circleId === b.circleId && a.sanctions! > b.sanctions!;
  } catch {
    return false;
  }
}

/** Box keys by device id, as first seen in this crew. A device never changes its box key, and the id does not cover it. */
export type BoxPins = Record<string, string>;
export function keepsBoxKeys(pins: BoxPins, st: CircleState): boolean {
  return [...st.members.values()].every((m) => (pins[m.deviceId] ?? m.boxPk) === m.boxPk);
}
/** The pins after adopting `st`; `replace` when the owner's sanction overrules what was seen first. */
export function pinBoxKeys(pins: BoxPins, st: CircleState, replace = false): BoxPins {
  const now = Object.fromEntries([...st.members.values()].map((m) => [m.deviceId, m.boxPk]));
  return replace ? { ...pins, ...now } : { ...now, ...pins };
}

/** Someone left on their own (an admin signs only the removal, never the key change): they still hold the current key. */
export function needsRekey(ops: readonly CircleOp[]): boolean {
  // A re-add (see replay) comes with an epoch a modified app sealed: rotate unless the owner has done so since.
  const owner = ops[0]?.by;
  const seen = new Set([owner]);
  let tampered = false;
  for (const { by, body } of ops) {
    if (body.type === 'add') {
      if (seen.has(body.member.deviceId)) tampered = true;
      seen.add(body.member.deviceId);
    } else if (body.type === 'epoch' && by === owner) tampered = false;
  }
  if (tampered) return true;
  const last = [...ops].reverse().find((o) => o.body.type === 'epoch' || o.body.type === 'remove');
  return last?.body.type === 'remove';
}

/**
 * After `mergeLogs` picked the other branch of a fork: my own changes (for the owner, also anyone's removals) that are only in the branch we dropped, signed
 * again on top of `merged` (new ops to append, possibly none). Without this a removal that raced another admin's change
 * was silently undone, and a crewmate admitted at the same moment lost. Only what still held in `ours` is repeated (not
 * someone added and removed again since), and an invite the other branch already used admits nobody else.
 */
export function reissueLost(ours: CircleOp[], merged: CircleOp[], me: DeviceIdentity, now: number): CircleOp[] {
  let i = 0;
  while (i < ours.length && i < merged.length && opHash(ours[i]!) === opHash(merged[i]!)) i++;
  // The owner also repeats others' removals: whoever signed one may have lost their admin role in the same fork.
  // Not someone's own leave: they may have joined again on the branch that won, and a removed id can never come back.
  const own = replay(ours.slice(0, 1)).ownerId === me.deviceId;
  const lost = ours.slice(i).filter((o) => o.by === me.deviceId || (own && o.body.type === 'remove' && o.body.deviceId !== o.by));
  if (i === 0 || i === merged.length || lost.length === 0) return [];
  const admin = new CircleAdmin(me);
  let st = replay(merged, me);
  const had = replay(ours, me).members;
  const spent = new Set(merged.flatMap((o) => (o.body.type === 'add' && o.body.inviteId ? [o.body.inviteId] : [])));
  const renamed = merged.slice(i).some((o) => o.body.type === 'rename');
  // Lost to an owner's sanction: an admission I made may be the sanctioned admin's (through a shared invite), so it is
  // not signed again. Someone honest admitted in that window is invited again.
  const overruled = st.sanctions! > replay(ours).sanctions!;
  const out: CircleOp[] = [];
  for (const { body: b } of lost) {
    const my = st.members.get(me.deviceId)?.role;
    if (my !== 'owner' && my !== 'admin') break;
    const target = b.type === 'remove' || b.type === 'role' ? st.members.get(b.deviceId) : undefined;
    let ops: CircleOp[] = [];
    if (b.type === 'remove' && target && b.deviceId !== me.deviceId && (target.role === 'member' || (my === 'owner' && target.role === 'admin'))) ops = admin.remove(st, b.deviceId, now);
    else if (b.type === 'remove' && !target && !st.removed.has(b.deviceId) && b.deviceId !== me.deviceId) {
      // Whoever admitted them may not have seen the removal and repeat the admission: add and remove, so it is on record.
      const add = [...ours].reverse().find((o) => o.body.type === 'add' && o.body.member.deviceId === b.deviceId)?.body;
      if (add?.type === 'add') {
        // With its invite, so that stays used up.
        ops = admin.add(st, add.member, add.name, now, 'member', add.inviteId && !spent.has(add.inviteId) ? add.inviteId : undefined);
        ops = [...ops, ...admin.remove(replay([...st.ops, ...ops], me), b.deviceId, now)];
      }
    } else if (b.type === 'add' && !overruled && !st.members.has(b.member.deviceId) && !st.removed.has(b.member.deviceId) && had.has(b.member.deviceId) && !(b.inviteId && spent.has(b.inviteId)) && (b.role === 'member' || my === 'owner')) ops = admin.add(st, b.member, b.name, now, b.role, b.inviteId);
    else if (b.type === 'role' && my === 'owner' && target && target.role !== 'owner' && (target.role !== b.role || target.scope !== b.scope)) ops = admin.setRole(st, b.deviceId, b.role, now, b.scope);
    else if (b.type === 'rename' && !renamed && b.name !== st.name) ops = admin.rename(st, b.name, now);
    if (!ops.length) continue;
    out.push(...ops);
    st = replay([...st.ops, ...ops], me);
  }
  return out;
}

export { concat, deviceIdOf };
