import { describe, expect, it } from 'vitest';
import { CircleAdmin, mergeLogs, replay, type CircleOp, type CircleState } from '../src/crypto/circle';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { acceptJoinRequest, buildJoinRequest, createInvite, decodeInvite, encodeInvite, inviteTopics, openInviteShare, signInviteShare, type InviteToken, type PendingInvite } from '../src/crypto/invite';
import { b64 } from '../src/crypto/sodium';
import { publishSealedCounted, runJoin, type JoinPhase } from '../src/joinFlow';
import { Mailbox } from '../src/mailbox';
import { subscribeSealed } from '../src/transport/inviteChannel';
import type { NostrEvent, RelayPool } from '../src/transport/types';
import { TestNet, tick } from './net';

/**
 * D137: the join loop. An inviter mirrors CircleManager.handleJoin: listen on the request topic, answer every
 * authentic request (admit / resend / refuse), publish the reply.
 */
function inviter(net: TestNet, me: DeviceIdentity, getSt: () => CircleState, setOps: (ops: CircleOp[]) => void, pending: PendingInvite) {
  const pool = net.pool(me.deviceId);
  return subscribeSealed(pool, ['wss://t'], inviteTopics(pending.secret).request, 0, (sealed) => {
    const st = getSt();
    let res;
    try {
      res = acceptJoinRequest(st, me, pending, sealed, Date.now());
    } catch {
      return;
    }
    if (res.status === 'admit') setOps([...st.ops, ...res.ops]);
    void publishSealedCounted(pool, ['wss://t'], inviteTopics(pending.secret).reply, res.reply, 86_400);
  });
}

function crew(n: number) {
  const owner = generateIdentity();
  const others = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(owner);
  let ops = admin.create('Crew', 'Owner', 1);
  others.forEach((o, i) => (ops = [...ops, ...admin.add(replay(ops, owner), publicIdentity(o), `M${i}`, 2 + i)]));
  return { owner, others, ops };
}

const join = (net: TestNet, me: DeviceIdentity, token: InviteToken, phases: JoinPhase[] = [], adopted?: () => CircleState | null) =>
  runJoin({ pool: net.pool(me.deviceId), relays: ['wss://t'], token, me, name: 'Joiner', onPhase: (p) => phases.push(p), adopted });

describe('D137 join loop root causes', () => {
  it('a reinstall that kept its identity (still a member) gets the log re-sent instead of silence', async () => {
    const net = new TestNet();
    const { owner, others, ops } = crew(1);
    let log = ops;
    const st = () => replay(log, owner);
    const { token, pending } = createInvite(st(), owner, Date.now(), []);
    const sub = inviter(net, owner, st, (o) => (log = o), pending);
    const joined = await join(net, others[0]!, decodeInvite(encodeInvite(token)));
    expect(joined.members.has(others[0]!.deviceId)).toBe(true);
    expect(log.length).toBe(ops.length); // no new ops
    sub.close();
  });

  it('a removed device gets a sealed refusal and stops waiting (was: 10 min spinner)', async () => {
    const net = new TestNet();
    const { owner, others, ops } = crew(1);
    let log = [...ops, ...new CircleAdmin(owner).remove(replay(ops, owner), others[0]!.deviceId, 9)];
    const st = () => replay(log, owner);
    const { token, pending } = createInvite(st(), owner, Date.now(), []);
    inviter(net, owner, st, (o) => (log = o), pending);
    const phases: JoinPhase[] = [];
    await expect(join(net, others[0]!, token, phases)).rejects.toThrow('refused: removed');
    expect(phases.some((p) => p.phase === 'refused')).toBe(true);
  });

  it('a spent invite answers a second joiner with a refusal, but the admitted joiner\'s retry gets the log again', async () => {
    const net = new TestNet();
    const { owner, ops } = crew(0);
    let log = ops;
    const st = () => replay(log, owner);
    const { token, pending } = createInvite(st(), owner, Date.now(), []);
    inviter(net, owner, st, (o) => (log = o), pending);
    const a = generateIdentity();
    expect((await join(net, a, token)).members.has(a.deviceId)).toBe(true);
    const again = await join(net, a, token);
    expect(again.members.has(a.deviceId)).toBe(true);
    await expect(join(net, generateIdentity(), token)).rejects.toThrow('refused: used');
  });

  it('issuer offline when the request is sent: answered once it comes online (request durable, replayed 24 h)', async () => {
    const net = new TestNet();
    const { owner, ops } = crew(0);
    let log = ops;
    const st = () => replay(log, owner);
    const { token, pending } = createInvite(st(), owner, Date.now(), []);
    const j = generateIdentity();
    const phases: JoinPhase[] = [];
    const p = join(net, j, token, phases);
    await tick();
    expect(phases.find((x) => x.phase === 'waiting')).toMatchObject({ ok: 1, total: 1 });
    inviter(net, owner, st, (o) => (log = o), pending);
    expect((await p).members.has(j.deviceId)).toBe(true);
    expect(phases.at(-1)?.phase).toBe('joined');
  });

  it('pre-D137 invite (sealed to the issuer device key) is still answered by its issuer', async () => {
    const net = new TestNet();
    const { owner, ops } = crew(0);
    let log = ops;
    const st = () => replay(log, owner);
    const { token, pending } = createInvite(st(), owner, Date.now(), []);
    const oldToken = { ...token, b: b64(owner.boxPk) };
    const oldPending: PendingInvite = { inviteId: pending.inviteId, secret: pending.secret, expiresAt: pending.expiresAt, used: false };
    inviter(net, owner, st, (o) => (log = o), oldPending);
    const j = generateIdentity();
    expect((await join(net, j, oldToken)).members.has(j.deviceId)).toBe(true);
  });

  it('mailbox adoption ends the wait', async () => {
    const net = new TestNet();
    const { owner, ops } = crew(0);
    const j = generateIdentity();
    const st = replay(ops, owner);
    const { token } = createInvite(st, owner, Date.now(), []);
    const withJ = [...ops, ...new CircleAdmin(owner).add(st, publicIdentity(j), 'J', 5)];
    const got = await join(net, j, token, [], () => replay(withJ, j));
    expect(got.members.has(j.deviceId)).toBe(true);
  });
});

/** A pool of 4 relays with scripted publish outcomes. */
function scriptedPool(outcomes: ('ok' | 'auth' | 'silent')[]): RelayPool {
  return {
    publish: (relays: string[], _ev: NostrEvent) =>
      relays.map((_, i) => {
        const o = outcomes[i] ?? 'ok';
        if (o === 'ok') return Promise.resolve('ok');
        if (o === 'auth') return Promise.reject(new Error('auth-required: we only accept events from registered users'));
        return new Promise<string>(() => undefined);
      }),
    subscribe: () => ({ close: () => undefined }),
  };
}

describe('D137 publish counting', () => {
  it('counts a NIP-42 AUTH refusal and a relay that never says OK as not accepted, without hanging', async () => {
    const relays = ['wss://a', 'wss://b', 'wss://c', 'wss://d'];
    const r = await publishSealedCounted(scriptedPool(['ok', 'auth', 'silent', 'ok']), relays, 'x', new Uint8Array(8), 60, Date.now(), 50);
    expect(r).toEqual({ ok: 2, total: 4 });
  });

  it('a pool that throws counts zero', async () => {
    const pool = { ...scriptedPool([]), publish: () => { throw new Error('closed'); } } as unknown as RelayPool;
    expect(await publishSealedCounted(pool, ['wss://a'], 'x', new Uint8Array(8), 60)).toEqual({ ok: 0, total: 1 });
  });
});

describe('D137 any inviter can accept', () => {
  function setup() {
    const net = new TestNet();
    const { owner, others, ops } = crew(2);
    const [inv, plain] = others as [DeviceIdentity, DeviceIdentity];
    let log = [...ops, ...new CircleAdmin(owner).setRole(replay(ops, owner), inv.deviceId, 'admin', 10, 'invite')];
    return { net, owner, inv, plain, get log() { return log; }, set log(v) { log = v; } };
  }

  it('owner offline: a promoted inviter, holding the shared invite, admits the joiner', async () => {
    const s = setup();
    const ownerSt = replay(s.log, s.owner);
    expect(ownerSt.members.get(s.inv.deviceId)).toMatchObject({ role: 'admin', scope: 'invite' });
    const { token, pending } = createInvite(ownerSt, s.owner, Date.now(), []);
    // Share over the device mailbox, then the owner goes offline.
    const shares: unknown[] = [];
    const invBox = new Mailbox(s.net.pool(s.inv.deviceId), () => ['wss://t'], s.inv, () => undefined, () => undefined, (_c, sh) => shares.push(sh));
    invBox.start(Date.now(), 0);
    const ownerBox = new Mailbox(s.net.pool(s.owner.deviceId), () => ['wss://t'], s.owner, () => undefined, () => undefined);
    await ownerBox.shareInvite(publicIdentity(s.inv), signInviteShare(ownerSt, s.owner, pending)!, Date.now());
    await tick();
    s.net.online.set(s.owner.deviceId, false);
    expect(shares).toHaveLength(1);
    const invPending = openInviteShare(replay(s.log, s.inv), s.inv.deviceId, shares[0] as never, Date.now())!;
    expect(invPending).not.toBeNull();
    inviter(s.net, s.inv, () => replay(s.log, s.inv), (o) => (s.log = o), invPending);
    const j = generateIdentity();
    const got = await join(s.net, j, token);
    expect(got.members.has(j.deviceId)).toBe(true);
    // The owner later accepts the inviter-signed log.
    expect(replay(s.log, s.owner).members.has(j.deviceId)).toBe(true);
  });

  it('a plain member never receives a usable share and cannot sign an admit', () => {
    const s = setup();
    const st = replay(s.log, s.owner);
    const { pending } = createInvite(st, s.owner, Date.now(), []);
    const share = signInviteShare(st, s.owner, pending)!;
    expect(openInviteShare(replay(s.log, s.plain), s.plain.deviceId, share, Date.now())).toBeNull();
    // Even with the secret, a member's add op is rejected by replay (every build).
    const j = generateIdentity();
    const req = buildJoinRequest(createInvite(st, s.owner, Date.now(), []).token, j, 'J');
    expect(() => acceptJoinRequest(replay(s.log, s.plain), s.plain, pending, req, Date.now())).toThrow();
    // A forged share signed by the plain member is refused by an inviter.
    const forged = signInviteShare(replay(s.log, s.plain), s.plain, pending)!;
    expect(openInviteShare(replay(s.log, s.inv), s.inv.deviceId, forged, Date.now())).toBeNull();
  });

  it('a removed or demoted inviter cannot admit', () => {
    const s = setup();
    const st = replay(s.log, s.owner);
    const { token, pending } = createInvite(st, s.owner, Date.now(), []);
    const removed = [...s.log, ...new CircleAdmin(s.owner).remove(st, s.inv.deviceId, 20)];
    const demoted = [...s.log, ...new CircleAdmin(s.owner).setRole(st, s.inv.deviceId, 'member', 20)];
    const j = generateIdentity();
    const req = buildJoinRequest(token, j, 'J');
    expect(() => acceptJoinRequest(replay(removed, s.inv), s.inv, { ...pending }, req, Date.now())).toThrow(/not a member/);
    expect(() => acceptJoinRequest(replay(demoted, s.inv), s.inv, { ...pending }, req, Date.now())).toThrow(/not an admin/);
    expect(openInviteShare(replay(demoted, s.inv), s.inv.deviceId, signInviteShare(st, s.owner, pending)!, Date.now())).toBeNull();
  });

  it('two inviters answering at once yield one member and one log everyone agrees on', () => {
    const s = setup();
    const st = replay(s.log, s.owner);
    const { token, pending } = createInvite(st, s.owner, Date.now(), []);
    const invPending = openInviteShare(replay(s.log, s.inv), s.inv.deviceId, signInviteShare(st, s.owner, pending)!, Date.now())!;
    const j = generateIdentity();
    const req = buildJoinRequest(token, j, 'J');
    const a = acceptJoinRequest(st, s.owner, pending, req, Date.now());
    const b = acceptJoinRequest(replay(s.log, s.inv), s.inv, invPending, req, Date.now() + 1);
    expect(a.status).toBe('admit');
    expect(b.status).toBe('admit');
    const la = [...s.log, ...a.ops];
    const lb = [...s.log, ...b.ops];
    const m1 = mergeLogs(la, lb);
    const m2 = mergeLogs(lb, la);
    expect(m1).toBe(m2 === lb ? lb : la);
    const merged = replay(m1, j);
    expect([...merged.members.keys()].filter((k) => k === j.deviceId)).toHaveLength(1);
    expect(merged.members.size).toBe(4);
    expect(merged.epochKeys.has(merged.epoch)).toBe(true);
  });
});
