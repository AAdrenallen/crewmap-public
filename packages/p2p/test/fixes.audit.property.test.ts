import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { acceptJoinRequest, buildJoinRequest, completeJoin, createInvite } from '../src/crypto/invite';
import { deriveJoinCodeCandidatesAsync, deriveJoinCodeForTtl, openJoinCode, sealJoinCode } from '../src/crypto/joinCode';
import { raceRelays } from '../src/outbox';
import { open, sealWithId } from '../src/crypto/envelope';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { utf8 } from '../src/crypto/sodium';
import { KINDS } from '../src/router';
import { WATCH_TTL_MS } from '../src/demand';
import { getPublicKey } from 'nostr-tools/pure';
import { acceptEvent, authorKey, AuthorKeys, NostrCarrier } from '../src/transport/nostr';
import { TestNet } from './net';
import type { NostrEvent, RelayPool } from '../src/transport/types';

/** Past bugs as properties (docs/BUG-PROPERTIES.md). Each names the commit that fixed it. */
const SEED = 20261221;
const T0 = 1_780_000_000_000;

afterEach(() => void vi.useRealTimers());

describe('join and invites', () => {
  it('BP1 (1f2b24d) every authentic join request is answered, whatever happened to the device or the invite: log, admission or a reason', () => {
    const owner = generateIdentity();
    const joiners = Array.from({ length: 3 }, () => generateIdentity());
    const act = fc.oneof(fc.record({ k: fc.constant('remove' as const), who: fc.nat(2) }), fc.record({ k: fc.constant('join' as const), who: fc.nat(2), invite: fc.nat(1), at: fc.integer({ min: 0, max: 48 }) }));
    fc.assert(
      fc.property(fc.array(act, { minLength: 1, maxLength: 8 }), (acts) => {
        const admin = new CircleAdmin(owner);
        let log: CircleOp[] = admin.create('Crew', 'O', T0);
        const invites = [0, 1].map(() => createInvite(replay(log, owner), owner, T0, []));
        for (const a of acts) {
          const me = joiners[a.who]!;
          const st = replay(log, owner);
          if (a.k === 'remove') {
            if (st.members.has(me.deviceId)) log = [...log, ...admin.remove(st, me.deviceId, T0)];
            continue;
          }
          const inv = invites[a.invite]!;
          const now = T0 + a.at * 3600_000;
          const wasMember = st.members.has(me.deviceId);
          const usable = !inv.pending.used && now <= inv.pending.expiresAt && !st.removed.has(me.deviceId);
          const res = acceptJoinRequest(st, owner, inv.pending, buildJoinRequest(inv.token, me, 'J'), now);
          log = [...log, ...res.ops];
          if (wasMember || usable) expect(completeJoin(me, inv.token, res.reply).members.has(me.deviceId)).toBe(true);
          else expect(() => completeJoin(me, inv.token, res.reply)).toThrow(/^refused: (removed|expired|used)$/);
          // An invite admits one person, once.
          expect(log.filter((o) => o.body.type === 'add' && o.body.inviteId === inv.token.i).length).toBeLessThanOrEqual(1);
        }
      }),
      { seed: SEED, numRuns: 40 },
    );
  }, 30_000);

  it('BP2 (055634f) a join code works from the moment it is shown until it expires, for every offered lifetime, with clocks up to 2 min apart', async () => {
    const cost = { ops: 1, mem: 8192 };
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(10 * 60_000, 3600_000, 86_400_000, 7 * 86_400_000), fc.integer({ min: 0, max: 14 * 86_400_000 }), fc.double({ min: 0, max: 1, noNaN: true }), fc.integer({ min: -110_000, max: 110_000 }), async (ttl, at, frac, skew) => {
        const now = T0 + at;
        const expires = now + ttl;
        const keys = deriveJoinCodeForTtl('ABC234', now, ttl, cost);
        const sealed = sealJoinCode(keys.key, 'link', expires);
        const there = Math.min(now + frac * ttl + skew, expires);
        const found = (await deriveJoinCodeCandidatesAsync('ABC234', there, cost)).filter((c) => c.topic === keys.topic);
        expect(found.map((c) => openJoinCode(c.key, sealed, there))).toEqual(['link']);
      }),
      { seed: SEED, numRuns: 40 },
    );
  }, 60_000);
});

describe('relays', () => {
  const ev = { id: 'x', pubkey: 'p', kind: 1, created_at: 1, tags: [], content: '', sig: '' } as unknown as NostrEvent;
  const spell = (u: string, how: number) => (how === 1 ? `${u}/` : how === 2 ? u.replace('relay', 'RELAY') : u);

  it('BP3 (a99145f) racing the relays closes only sockets that never answered and were not already open, however the pool spells the address', async () => {
    vi.useFakeTimers();
    await fc.assert(
      fc.asyncProperty(fc.array(fc.record({ was: fc.constantFrom(null, true, false), answers: fc.constantFrom('ok', 'no', 'hang'), how: fc.nat(2) }), { minLength: 1, maxLength: 4 }), async (rs) => {
        const urls = rs.map((_, i) => `wss://relay${i}.example`);
        const closed: string[] = [];
        const pool: RelayPool = {
          publish: () => rs.map((r) => (r.answers === 'ok' ? Promise.resolve('') : r.answers === 'no' ? Promise.reject(new Error('no')) : new Promise<string>(() => undefined))),
          subscribe: () => ({ close: () => undefined }),
          listConnectionStatus: () => new Map(rs.flatMap((r, i) => (r.was === null ? [] : [[spell(urls[i]!, r.how), r.was] as const]))),
          close: (u) => void closed.push(...u),
        };
        const done = raceRelays(pool, urls, ev, 1000);
        await vi.advanceTimersByTimeAsync(1001);
        expect(await done).toBe(rs.some((r) => r.answers === 'ok'));
        await vi.advanceTimersByTimeAsync(1);
        expect(closed.sort()).toEqual(urls.filter((_, i) => rs[i]!.answers !== 'ok' && rs[i]!.was !== true).sort());
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it('BP4 (900e4f2) publishing never takes longer than 4 s, and succeeds exactly when some relay accepted in that time', async () => {
    vi.useFakeTimers();
    const relay = fc.option(fc.record({ after: fc.integer({ min: 0, max: 9000 }), ok: fc.boolean() }), { nil: null });
    await fc.assert(
      fc.asyncProperty(fc.array(relay, { minLength: 1, maxLength: 4 }), async (rs) => {
        fc.pre(rs.every((r) => !r || Math.abs(r.after - 4000) > 5));
        const pool: RelayPool = {
          publish: () => rs.map((r) => new Promise<string>((res, rej) => void (r && setTimeout(() => (r.ok ? res('') : rej(new Error('no'))), r.after)))),
          subscribe: () => ({ close: () => undefined }),
        };
        let got: boolean | null = null;
        void new NostrCarrier(pool, 'me').publish(rs.map((_, i) => `wss://r${i}`), ev).then((x) => (got = x));
        await vi.advanceTimersByTimeAsync(4001);
        expect(got).toBe(rs.some((r) => r?.ok && r.after < 4000));
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it('BP5 (D151) opening the app finds a friend\'s newest fix however many sharing tiers they send, and downloads 2 copies when they use none', async () => {
    const ids = Array.from({ length: 6 }, () => generateIdentity());
    const admin = new CircleAdmin(ids[0]!);
    let log = admin.create('c', 'o', T0);
    for (const x of ids.slice(1)) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(x), 'm', T0)];
    const [sender, me] = [ids[0]!, ids[1]!];
    const st = replay(log, sender);
    const now = Date.now();
    await fc.assert(
      fc.asyncProperty(fc.nat(4), fc.integer({ min: 1, max: 5 }), async (tiers, fixes) => {
        const net = new TestNet();
        const out = new NostrCarrier(net.pool('s'), sender.deviceId);
        const newest: string[] = [];
        for (let i = 0; i < fixes; i++) {
          const at = now - (fixes - i) * 30_000;
          newest.length = 0;
          for (let k = 0; k <= tiers; k++) {
            const { id, wire } = sealWithId(st, sender, k ? 'presence-tier' : 'presence', utf8(`${i}/${k}`), at);
            newest.push(id);
            await out.publish(['wss://t'], out.buildEvent(st, wire, at, { durable: true, ttlS: 3600, presenceTopic: true }));
          }
        }
        const got: string[] = [];
        const mine = replay(log, me);
        let n = 0;
        new NostrCarrier(net.pool('me'), me.deviceId).subscribePresence(['wss://t'], mine, now, ids.filter((x) => x !== me).map((x) => ({ id: x.deviceId })), true, ['wss://t'], (env) => {
          n++;
          const m = open(mine, env);
          got.push(m.id);
          return m;
        });
        for (const id of newest) expect(got).toContain(id);
        if (!tiers) expect(n).toBe(Math.min(2, fixes));
      }),
      { seed: SEED, numRuns: 15 },
    );
  }, 30_000);

  it('BP6 (e6d7690) a hub rebuilds a member\'s event byte for byte, also when the hub already has the next key and the member does not', () => {
    const [hub, member] = [generateIdentity(), generateIdentity()];
    const admin = new CircleAdmin(hub);
    const first = admin.create('c', 'o', T0);
    const log = [...first, ...admin.add(replay(first, hub), publicIdentity(member), 'm', T0)];
    const rotated = [...log, ...admin.rotate(replay(log, hub), T0)];
    const pool = new TestNet().pool('x');
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), fc.uint8Array({ minLength: 1, maxLength: 200 }), (memberBehind, durable, unicast, presence, body) => {
        const mine = replay(memberBehind ? log : rotated, member);
        const { wire } = sealWithId(mine, member, 'chat', body, T0);
        const to = unicast ? hub.deviceId : undefined;
        const ev = new NostrCarrier(pool, member.deviceId).buildEvent(mine, wire, T0, { durable, ttlS: 60, to, presenceTopic: presence && !unicast });
        const exp = ev.tags.find((t) => t[0] === 'expiration')?.[1];
        const again = new NostrCarrier(pool, hub.deviceId).rebuildEvent(replay(rotated, hub), member.deviceId, wire, { createdAt: ev.created_at, durable, expiration: exp ? Number(exp) : null, presenceTopic: presence && !unicast, to: to ?? null, sig: ev.sig });
        const sorted = (x: object | null) => x && JSON.stringify(Object.entries(x).sort());
        expect(sorted(again)).toBe(sorted(ev));
      }),
      { seed: SEED, numRuns: 40 },
    );
  }, 30_000);

  it('BP7 (900e4f2) a "watching" claim is stored for as long as it counts, so a phone woken seconds later still gets it', () => {
    expect(KINDS.watch.durable).toBe(true);
    expect(KINDS.watch.ttlS * 1000).toBeGreaterThanOrEqual(WATCH_TTL_MS);
  });
});

describe('what a relay hands us (D155)', () => {
  const setup = () => {
    const o = generateIdentity();
    const st = replay(new CircleAdmin(o).create('c', 'o', T0), o);
    const build = (durable: boolean) => new NostrCarrier(new TestNet().pool('x'), o.deviceId).buildEvent(st, sealWithId(st, o, 'chat', utf8('x'), T0).wire, T0, { durable, ttlS: 60 });
    return { o, st, build };
  };

  it('any change to one of our events is refused (its id is its hash); a kind that is not ours still needs its signature', () => {
    const { build } = setup();
    for (const durable of [true, false]) {
      const ev = JSON.parse(JSON.stringify(build(durable))) as NostrEvent;
      expect(acceptEvent(ev)).toBe(true);
      fc.assert(
        fc.property(fc.constantFrom('id', 'pubkey', 'content', 'created_at', 'kind', 'tags'), fc.nat(1000), (k, n) => {
          const bad = JSON.parse(JSON.stringify(ev)) as Record<string, unknown>;
          if (k === 'created_at' || k === 'kind') bad[k] = (bad[k] as number) + n + 1;
          else if (k === 'tags') (bad.tags as string[][]).push(['x', String(n)]);
          else {
            const v = bad[k] as string;
            const i = n % v.length;
            bad[k] = v.slice(0, i) + (v[i] === '1' ? '2' : '1') + v.slice(i + 1);
          }
          expect(acceptEvent(bad as unknown as NostrEvent)).toBe(false);
        }),
        { seed: SEED, numRuns: 100 },
      );
      // The signature is not looked at for our kinds: the sealed envelope inside proves the sender.
      expect(acceptEvent({ ...ev, sig: '0'.repeat(128) })).toBe(true);
    }
  });

  it('remembered author keys equal the worked-out ones, also after a save, and an unreadable save is ignored', () => {
    const { o, st } = setup();
    const keys = new AuthorKeys();
    const day = Math.floor(T0 / 86_400_000);
    const want = [-1, 0, 1].map((d) => getPublicKey(authorKey(st, 0, o.deviceId, day + d)));
    expect([-1, 0, 1].map((d) => keys.of(st, 0, o.deviceId, day + d))).toEqual(want);
    const again = new AuthorKeys();
    for (const junk of [null, 'x', [1, ['a'], ['a', 'zz']], {}]) again.load(junk);
    again.load(JSON.parse(JSON.stringify(keys.entries(T0))));
    expect([-1, 0, 1].map((d) => again.of(st, 0, o.deviceId, day + d))).toEqual(want);
    expect(again.dirty).toBe(false);
    expect(keys.entries(T0 + 30 * 86_400_000)).toEqual([]);
  });
});
