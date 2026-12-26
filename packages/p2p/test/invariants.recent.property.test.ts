import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CircleAdmin, mergeLogs, keepsBoxKeys, needsRekey, opHash, outranks, pinBoxKeys, reissueLost, replay, signOp, type CircleOp } from '../src/crypto/circle';
import { open } from '../src/crypto/envelope';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { b64, fromUtf8, sodium, unb64, utf8 } from '../src/crypto/sodium';
import { absorbLog, askedToJoin, JOIN_ASK_MS, noteJoinAsk } from '../src/mailbox';
import { PresenceBook, PresencePublisher, type Presence, type SharingSettings } from '../src/presence';
import { Router } from '../src/router';
import { applyTripOnly, coarsenForPolicy, DEFAULT_SHARING, driveAlongAllowed, planPresence, presenceForView, resolveShareChain, viewKey, type LocationShare, type SharingPolicy, type UserOverride } from '../src/sharing';
import { CircleSync, MAX_UPDATE_BYTES, MemoryPersistence, splitUpdate } from '../src/sync';
import type { NostrEvent, RelayPool } from '../src/transport/types';
import { ViewerDemand, WATCH_TTL_MS } from '../src/demand';
import { TestNet, tick } from './net';
import * as e1213 from './eras/e1213/circle';

/** Invariants of the code added 2026-12-20/21 (docs/INVARIANTS.md). `exhaustive` tests enumerate every case of the model. */
const SEED = 20261221;
const T0 = 1_780_000_000_000;

function crew(n: number, admins = 0): { ids: DeviceIdentity[]; log: CircleOp[] } {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log = admin.create('Crew', 'P0', T0);
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, T0, i <= admins ? 'admin' : 'member')];
  return { ids, log };
}

function phone(net: TestNet, id: DeviceIdentity, log: CircleOp[], pool: RelayPool = net.pool(id.deviceId)) {
  const st = replay(log, id);
  const router = new Router({ self: id, circle: () => st, pool, publicRelays: ['wss://t'], retryMs: [50, 100] });
  router.start(Math.floor(Date.now() / 1000) - 60);
  return { id, st, router };
}

const LOCS: LocationShare[] = ['hidden', 'city', 'approx', 'exact'];
const rank = (l: LocationShare) => LOCS.indexOf(l);

describe('SH sharing tiers (exhaustive)', () => {
  const triOpt = [undefined, false, true] as const;
  const pols: SharingPolicy[] = LOCS.flatMap((location) => [false, true].map((tripOnly) => ({ ...DEFAULT_SHARING, location, ...(tripOnly ? { tripOnly } : {}) })));
  const layers: UserOverride[] = [undefined, ...LOCS].flatMap((location) => triOpt.map((tripOnly) => ({ ...(location ? { location } : {}), ...(tripOnly === undefined ? {} : { tripOnly }) })));

  it('SH1 a layer that only narrows the location never makes me visible where I was not (all 8 x 15 x 15 x 2 cases)', () => {
    let n = 0;
    for (const pol of pols)
      for (const af of layers)
        for (const fr of layers)
          for (const onTrip of [true, false]) {
            n++;
            const seen = (a: UserOverride | null, f: UserOverride | null) => rank(applyTripOnly(resolveShareChain(pol, a, f), onTrip).location);
            const without = seen(null, fr);
            // All Friends sets a location below the crew's and no timing of its own; the friend layer sets its own location.
            if (af.location && af.tripOnly === undefined && rank(af.location) < rank(pol.location) && fr.location) expect(seen(af, fr)).toBeLessThanOrEqual(without);
            // The friend layer alone: narrower or equal never beats what the crew policy shows at that moment, unless it equals the crew's level.
            if (fr.location && fr.tripOnly === undefined && rank(fr.location) < rank(pol.location)) expect(seen(null, fr)).toBeLessThanOrEqual(seen(null, null));
          }
    expect(n).toBe(3600);
  });

  it('SH2 drive-along (exact live position) needs an explicit yes at or above the layer that narrowed the location', () => {
    for (const crewLoc of LOCS)
      for (const afLoc of [undefined, ...LOCS])
        for (const afDa of triOpt)
          for (const frLoc of [undefined, ...LOCS])
            for (const frDa of triOpt) {
              const pol = { ...DEFAULT_SHARING, location: crewLoc };
              const af: UserOverride = { ...(afLoc ? { location: afLoc } : {}), ...(afDa === undefined ? {} : { driveAlong: afDa }) };
              const fr: UserOverride = { ...(frLoc ? { location: frLoc } : {}), ...(frDa === undefined ? {} : { driveAlong: frDa }) };
              const eff = resolveShareChain(pol, af, fr);
              const below = afLoc ?? crewLoc;
              if (frDa === undefined && frLoc && rank(frLoc) < rank(below)) expect(driveAlongAllowed(eff)).toBe(false);
              if (frDa !== undefined) expect(driveAlongAllowed(eff)).toBe(frDa);
            }
  });

  it('SH3 presence plan: nobody is offered more than their own view, and the plan covers everyone who may see me (524,288 cases)', () => {
    const views = LOCS.flatMap((location) => [false, true].flatMap((speed) => [false, true].map((battery) => ({ location, speed, battery }))));
    const le = (a: (typeof views)[number], b: (typeof views)[number]) => rank(a.location) <= rank(b.location) && (!a.speed || b.speed) && (!a.battery || b.battery);
    const ids = ['a', 'b', 'c'];
    let n = 0;
    let bad = '';
    for (const crewView of views) {
      const pol = { ...DEFAULT_SHARING, ...crewView };
      for (const va of views)
        for (const vb of views)
          for (const vc of views)
            for (let caps = 0; caps < 8; caps++) {
              n++;
              const ov = { a: va, b: vb, c: vc };
              const can = (id: string) => (caps & (1 << ids.indexOf(id))) !== 0;
              const plan = planPresence(ids, pol, ov, can);
              for (const id of ids) {
                const want = ov[id as 'a'];
                const tier = plan.tiers.find((t) => t.members.includes(id));
                // The broadcast is readable by every member; a tier only by its members.
                if (!le(plan.base, want) || (tier && (!le(tier.view, want) || !can(id)))) bad ||= JSON.stringify([crewView, ov, caps, plan]);
                if (can(id) && viewKey(tier?.view ?? plan.base) !== viewKey(want)) bad ||= JSON.stringify(['missing', crewView, ov, caps, plan]);
              }
            }
    }
    expect(bad).toBe('');
    expect(n).toBe(16 * 16 ** 3 * 8);
  }, 60_000);

  it('SH4 what leaves the phone holds only what the view allows, never the offline trail (all 16 views)', () => {
    fc.assert(
      fc.property(fc.double({ min: -80, max: 80, noNaN: true }), fc.double({ min: -179, max: 179, noNaN: true }), (lat, lng) => {
        const p: Presence = { lat, lng, acc: 5, spd: 13, hdg: 90, act: 'automotive', bat: 50, chg: true, t: T0, prec: 'p', eta: T0 + 1, etaSrc: 'waze', trail: [[lat, lng, T0]], lowBatLastKnown: true };
        for (const location of LOCS)
          for (const speed of [false, true])
            for (const battery of [false, true]) {
              const v = presenceForView(p, { location, speed, battery });
              if (location === 'hidden') {
                expect(v).toBeNull();
                continue;
              }
              expect(v!.trail).toBeUndefined();
              if (!speed) expect([v!.spd, v!.hdg, v!.act, v!.eta, v!.etaSrc]).toEqual([null, null, 'unknown', undefined, undefined]);
              if (!battery) expect([v!.bat, v!.chg, v!.lowBatLastKnown]).toEqual([null, false, undefined]);
              if (location !== 'exact') {
                const cell = coarsenForPolicy(p, { ...DEFAULT_SHARING, location })!;
                expect(Math.abs(v!.lat - cell.lat) + Math.abs(v!.lng - cell.lng)).toBeLessThan(3e-5);
                expect(v!.acc).toBeGreaterThanOrEqual(1000);
              }
            }
      }),
      { seed: SEED, numRuns: 200 },
    );
  });
});

/** A relay pool whose answers are held until released, so settings can change while a publish is still going out. */
class SlowNet extends TestNet {
  readonly wait: (() => void)[] = [];
  readonly sentWhile: { ghost: boolean; ev: NostrEvent }[] = [];
  ghostNow = false;
  failing = false;
  slowPool(phoneId: string): RelayPool {
    const inner = this.pool(phoneId);
    return {
      ...inner,
      publish: (relays, ev) => {
        this.sentWhile.push({ ghost: this.ghostNow, ev });
        if (this.failing) return [new Promise((_, rej) => this.wait.push(() => rej(new Error('no relay'))))];
        void inner.publish(relays, ev);
        return [new Promise((res) => this.wait.push(() => res('ok')))];
      },
    };
  }
  async release(): Promise<void> {
    for (let i = 0; i < 6; i++) {
      for (const w of this.wait.splice(0)) w();
      await tick();
    }
  }
}

const here: Presence = { lat: 45.50888, lng: -73.56167, acc: 5, spd: 10, hdg: 90, act: 'automotive', bat: 60, chg: false, t: T0, prec: 'p' };

describe('GH ghost mode', () => {
  function setup(net: SlowNet) {
    const { ids, log } = crew(3);
    const me = phone(net, ids[0]!, log, net.slowPool(ids[0]!.deviceId));
    const [near, far] = [phone(net, ids[1]!, log), phone(net, ids[2]!, log)];
    const pk = new Map([near, far].map((x) => [x.id.deviceId, x.id.boxPk]));
    const pub = new PresencePublisher(me.router, () => [near.id.deviceId, far.id.deviceId]);
    // `far` is held to approx, so every fix is a broadcast plus a sealed exact tier for `near`.
    const settings = (ghost: boolean): SharingSettings => ({ ghost, policy: DEFAULT_SHARING, overrides: { [far.id.deviceId]: { location: 'approx' } }, boxPkOf: (id) => pk.get(id) ?? null });
    return { me, near, far, pub, settings, bookNear: new PresenceBook(near.router, near.id), bookFar: new PresenceBook(far.router, far.id) };
  }

  it('GH1 once ghost mode is on, no message with a position is handed to a relay, however slow the previous one was', async () => {
    const net = new SlowNet();
    const { me, near, pub, settings, bookNear } = setup(net);
    const first = pub.publish(here, settings(false));
    net.ghostNow = true;
    const second = pub.publish({ ...here, t: T0 + 1000 }, settings(true));
    await net.release();
    await Promise.all([first, second]);
    const late = net.sentWhile.filter((x) => x.ghost).map((x) => open(near.st, unb64(x.ev.content)));
    expect(late.map((m) => m.kind)).toEqual(['presence']);
    expect(JSON.parse(fromUtf8(late[0]!.payload)).ghost).toBe(true);
    expect(bookNear.isPaused(me.id.deviceId)).toBe(true);
  });

  it('GH2 a "paused" that reached no relay is sent again; one that did is sent once', async () => {
    const net = new SlowNet();
    const { me, pub, settings, bookNear, bookFar } = setup(net);
    const go = async (ghost: boolean, t: number) => {
      const p = pub.publish({ ...here, t }, settings(ghost));
      await net.release();
      await p;
    };
    await go(false, T0);
    net.failing = true;
    await go(true, T0 + 1);
    expect(bookNear.isPaused(me.id.deviceId)).toBe(false);
    net.failing = false;
    await go(true, T0 + 2);
    expect([bookNear, bookFar].map((b) => b.isPaused(me.id.deviceId))).toEqual([true, true]);
    const n = net.sentWhile.length;
    await go(true, T0 + 3);
    expect(net.sentWhile.length).toBe(n);
  });

  it('GH3 random on/off sequences: friends end up showing me exactly when the last setting lets them, whatever failed before', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.record({ ghost: fc.boolean(), fail: fc.boolean(), overlap: fc.boolean() }), { minLength: 1, maxLength: 8 }), fc.boolean(), async (steps, last) => {
        const net = new SlowNet();
        const { me, pub, settings, bookNear, bookFar } = setup(net);
        const open: Promise<void>[] = [];
        let t = T0;
        for (const s of steps) {
          net.failing = s.fail;
          open.push(pub.publish({ ...here, t: ++t }, settings(s.ghost)));
          if (!s.overlap) await net.release();
          else await tick();
        }
        await net.release();
        await Promise.all(open);
        net.failing = false;
        const p = pub.publish({ ...here, t: t + 1 }, settings(last));
        await net.release();
        await p;
        for (const b of [bookNear, bookFar]) {
          expect(b.isPaused(me.id.deviceId)).toBe(last);
          expect(b.get(me.id.deviceId) === null).toBe(last);
        }
      }),
      { seed: SEED, numRuns: 25 },
    );
  }, 180_000);
});

describe('PB presence book', () => {
  /** Feeds a book the messages of one sender in the given order; `rx` = my clock when each arrives. */
  const feed = (ids: DeviceIdentity[], msgs: { ghost: boolean; t: number; sentAt: number; rx: number }[]) => {
    const h = new Map<string, (m: unknown) => void>();
    const book = new PresenceBook({ on: (k: string, f: (m: unknown) => void) => h.set(k, f) } as unknown as Router, ids[1]!);
    const from = ids[0]!.deviceId;
    for (const m of msgs) h.get('presence')!({ sender: from, sentAt: m.sentAt, receivedAt: m.rx, via: 'nostr', kind: 'presence', payload: utf8(JSON.stringify(m.ghost ? { ghost: true, t: m.t } : { ...here, t: m.t })) });
    return { paused: book.isPaused(from), t: book.get(from)?.t ?? null };
  };

  it('PB1 shown/paused after any arrival order is what the sender did last (positions, still-phone repeats, pauses with an old fix time)', () => {
    const { ids } = crew(2);
    // As the app sends: a setting change is stamped now, everything else with the last GPS fix, which may be old.
    const act = fc.record({ k: fc.constantFrom('fix', 'repeat', 'ghost', 'ghostOldFix'), dt: fc.integer({ min: 1, max: 600 }) });
    fc.assert(
      fc.property(fc.array(act, { minLength: 1, maxLength: 8 }), fc.infiniteStream(fc.nat()), (acts, rnd) => {
        let now = T0;
        let fix = T0;
        let paused = false;
        let shownT = 0;
        const sent = acts.map((a) => {
          now += a.dt * 1000;
          const wasPaused = paused;
          if (a.k === 'fix') fix = now - 500;
          paused = a.k.startsWith('ghost');
          const t = a.k === 'ghostOldFix' ? fix : a.k === 'repeat' && !wasPaused ? fix : a.k === 'fix' && !wasPaused ? fix : now;
          if (!paused) shownT = wasPaused ? t : Math.max(shownT, t);
          return { ghost: paused, t, sentAt: now, rx: now + 86_400_000 };
        });
        const keys = sent.map(() => rnd.next().value as number);
        const order = sent.map((_, i) => i).sort((a, b) => keys[a]! - keys[b]!);
        const got = feed(ids, order.map((i) => sent[i]!));
        expect(got.paused).toBe(paused);
        expect(got.t === null).toBe(paused);
        if (!paused) expect(got.t).toBe(shownT);
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });

  it('PB2 a sender clock that ran ahead and was corrected neither hides a pause nor an unpause; a late tier from an older build does not unpause', () => {
    const { ids } = crew(2);
    fc.assert(
      fc.property(fc.integer({ min: 10_000, max: 6 * 3600_000 }), fc.integer({ min: 2000, max: 60_000 }), fc.boolean(), (ahead, gap, first) => {
        // Sent by the wrong clock, received (true time) at T0; the next one by the corrected clock.
        const got = feed(ids, [
          { ghost: first, t: T0 + ahead, sentAt: T0 + ahead, rx: T0 + 300 },
          { ghost: !first, t: T0 + gap, sentAt: T0 + gap, rx: T0 + gap + 300 },
        ]);
        expect(got.paused).toBe(!first);
      }),
      { seed: SEED, numRuns: 200 },
    );
    expect(feed(ids, [{ ghost: true, t: T0 + 1000, sentAt: T0 + 1000, rx: T0 + 1100 }, { ghost: false, t: T0, sentAt: T0 + 3000, rx: T0 + 3100 }]).paused).toBe(true);
  });

  it('PB3 after an app restart (cached position) a pause still counts, and a parked friend\'s heartbeats end a pause whose end was missed', () => {
    const { ids } = crew(2);
    const h = new Map<string, (m: unknown) => void>();
    const book = new PresenceBook({ on: (k: string, f: (m: unknown) => void) => h.set(k, f) } as unknown as Router, ids[1]!);
    const from = ids[0]!.deviceId;
    const H = 3600_000;
    const send = (sentAt: number, body: object) => h.get('presence')!({ sender: from, sentAt, receivedAt: sentAt + 200, via: 'nostr', kind: 'presence', payload: utf8(JSON.stringify(body)) });
    // Parked since T0; a settings change re-sent the position stamped 2 h later; then paused with the old fix time.
    book.hydrate([{ ...here, t: T0 + 2 * H, deviceId: from, receivedAt: T0 + 2 * H + 200, via: 'nostr' }], T0 + 3 * H);
    send(T0 + 2.5 * H, { ghost: true, t: T0 });
    expect(book.isPaused(from)).toBe(true);
    send(T0 + 3 * H, { ghost: true, t: T0 + 3 * H });
    send(T0 + 4 * H, { ...here, t: T0, seen: T0 + 4 * H });
    expect(book.isPaused(from)).toBe(false);
    expect(book.get(from)).not.toBeNull();
  });

  it('DM1 a viewer whose clock was set back still counts as watching; a late old claim does not override a newer one', () => {
    let now = T0;
    const h = new Map<string, (m: unknown) => void>();
    const d = new ViewerDemand({ on: (k: string, f: (m: unknown) => void) => h.set(k, f) } as unknown as Router, () => ['a'], () => ({ pv: 17, cp: 0xffff }), () => now);
    const claim = (sentAt: number, u: number) => h.get('watch')!({ sender: 'a', sentAt, payload: utf8(JSON.stringify({ u })) });
    claim(now, 0);
    claim(now - 1000, now + WATCH_TTL_MS);
    expect(d.watched()).toBe(false);
    now += 60_000;
    claim(now - 3_600_000, now + WATCH_TTL_MS);
    expect(d.watched()).toBe(true);
  });
});

describe('SY document sync', () => {
  const editArb = fc.array(fc.record({ map: fc.constantFrom('places', 'road', 'profiles'), key: fc.nat(60), size: fc.integer({ min: 1, max: 900 }), del: fc.boolean(), peer: fc.nat(2) }), { minLength: 5, maxLength: 120 });

  it('SY1 splitUpdate: parts stay under the limit and rebuild the document in any order', () => {
    fc.assert(
      fc.property(editArb, fc.integer({ min: 300, max: 4000 }), fc.nat(), fc.boolean(), (edits, max, salt, partial) => {
        const src = [0, 1, 2].map((i) => {
          const d = new Y.Doc();
          d.clientID = i + 1;
          return d;
        });
        const half = new Y.Doc();
        edits.forEach((e, i) => {
          const d = src[e.peer]!;
          if (e.del) d.getMap(e.map).delete(String(e.key));
          else d.getMap(e.map).set(String(e.key), { v: 'x'.repeat(e.size) });
          if (i % 7 === 0) for (const o of src) if (o !== d) Y.applyUpdate(o, Y.encodeStateAsUpdate(d, Y.encodeStateVector(o)));
          if (partial && i === edits.length >> 1) for (const o of src) Y.applyUpdate(half, Y.encodeStateAsUpdate(o));
        });
        const all = new Y.Doc();
        for (const o of src) Y.applyUpdate(all, Y.encodeStateAsUpdate(o));
        const diff = Y.encodeStateAsUpdate(all, Y.encodeStateVector(half));
        const parts = splitUpdate(diff, max);
        // A single value (up to ~900 B here plus its key and header) may exceed a tiny limit on its own.
        for (const p of parts) expect(p.length).toBeLessThanOrEqual(Math.max(max, 1000));
        const order = parts.map((p, i) => ({ p, k: (i * 7919 + salt) % 104_729 })).sort((a, b) => a.k - b.k);
        for (const { p } of order) Y.applyUpdate(half, p);
        expect(Y.encodeStateVector(half)).toEqual(Y.encodeStateVector(all));
        for (const m of ['places', 'road', 'profiles']) expect(Object.entries(half.getMap(m).toJSON()).sort()).toEqual(Object.entries(all.getMap(m).toJSON()).sort());
      }),
      { seed: SEED, numRuns: 150 },
    );
  }, 30_000);

  it('SY2 a crewmate who missed more than one relay event can hold still gets the whole document, and so does a large local edit', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [a, b] = ids.map((id) => phone(net, id, log));
    const docs = [new Y.Doc(), new Y.Doc()];
    for (let i = 0; i < 1500; i++) docs[0]!.getMap('road').set(`w${i}:cell`, [i, 20_000 + i, 'x'.repeat(40)]);
    expect(Y.encodeStateAsUpdate(docs[0]!).length).toBeGreaterThan(MAX_UPDATE_BYTES * 2);
    const [sa, sb] = [a!, b!].map((p, i) => new CircleSync(docs[i]!, p.router, new MemoryPersistence()));
    await sa!.start();
    await sb!.start();
    for (let i = 0; i < 20; i++) await tick();
    expect(docs[1]!.getMap('road').size).toBe(1500);
    docs[1]!.transact(() => {
      for (let i = 0; i < 1500; i++) docs[1]!.getMap('places').set(`p${i}`, { name: 'y'.repeat(40) });
    });
    for (let i = 0; i < 20; i++) await tick();
    expect(docs[0]!.getMap('places').size).toBe(1500);
    for (const ev of net.published) expect(ev.content.length).toBeLessThan(65_536 - 600);
  }, 30_000);
});

describe('ML membership log', () => {
  /** An op signed by hand, as a modified app would. */
  const forge = (ops: CircleOp[], by: DeviceIdentity, body: CircleOp['body']): CircleOp[] => {
    const last = ops[ops.length - 1]!;
    return [...ops, signOp({ circleId: last.circleId, seq: last.seq + 1, prev: opHash(last), at: T0, by: by.deviceId, body }, by)];
  };
  /** Forks `base` with a rename whose hash is below `beat`, so today's hash rule would pick it. */
  const lowFork = (base: CircleOp[], by: DeviceIdentity, beat: CircleOp): CircleOp[] => {
    for (let i = 0; i < 2000; i++) {
      const next = forge(base, by, { type: 'rename', name: `n${i}` });
      if (opHash(next[base.length]!) < opHash(beat)) return next;
    }
    throw new Error('no low hash');
  };

  it('ML1 no admin can take the owner\'s role away by re-adding them as a member', () => {
    const { ids, log } = crew(3, 1);
    const [owner, evil] = ids as [DeviceIdentity, DeviceIdentity];
    const st = replay(log, evil);
    const attack = [...log, signOp({ circleId: st.circleId, seq: st.seq + 1, prev: st.head, at: T0, by: evil.deviceId, body: { type: 'add', member: publicIdentity(owner), name: 'x', role: 'member' } }, evil)];
    expect(replay(attack, owner).members.get(owner.deviceId)!.role).toBe('owner');
    expect(() => replay(forge(attack, evil, { type: 'remove', deviceId: owner.deviceId }), owner)).toThrow(/cannot remove the owner/);
  });

  it('ML1 a re-add changes no role or key, of the owner or of another admin', () => {
    const { ids, log } = crew(3, 2);
    const [owner, evil, other] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const before = replay(log, owner).members.get(other.deviceId)!;
    const swapped = { ...publicIdentity(other), boxPk: publicIdentity(evil).boxPk };
    const after = replay(forge(log, evil, { type: 'add', member: swapped, name: 'x', role: 'member' }), owner).members.get(other.deviceId)!;
    expect([after.role, after.boxPk, after.name]).toEqual(['admin', before.boxPk, before.name]);
    expect(() => replay(forge(log, evil, { type: 'add', member: publicIdentity(generateIdentity()), name: 'x', role: 'owner' as 'member' }), owner)).toThrow(/bad role/);
  });

  it('ML7 only the first op may create the crew', () => {
    const { ids, log } = crew(3, 1);
    const stranger = generateIdentity();
    const takeover = forge(log, stranger, { type: 'create', name: 'x', owner: publicIdentity(stranger), ownerName: 'x' });
    expect(() => replay(takeover, ids[0]!)).toThrow(/create only starts a log/);
    // Another first op under the same id (ground to sort first) is another crew.
    const circleId = log[0]!.circleId;
    for (let i = 0; i < 2000; i++) {
      const other = [signOp({ circleId, seq: 0, prev: '', at: T0 + i, by: stranger.deviceId, body: { type: 'create', name: 'x', owner: publicIdentity(stranger), ownerName: 'x' } }, stranger)];
      if (opHash(other[0]!) < opHash(log[0]!)) return expect(mergeLogs(log, other, ids[0]!)).toBe(log);
    }
    throw new Error('no low hash');
  });

  it('ML8 an epoch sealed wrong to the owner does not cut them off: they rotate and everyone reads again', () => {
    const { ids, log } = crew(3, 1);
    const [owner, evil, member] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const good = new CircleAdmin(evil).rotate(replay(log, evil), T0)[0]!.body as Extract<CircleOp['body'], { type: 'epoch' }>;
    const bad = forge(log, evil, { ...good, sealed: { ...good.sealed, [owner.deviceId]: good.sealed[member.deviceId]! } });
    expect(replay(bad, owner).lockedOut).toBe(true);
    const fixed = [...bad, ...new CircleAdmin(owner).rotate(replay(bad, owner), T0)];
    const [mine, theirs] = [replay(fixed, owner), replay(fixed, member)];
    expect([mine.lockedOut, mine.epochKeys.get(mine.epoch)]).toEqual([false, theirs.epochKeys.get(theirs.epoch)]);
    const short = { ...good.sealed, [owner.deviceId]: b64(sodium().crypto_box_seal(new Uint8Array(5), unb64(publicIdentity(owner).boxPk))) };
    expect(replay(forge(log, evil, { ...good, sealed: short }), owner).lockedOut).toBe(true);
    expect(needsRekey(forge(forge(log, evil, { type: 'add', member: publicIdentity(owner), name: 'x', role: 'member' }), evil, good))).toBe(true);
  });

  it('ML9 a mailed crew is adopted only after this phone asked to join it', () => {
    const { log } = crew(2);
    const id = log[0]!.circleId;
    expect(askedToJoin({}, log, T0)).toBe(false);
    const asks = noteJoinAsk({ old: { at: T0 - JOIN_ASK_MS } }, id, T0, opHash(log[0]!));
    expect([askedToJoin(asks, log, T0 + 86_400_000), askedToJoin(asks, crew(2).log, T0), askedToJoin(asks, log, T0 + JOIN_ASK_MS), 'old' in asks]).toEqual([true, false, false, false]);
    // Another crew forged under the same id.
    const x = generateIdentity();
    const forged = signOp({ circleId: id, seq: 0, prev: '', at: T0, by: x.deviceId, body: { type: 'create', name: 'x', owner: publicIdentity(x), ownerName: 'x' } }, x);
    expect(askedToJoin(asks, [forged], T0)).toBe(false);
  });

  it('ML2 concurrent admin changes: after everyone synced, all phones agree and every removal and admission stands', () => {
    const act = fc.record({ who: fc.nat(2), kind: fc.constantFrom('remove', 'add', 'rename', 'removeNew'), pick: fc.nat(3) });
    // `offline`: which admin is out of reach during that round (3 = nobody).
    const round = fc.record({ acts: fc.array(act, { minLength: 1, maxLength: 3 }), offline: fc.nat(3) });
    fc.assert(
      fc.property(fc.array(round, { minLength: 1, maxLength: 4 }), (rounds) => {
        const { ids, log } = crew(7, 2);
        const admins = ids.slice(0, 3);
        const logs = admins.map(() => log);
        const gone = new Set<string>();
        const came = new Set<string>();
        const sync = (offline: number) => {
          for (let pass = 0; pass < 8; pass++) {
            let moved = false;
            for (let i = 0; i < 3; i++)
              for (let j = 0; j < 3; j++) {
                const r = i === j || i === offline || j === offline ? null : absorbLog(logs[i]!, logs[j]!, admins[i]!);
                if (!Array.isArray(r)) continue;
                logs[i] = [...r, ...reissueLost(logs[i]!, r, admins[i]!, T0 + pass)];
                moved = true;
              }
            if (!moved) return;
          }
        };
        for (const round of rounds) {
          for (const a of round.acts) {
            const me = admins[a.who]!;
            const st = replay(logs[a.who]!, me);
            const target = a.kind === 'removeNew' ? ([...came].at(-1) ?? '') : ids[3 + a.pick]!.deviceId;
            const admin = new CircleAdmin(me);
            if (a.kind.startsWith('remove') && st.members.has(target)) {
              logs[a.who] = [...logs[a.who]!, ...admin.remove(st, target, T0)];
              gone.add(target);
            } else if (a.kind === 'add') {
              const id = publicIdentity(generateIdentity());
              logs[a.who] = [...logs[a.who]!, ...admin.add(st, id, 'new', T0)];
              came.add(id.deviceId);
            } else if (a.kind === 'rename') logs[a.who] = [...logs[a.who]!, ...admin.rename(st, `r${a.pick}`, T0)];
          }
          sync(round.offline);
        }
        sync(3);
        expect(new Set(logs.map((l) => opHash(l[l.length - 1]!))).size).toBe(1);
        const st = replay(logs[0]!, admins[0]!);
        for (const g of gone) expect(st.members.has(g)).toBe(false);
        for (const c of came) expect(st.members.has(c)).toBe(!gone.has(c));
        expect(needsRekey(logs[0]!)).toBe(false);
      }),
      { seed: SEED, numRuns: 60 },
    );
  }, 60_000);

  it('ML5 a one-time invite answered by two inviters at once admits one person', () => {
    const { ids, log } = crew(3, 2);
    const [, a, b] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const [la, lb] = [a, b].map((x) => [...log, ...new CircleAdmin(x).add(replay(log, x), publicIdentity(generateIdentity()), 'n', T0, 'member', 'inv')]) as [CircleOp[], CircleOp[]];
    const mb = absorbLog(lb, la, b);
    const ma = absorbLog(la, lb, a);
    const [loser, ours, won] = Array.isArray(ma) ? [a, la, ma] : [b, lb, mb as CircleOp[]];
    expect(reissueLost(ours, won, loser, T0)).toEqual([]);
  });

  it('ML6 a removal is repeated by the owner when the remover lost their role in the same fork; the invite of a removed person stays used', () => {
    const { ids, log } = crew(4, 1);
    const [owner, a, b, x] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const own = new CircleAdmin(owner);
    const promoted = [...log, ...own.setRole(replay(log, owner), b.deviceId, 'admin', T0)];
    const ours = [...promoted, ...new CircleAdmin(b).remove(replay(promoted, b), x.deviceId, T0)];
    const won = [...log, ...new CircleAdmin(a).rename(replay(log, a), 'n', T0)];
    const again = replay([...won, ...reissueLost(ours, won, owner, T0)], owner);
    expect([again.members.has(x.deviceId), again.members.get(b.deviceId)!.role]).toEqual([false, 'admin']);

    const y = publicIdentity(generateIdentity());
    const joined = [...log, ...own.add(replay(log, owner), y, 'y', T0, 'member', 'inv')];
    const removed = [...joined, ...own.remove(replay(joined, owner), y.deviceId, T0)];
    const after = [...won, ...reissueLost(removed, won, owner, T0)];
    expect(replay(after, owner).removed.has(y.deviceId)).toBe(true);
    expect(after.some((o) => o.body.type === 'add' && o.body.inviteId === 'inv')).toBe(true);

    // Someone who left on their own is not removed again: they may be back on the branch that won.
    const left = [...promoted, new CircleAdmin(b).remove(replay(promoted, b), b.deviceId, T0)[0]!];
    const wonB = [...promoted, ...new CircleAdmin(a).rename(replay(promoted, a), 'n', T0)];
    expect(reissueLost(left, wonB, owner, T0)).toEqual([]);
  });

  it('ML3 an admin who leaves still holds the key until the owner rotates: needsRekey says so, and the rotation shuts them out', () => {
    const { ids, log } = crew(3, 1);
    const [owner, leaver] = ids as [DeviceIdentity, DeviceIdentity];
    const left = [...log, new CircleAdmin(leaver).remove(replay(log, leaver), leaver.deviceId, T0)[0]!];
    expect([needsRekey(log), needsRekey(left)]).toEqual([false, true]);
    const rotated = [...left, ...new CircleAdmin(owner).rotate(replay(left, owner), T0)];
    expect(needsRekey(rotated)).toBe(false);
    expect(replay(rotated, leaver).epochKeys.has(replay(rotated, owner).epoch)).toBe(false);
  });

  it('ML4 a removed admin cannot undo the removal by forking the log', () => {
    const { ids, log } = crew(3, 1);
    const [owner, evil] = ids as [DeviceIdentity, DeviceIdentity];
    const removed = [...log, ...new CircleAdmin(owner).remove(replay(log, owner), evil.deviceId, T0)];
    const st = replay(log, evil);
    let fork: CircleOp[] = [];
    for (let i = 0; i < 200 && !fork.length; i++) {
      const op = new CircleAdmin(evil).rename(st, `n${i}`, T0)[0]!;
      if (opHash(op) < opHash(removed[log.length]!)) fork = [...log, op];
    }
    expect(replay(mergeLogs(removed, fork, owner), owner).members.has(evil.deviceId)).toBe(false);
  });

  it('ML4 also when the fork starts before the removal, at another admin\'s change; likewise a demotion', () => {
    const { ids, log } = crew(3, 2);
    const [owner, evil, other] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const renamed = [...log, ...new CircleAdmin(other).rename(replay(log, other), 'honest', T0)];
    const own = new CircleAdmin(owner);
    for (const sanction of [own.remove(replay(renamed, owner), evil.deviceId, T0), own.setRole(replay(renamed, owner), evil.deviceId, 'member', T0)]) {
      const ours = [...renamed, ...sanction];
      const fork = lowFork(log, evil, ours[log.length]!);
      expect(mergeLogs(ours, fork, owner)).toBe(ours);
      // A phone that took the fork first comes back.
      expect(mergeLogs(fork, ours, other)).toBe(ours);
      expect(outranks(ours, fork)).toBe(true);
      expect(outranks(ours, fork.slice(log.length))).toBe(true);
      expect([outranks(fork, ours), outranks(ours, ours.slice(0, 3))]).toEqual([false, false]);
    }
  });

  it('ML10 a removed admin cannot swap a crewmate\'s box key by forking before their admission', () => {
    const { ids, log } = crew(3, 1);
    const [owner, evil, m] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const at = log.findIndex((o) => o.body.type === 'add' && o.body.member.deviceId === m.deviceId);
    const swapped = { ...publicIdentity(m), boxPk: publicIdentity(evil).boxPk };
    const base = log.slice(0, at);
    let fork: CircleOp[] = [];
    for (let i = 0; i < 2000 && !fork.length; i++) {
      const next = forge(base, evil, { type: 'add', member: swapped, name: `x${i}`, role: 'member' });
      if (opHash(next[at]!) < opHash(log[at]!)) fork = next;
    }
    expect(fork.length).toBeGreaterThan(0);
    expect(mergeLogs(log, fork, owner)).toBe(log);
    expect(() => replay(fork, m)).toThrow(/not my box key/);
  });

  it('ML10 a key seen once stays pinned, also when a fork drops the member and then re-adds them', () => {
    const { ids, log } = crew(3, 1);
    const [, evil, m] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const at = log.findIndex((o) => o.body.type === 'add' && o.body.member.deviceId === m.deviceId);
    const pins = pinBoxKeys({}, replay(log));
    const swapped = { ...publicIdentity(m), boxPk: publicIdentity(evil).boxPk };
    const forged = replay(forge(log.slice(0, at), evil, { type: 'add', member: swapped, name: 'x', role: 'member' }));
    expect([keepsBoxKeys(pins, replay(log)), keepsBoxKeys(pins, forged), keepsBoxKeys(pinBoxKeys(pins, forged), forged)]).toEqual([true, false, false]);
    expect(keepsBoxKeys(pinBoxKeys(pins, forged, true), forged)).toBe(true);
  });

  it('ML4 an admission lost to an owner sanction is not signed again', () => {
    const { ids, log } = crew(3, 2);
    const [owner, evil, other] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const ours = [...log, ...new CircleAdmin(other).add(replay(log, other), publicIdentity(generateIdentity()), 'n', T0)];
    const won = [...log, ...new CircleAdmin(owner).remove(replay(log, owner), evil.deviceId, T0)];
    expect(mergeLogs(ours, won, other)).toBe(won);
    expect(reissueLost(ours, won, other, T0)).toEqual([]);
  });

  it('ML4 three branches end the same in every arrival order', () => {
    const { ids, log } = crew(3, 2);
    const [owner, evil, other] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const removed = [...log, ...new CircleAdmin(owner).remove(replay(log, owner), evil.deviceId, T0)];
    const fork = lowFork(log, evil, removed[log.length]!);
    const third = lowFork(log, other, removed[log.length]!);
    const branches = [removed, fork, third];
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const end = order.slice(1).reduce((mine, i) => mergeLogs(mine, branches[i]!), branches[order[0]!]!);
      expect(end).toBe(removed);
    }
  });

  it('without an owner sanction, forks still resolve as the published iOS build resolves them', () => {
    const { ids, log } = crew(3, 2);
    const [owner, a, b] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    for (let i = 0; i < 20; i++) {
      const x = [...log, ...new CircleAdmin(a).rename(replay(log, a), `a${i}`, T0)];
      const y = [...log, ...new CircleAdmin(b).rename(replay(log, b), `b${i}`, T0)];
      expect(mergeLogs(x, y, owner)).toBe(e1213.mergeLogs(x, y, owner));
    }
  });
});

describe('OR stored messages arrive in the order they were sent', () => {
  beforeAll(() => undefined);
  it('OR1 a phone coming online handles the backlog oldest first, although relays answer newest first', async () => {
    const { ids, log } = crew(2);
    const st = replay(log, ids[0]!);
    const subs: { onevent: (e: NostrEvent) => void; oneose?: () => void }[] = [];
    const sent: NostrEvent[] = [];
    let clock = Date.now() - 60_000;
    const send = new Router({ self: ids[0]!, circle: () => st, pool: { publish: (_r, ev) => (sent.push(ev), [Promise.resolve('ok')]), subscribe: () => ({ close: () => undefined }) }, publicRelays: ['wss://t'], clock: { now: () => clock, setTimeout: () => 0, clearTimeout: () => undefined } });
    send.start(0);
    for (const x of ['alert', 'ok', 'later']) {
      await send.broadcast('chat', utf8(x));
      clock += 5000;
    }
    const st1 = replay(log, ids[1]!);
    const recv = new Router({ self: ids[1]!, circle: () => st1, pool: { publish: () => [Promise.resolve('ok')], subscribe: (_r, _f, p) => (subs.push(p), { close: () => undefined }) }, publicRelays: ['wss://t'] });
    const got: string[] = [];
    recv.on('chat', (m) => got.push(fromUtf8(m.payload)));
    recv.start(0);
    for (const e of [...sent].reverse()) subs[0]!.onevent(e);
    expect(got).toEqual([]);
    subs[0]!.oneose!();
    expect(got).toEqual(['alert', 'ok', 'later']);
    recv.stop();
    send.stop();
  });
});
