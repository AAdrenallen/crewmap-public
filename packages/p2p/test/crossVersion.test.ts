import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CircleAdmin, mergeLogs, replay, type CircleOp } from '../src/crypto/circle';
import { open, seal } from '../src/crypto/envelope';
import { exportIdentity, generateIdentity, importIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { acceptJoinRequest, createInvite, decodeInvite, encodeInvite, inviteTopics, signInviteShare } from '../src/crypto/invite';
import { b64, fromUtf8, unb64, utf8 } from '../src/crypto/sodium';
import { publishSealedCounted, runJoin } from '../src/joinFlow';
import { absorbLog, Mailbox, mailboxTopic } from '../src/mailbox';
import { circleTopic } from '../src/transport/nostr';
import { subscribeSealed } from '../src/transport/inviteChannel';
import { KIND_DURABLE, KIND_EPHEMERAL } from '../src/transport/types';
import * as old from './eras/e1213/invite';
import * as oldCircle from './eras/e1213/circle';
import { Mailbox as OldMailbox } from './eras/e1213/mailbox';
import { Mailbox as OldestMailbox } from './eras/e1124/mailbox';
import { TestNet, tick } from './net';

/**
 * D137 cross-version contract. `eras/e1213` is the membership/invite/mailbox code frozen from 900e4f2 (2026-12-13, the
 * published iOS IPA; circle.ts and invite.ts are semantically unchanged since 2026-11-24), `eras/e1124` the mailbox
 * of 7f3f9e3 (2026-11-24). Current output must be accepted by the old code and old output by the current code.
 * `eras/fixtures-e1213.json` holds wire bytes produced by the old code (regenerate only with WRITE_ERA_FIXTURES=1).
 */
const FIXTURE = new URL('./eras/fixtures-e1213.json', import.meta.url);

interface EraFixture {
  ids: string[];
  log: CircleOp[];
  link: string;
  joinRequest: string;
  envelope: string;
  envelopeEpoch: number;
  circleTopicDay20000: string;
  mailboxTopicWeek3000: string;
}

function makeFixture(): EraFixture {
  const [o, a, b, j] = [generateIdentity(), generateIdentity(), generateIdentity(), generateIdentity()] as [DeviceIdentity, DeviceIdentity, DeviceIdentity, DeviceIdentity];
  const adm = new oldCircle.CircleAdmin(o);
  let log = adm.create('Era crew', 'Owner', 1_765_000_000_000);
  log = [...log, ...adm.add(oldCircle.replay(log, o), publicIdentity(a), 'Ana', 1_765_000_001_000)];
  log = [...log, ...adm.add(oldCircle.replay(log, o), publicIdentity(b), 'Ben', 1_765_000_002_000, 'admin')];
  log = [...log, ...adm.setRole(oldCircle.replay(log, o), a.deviceId, 'admin', 1_765_000_003_000)];
  log = [...log, ...new oldCircle.CircleAdmin(b).rename(oldCircle.replay(log, b), 'Era crew 2', 1_765_000_004_000)];
  log = [...log, ...adm.remove(oldCircle.replay(log, o), a.deviceId, 1_765_000_005_000)];
  log = [...log, ...adm.rotate(oldCircle.replay(log, o), 1_765_000_006_000)];
  const st = oldCircle.replay(log, o);
  const { token } = old.createInvite(st, o, Date.now(), ['wss://relay.example'], 100 * 365 * 86_400_000);
  const envelope = seal(st as never, o, 'chat', utf8('{"text":"hi"}'), 1_765_000_007_000);
  return {
    ids: [o, a, b, j].map(exportIdentity),
    log,
    link: old.encodeInvite(token),
    joinRequest: b64(old.buildJoinRequest(token, j, 'Joiner')),
    envelope: b64(envelope),
    envelopeEpoch: st.epoch,
    circleTopicDay20000: circleTopic(st as never, st.epoch, 20_000),
    mailboxTopicWeek3000: mailboxTopic(j.boxPk, 3000),
  };
}

if (process.env.WRITE_ERA_FIXTURES === '1' || !existsSync(FIXTURE)) writeFileSync(FIXTURE, `${JSON.stringify(makeFixture(), null, 1)}\n`);
const fx = JSON.parse(readFileSync(FIXTURE, 'utf8')) as EraFixture;

describe('D137 frozen 2026-12-13 wire fixtures → current code', () => {
  const [o, , , j] = fx.ids.map(importIdentity) as [DeviceIdentity, DeviceIdentity, DeviceIdentity, DeviceIdentity];

  it('the old log (create/add/admin add/role/admin rename/remove/epoch) replays', () => {
    const st = replay(fx.log, o);
    expect(st.name).toBe('Era crew 2');
    expect(st.members.size).toBe(2);
    expect(st.epochKeys.has(st.epoch)).toBe(true);
  });

  it('an old invite link decodes, and its join request (sealed to the issuer device key) is admitted by the current code', () => {
    const token = decodeInvite(fx.link);
    const st = replay(fx.log, o);
    // Pending as the old build stored it: no per-invite box key.
    const k = unb64(token.k);
    const res = acceptJoinRequest(st, o, { inviteId: token.i, secret: k, expiresAt: token.e, used: false }, unb64(fx.joinRequest), Date.now());
    expect(res.status).toBe('admit');
    expect(oldCircle.replay([...st.ops, ...res.ops], j).members.has(j.deviceId)).toBe(true);
  });

  it('old envelopes open, topics and kinds are unchanged', () => {
    const st = replay(fx.log, o);
    const m = open(st, unb64(fx.envelope));
    expect(m.kind).toBe('chat');
    expect(fromUtf8(m.payload)).toBe('{"text":"hi"}');
    expect(m.epoch).toBe(fx.envelopeEpoch);
    expect(circleTopic(st, st.epoch, 20_000)).toBe(fx.circleTopicDay20000);
    expect(mailboxTopic(j.boxPk, 3000)).toBe(fx.mailboxTopicWeek3000);
    expect([KIND_DURABLE, KIND_EPHEMERAL]).toEqual([1420, 21420]);
  });
});

describe('D137 current output → 2026-12-13 code', () => {
  function crewWithInviter() {
    const [o, inv, m] = [generateIdentity(), generateIdentity(), generateIdentity()];
    const adm = new CircleAdmin(o);
    let log = adm.create('C', 'O', 1);
    log = [...log, ...adm.add(replay(log, o), publicIdentity(inv), 'Inv', 2)];
    log = [...log, ...adm.add(replay(log, o), publicIdentity(m), 'Mem', 3)];
    log = [...log, ...adm.setRole(replay(log, o), inv.deviceId, 'admin', 4, 'invite')];
    return { o, inv, m, log };
  }

  it('old replay accepts promotions with the invite scope, inviter-signed adds, demotion, a self-leave and a two-inviter fork', () => {
    const { o, inv, m, log: base } = crewWithInviter();
    expect(oldCircle.replay(base, m).members.get(inv.deviceId)?.role).toBe('admin');
    const st = replay(base, o);
    const { token, pending } = createInvite(st, o, Date.now(), []);
    const j = generateIdentity();
    const req = old.buildJoinRequest(token, j, 'J');
    const byInv = acceptJoinRequest(replay(base, inv), inv, { ...pending }, req, Date.now());
    const byOwner = acceptJoinRequest(st, o, { ...pending }, req, Date.now());
    const la = [...base, ...byOwner.ops];
    const lb = [...base, ...byInv.ops];
    const merged = mergeLogs(la, lb);
    // Old and new builds pick the same branch of the fork.
    expect(oldCircle.mergeLogs(la, lb)).toBe(merged);
    expect(oldCircle.mergeLogs(lb, la)).toBe(merged);
    let log = merged;
    expect(oldCircle.replay(log, j).members.has(j.deviceId)).toBe(true);
    log = [...log, ...new CircleAdmin(o).setRole(replay(log, o), inv.deviceId, 'member', 9)];
    log = [...log, ...new CircleAdmin(o).setRole(replay(log, o), inv.deviceId, 'admin', 10, 'invite')];
    // Leaving inviter: only the remove op (CircleManager.leaveAsAdmin).
    log = [...log, new CircleAdmin(inv).remove(replay(log, inv), inv.deviceId, 11)[0]!];
    const oldSt = oldCircle.replay(log, m);
    expect(oldSt.members.has(inv.deviceId)).toBe(false);
    expect(replay(log, m).seq).toBe(oldSt.seq);
  });

  it('old joiner (12-13 build) joins through a current crew-level invite answered by a promoted inviter', async () => {
    const net = new TestNet();
    const { o, inv, log: base } = crewWithInviter();
    let log = base;
    const { token, pending } = createInvite(replay(log, o), o, Date.now(), []);
    const invPending = { ...pending };
    const pool = net.pool(inv.deviceId);
    subscribeSealed(pool, ['wss://t'], inviteTopics(pending.secret).request, 0, (sealed) => {
      const res = acceptJoinRequest(replay(log, inv), inv, invPending, sealed, Date.now());
      if (res.status === 'admit') log = [...log, ...res.ops];
      void publishSealedCounted(pool, ['wss://t'], inviteTopics(pending.secret).reply, res.reply, 3600);
    });
    // The old joiner: old decode, old buildJoinRequest, old completeJoin, plain publish/subscribe (its code path).
    const j = generateIdentity();
    const t = old.decodeInvite(encodeInvite(token));
    let joined = false;
    const jp = net.pool(j.deviceId);
    subscribeSealed(jp, ['wss://t'], old.inviteTopics(unb64(t.k)).reply, 0, (sealed) => {
      try {
        joined = old.completeJoin(j, t, sealed).members.has(j.deviceId);
      } catch {
        // old joiners ignore what they cannot read
      }
    });
    await publishSealedCounted(jp, ['wss://t'], old.inviteTopics(unb64(t.k)).request, old.buildJoinRequest(t, j, 'Old'), 3600);
    await tick();
    expect(joined).toBe(true);
  });

  it('old joiner ignores a refusal (keeps waiting as before, no crash)', () => {
    const { o, m, log } = crewWithInviter();
    const removed = [...log, ...new CircleAdmin(o).remove(replay(log, o), m.deviceId, 9)];
    const { token, pending } = createInvite(replay(removed, o), o, Date.now(), []);
    const res = acceptJoinRequest(replay(removed, o), o, pending, old.buildJoinRequest(token, m, 'Again'), Date.now());
    expect(res.status).toBe('refuse');
    expect(() => old.completeJoin(m, token, res.reply)).toThrow();
  });

  it('current joiner joins through an old (12-13) issuer', async () => {
    const net = new TestNet();
    const o = generateIdentity();
    let log = new oldCircle.CircleAdmin(o).create('Old crew', 'O', 1);
    const { token, pending } = old.createInvite(oldCircle.replay(log, o), o, Date.now(), []);
    const pool = net.pool(o.deviceId);
    subscribeSealed(pool, ['wss://t'], old.inviteTopics(pending.secret).request, 0, (sealed) => {
      try {
        const res = old.acceptJoinRequest(oldCircle.replay(log, o), o, pending, sealed, Date.now());
        log = [...log, ...res.ops];
        void publishSealedCounted(pool, ['wss://t'], old.inviteTopics(pending.secret).reply, res.reply, 3600);
      } catch {
        // old issuers drop what they refuse
      }
    });
    const j = generateIdentity();
    const st = await runJoin({ pool: net.pool(j.deviceId), relays: ['wss://t'], token: decodeInvite(old.encodeInvite(token)), me: j, name: 'New' });
    expect(st.members.has(j.deviceId)).toBe(true);
  });

  it('old mailboxes (11-24 and 12-13) read an invite share as an empty log: no throw, no change', async () => {
    const net = new TestNet();
    const { o, inv, log } = crewWithInviter();
    const st = replay(log, o);
    const share = signInviteShare(st, o, createInvite(st, o, Date.now(), []).pending)!;
    const seen: CircleOp[][] = [];
    const a = new OldMailbox(net.pool('a'), () => ['wss://t'], inv, (_c, ops) => seen.push(ops), () => undefined);
    a.start(Date.now(), 0);
    const sender = new Mailbox(net.pool('s'), () => ['wss://t'], o, () => undefined, () => undefined);
    await sender.shareInvite(publicIdentity(inv), share, Date.now());
    await tick();
    a.stop();
    const b = new OldestMailbox(net.pool('b'), () => ['wss://t'], inv, (_c, ops) => seen.push(ops), () => undefined);
    b.start(Date.now(), 0);
    await tick();
    expect(seen.length).toBeGreaterThan(0);
    for (const ops of seen) {
      expect(ops).toEqual([]);
      expect(absorbLog(log, ops, inv)).toBeNull();
    }
  });
});
