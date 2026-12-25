import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as nowCircle from '../src/crypto/circle';
import { exportIdentity, generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { b64, fromUtf8 } from '../src/crypto/sodium';
import { ViewerDemand } from '../src/demand';
import * as nowPresence from '../src/presence';
import { LOCAL_CAP_MASK } from '../src/protocol';
import { Router } from '../src/router';
import { DEFAULT_SHARING, type SharingPolicy, type UserOverride } from '../src/sharing';
import { CircleSync, MAX_UPDATE_BYTES, MemoryPersistence, splitUpdate } from '../src/sync';
import * as oldCircle from './eras/e1220/crypto/circle';
import { ViewerDemand as OldDemand } from './eras/e1220/demand';
import * as oldPresence from './eras/e1220/presence';
import { Router as OldRouter } from './eras/e1220/router';
import { CircleSync as OldSync } from './eras/e1220/sync';
import { TestNet, tick } from './net';

/**
 * D161 the preview friends run (a99145f, 2026-12-20) and this build in one crew, real old code on one side
 * (`eras/e1220`: every p2p file that changed since; the rest is byte for byte the same). Each case runs both ways.
 */
type Era = 'old' | 'new';
const WAYS: [Era, Era][] = [['old', 'new'], ['new', 'old']];
const T0 = Date.now() - 60_000;
const here = { lat: 45.50171, lng: -73.56931, acc: 5, spd: 13.9, hdg: 90, act: 'automotive' as const, bat: 81, chg: false, t: T0, prec: 'p' as const };

function crew(n: number, admins = 0) {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const adm = new nowCircle.CircleAdmin(ids[0]!);
  let log = adm.create('Crew', 'P0', T0);
  for (let i = 1; i < n; i++) log = [...log, ...adm.add(nowCircle.replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, T0, i <= admins ? 'admin' : 'member')];
  return { ids, log };
}

/** One phone running the era's own router, presence and sync. `topic`: it knows everyone reads the presence topic. */
function phone(net: TestNet, era: Era, id: DeviceIdentity, log: nowCircle.CircleOp[], topic = false) {
  const st = era === 'old' ? (oldCircle.replay(log as never, id) as unknown as nowCircle.CircleState) : nowCircle.replay(log, id);
  const opts = { self: id, circle: () => st, pool: net.pool(id.deviceId), publicRelays: ['wss://t'], retryMs: [50, 100], ...(topic ? { peerCaps: () => LOCAL_CAP_MASK } : {}) };
  const router = era === 'old' ? (new OldRouter(opts as never) as unknown as Router) : new Router(opts);
  const members = () => [...st.members.keys()].filter((m) => m !== id.deviceId);
  const P = era === 'old' ? (oldPresence as unknown as typeof nowPresence) : nowPresence;
  const book = new P.PresenceBook(router, id);
  const pub = new P.PresencePublisher(router, members);
  router.start(Math.floor(Date.now() / 1000) - 3600);
  const boxPkOf = (d: string) => (st.members.has(d) ? nowCircle.replay(log, id).members.get(d)!.boxPk : null);
  return {
    era, id, st, router, book, members,
    publish: (p: Partial<nowPresence.Presence>, s: { ghost?: boolean; policy?: SharingPolicy; overrides?: Record<string, UserOverride>; onTrip?: boolean } = {}) =>
      pub.publish({ ...here, ...p }, { ghost: false, ...s, boxPkOf: (d: string) => { const k = boxPkOf(d); return k ? Uint8Array.from(Buffer.from(k, 'base64')) : null; } }),
    sync: (doc: Y.Doc) => (era === 'old' ? (new OldSync(doc, router as never, new MemoryPersistence()) as unknown as CircleSync) : new CircleSync(doc, router, new MemoryPersistence())),
  };
}
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

describe.each(WAYS)('presence, %s sender to %s receiver', (from, to) => {
  const pair = (topic = false, n = 2) => {
    const net = new TestNet();
    const { ids, log } = crew(n);
    const s = phone(net, from, ids[0]!, log, topic);
    const rs = ids.slice(1).map((id) => phone(net, to, id, log, topic));
    return { net, s, rs, r: rs[0]!, me: ids[0]!.deviceId, ids, log };
  };

  it.each([false, true])('a fix arrives whole (presence topic: %s)', async (topic) => {
    const { s, r, me } = pair(topic);
    await s.publish({ t: T0 + 1000 });
    await settle();
    expect(r.book.get(me)).toMatchObject({ lat: here.lat, lng: here.lng, spd: here.spd, bat: 81, t: T0 + 1000, prec: 'p' });
  });

  it('pausing with the same fix time, then showing again', async () => {
    const { s, r, me } = pair();
    await s.publish({ t: T0 + 1000 });
    await settle();
    await s.publish({ t: T0 + 1000 }, { ghost: true });
    await settle();
    expect(r.book.isPaused(me)).toBe(true);
    await s.publish({ t: T0 + 40_000 });
    await settle();
    expect(r.book.isPaused(me)).toBe(false);
    expect(r.book.get(me)!.t).toBe(T0 + 40_000);
  });

  it('a per-friend override: one sees the exact spot, the other an approximate one', async () => {
    const { s, rs, me, ids } = pair(false, 3);
    await s.publish({ t: T0 + 1000 }, { policy: { ...DEFAULT_SHARING, location: 'approx' }, overrides: { [ids[1]!.deviceId]: { location: 'exact' } } });
    await settle();
    expect(rs[0]!.book.get(me)).toMatchObject({ prec: 'p', lat: here.lat });
    expect(rs[1]!.book.get(me)!.prec).toBe('a');
    expect(rs[1]!.book.get(me)!.lat).not.toBe(here.lat);
  });

  it('points of a dead zone: only the preview still sends them, and they do no harm', async () => {
    const { s, r, me } = pair();
    const got: string[] = [];
    r.router.on('presence', (m) => got.push(fromUtf8(m.payload)));
    await s.publish({ t: T0 + 1000, trail: [[45.5, -73.56, T0 - 9000], [45.501, -73.561, T0 - 4000]] });
    await settle();
    expect(got).toHaveLength(1);
    expect(got[0]!.includes('"trail"')).toBe(from === 'old');
    expect(r.book.get(me)).toMatchObject({ lat: here.lat, lng: here.lng, t: T0 + 1000 });
  });

  it('trips only: paused with the reason off a trip, shown on one', async () => {
    const { s, r, me } = pair();
    const policy = { ...DEFAULT_SHARING, tripOnly: true };
    await s.publish({ t: T0 + 1000 }, { policy, onTrip: false });
    await settle();
    expect(r.book.isPaused(me)).toBe(true);
    await s.publish({ t: T0 + 50_000 }, { policy, onTrip: true });
    await settle();
    expect(r.book.isPaused(me)).toBe(false);
    expect(r.book.get(me)!.t).toBe(T0 + 50_000);
  });

  it('the last fix is still there for a phone that opens later', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const s = phone(net, from, ids[0]!, log, true);
    await s.publish({ t: T0 + 1000 });
    await settle();
    // Catch-up asks for what is at least a second old.
    await new Promise((r) => setTimeout(r, 2100));
    const late = phone(net, to, ids[1]!, log, true);
    await new Promise((r) => setTimeout(r, 500));
    expect(late.book.get(ids[0]!.deviceId)?.t).toBe(T0 + 1000);
  });

  it('looking at a friend asks their phone for faster updates', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const viewer = phone(net, from, ids[0]!, log);
    const watched = phone(net, to, ids[1]!, log);
    const make = (p: typeof viewer) => new (p.era === 'old' ? (OldDemand as unknown as typeof ViewerDemand) : ViewerDemand)(p.router, p.members, () => ({ pv: 17, cp: LOCAL_CAP_MASK }));
    const [v, d] = [make(viewer), make(watched)];
    expect(d.watched()).toBe(false);
    v.setForeground(true);
    await settle();
    expect(d.watched()).toBe(true);
    v.setForeground(false);
    await settle();
    expect(d.watched()).toBe(false);
    v.stop();
  });
});

describe.each(WAYS)('crew document, %s writer to %s reader', (from, to) => {
  it('edits arrive, and fields the reader does not know survive when it edits something else', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [a, b] = [phone(net, from, ids[0]!, log), phone(net, to, ids[1]!, log)];
    const [da, dbb] = [new Y.Doc(), new Y.Doc()];
    await a.sync(da).start();
    await b.sync(dbb).start();
    da.getMap('profiles').set('a', { name: 'Ana', avatar: { eyes: { c: '#4A90D0', fx: 'halo', later: 1 } } });
    da.getMap('collab').set('lx/L', { v: 1, by: 'a', at: 1 });
    await settle();
    dbb.getMap('profiles').set('b', { name: 'Ben' });
    await settle();
    for (const d of [da, dbb]) expect({ profiles: d.getMap('profiles').toJSON(), collab: d.getMap('collab').toJSON() }).toEqual({ profiles: { a: { name: 'Ana', avatar: { eyes: { c: '#4A90D0', fx: 'halo', later: 1 } } }, b: { name: 'Ben' } }, collab: { 'lx/L': { v: 1, by: 'a', at: 1 } } });
  });

  it('a phone that was away gets what it missed', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [da, dbb] = [new Y.Doc(), new Y.Doc()];
    for (let i = 0; i < 200; i++) da.getMap('places').set(`p${i}`, { name: `Place ${i}` });
    await phone(net, from, ids[0]!, log).sync(da).start();
    await phone(net, to, ids[1]!, log).sync(dbb).start();
    await settle();
    expect(dbb.getMap('places').size).toBe(200);
  });
});

describe('large documents, this build to the preview', () => {
  const big = () => {
    const d = new Y.Doc();
    d.transact(() => {
      for (let i = 0; i < 1500; i++) d.getMap('places').set(`p${i}`, { name: `Place number ${i}`, notes: 'x'.repeat(60) });
    });
    return d;
  };

  it('live: one edit too big for a relay event reaches it in parts', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [da, dbb] = [new Y.Doc(), new Y.Doc()];
    await phone(net, 'new', ids[0]!, log).sync(da).start();
    await phone(net, 'old', ids[1]!, log).sync(dbb).start();
    const src = Y.encodeStateAsUpdate(big());
    expect(src.length).toBeGreaterThan(MAX_UPDATE_BYTES * 2);
    const before = net.published.length;
    Y.applyUpdate(da, src, 'local');
    await settle();
    const sent = net.published.slice(before);
    expect(sent.length).toBeGreaterThan(2);
    // Relays take 64 KB per event.
    for (const e of sent) expect(JSON.stringify(e).length).toBeLessThan(64_000);
    expect(dbb.getMap('places').toJSON()).toEqual(da.getMap('places').toJSON());
  });

  it('the preview keeps back anything over its limit: a latecomer gets the crew document from a phone on this build', async () => {
    const net = new TestNet();
    const { ids, log } = crew(3);
    const [writer, mate, late] = [new Y.Doc(), new Y.Doc(), new Y.Doc()];
    const old = phone(net, 'old', ids[0]!, log);
    await old.sync(writer).start();
    const helper = phone(net, 'new', ids[1]!, log);
    await helper.sync(mate).start();
    for (let b = 0; b < 15; b++)
      writer.transact(() => {
        for (let i = b * 100; i < b * 100 + 100; i++) writer.getMap('places').set(`p${i}`, { name: `Place number ${i}`, notes: 'x'.repeat(60) });
      });
    await settle();
    expect(mate.getMap('places').size).toBe(1500);
    // Only state vectors and answers from here on, as after the relays' retention.
    const fresh = new TestNet();
    const [o2, l2] = [phone(fresh, 'old', ids[0]!, log), phone(fresh, 'new', ids[2]!, log)];
    await o2.sync(writer).start();
    const waiting = l2.sync(late);
    await waiting.start();
    await settle();
    expect(late.getMap('places').size).toBe(0);
    // The mate's phone comes on later; the latecomer's next announce (app open, network back) finds it.
    await phone(fresh, 'new', ids[1]!, log).sync(mate).start();
    await waiting.announce();
    for (let i = 0; i < 10; i++) await settle();
    expect(late.getMap('places').toJSON()).toEqual(writer.getMap('places').toJSON());
  });

  it('catch-up: its state vector is answered in parts', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [da, dbb] = [big(), new Y.Doc()];
    await phone(net, 'new', ids[0]!, log).sync(da).start();
    await phone(net, 'old', ids[1]!, log).sync(dbb).start();
    for (let i = 0; i < 10; i++) await settle();
    expect(dbb.getMap('places').toJSON()).toEqual(da.getMap('places').toJSON());
  });

  it('parts with deletions apply in any order', () => {
    const d = big();
    for (let i = 0; i < 1500; i += 3) d.getMap('places').delete(`p${i}`);
    const parts = splitUpdate(Y.encodeStateAsUpdate(d), 4000).reverse();
    const got = new Y.Doc();
    for (const p of parts) Y.applyUpdate(got, p);
    expect(got.getMap('places').toJSON()).toEqual(d.getMap('places').toJSON());
  });
});

describe('membership log', () => {
  const same = (l: nowCircle.CircleOp[], id: DeviceIdentity) => {
    const [o, n] = [oldCircle.replay(l as never, id), nowCircle.replay(l, id)];
    expect([...o.members.keys()].sort()).toEqual([...n.members.keys()].sort());
    expect([o.epoch, o.head, o.name]).toEqual([n.epoch, n.head, n.name]);
    expect([...o.epochKeys].map(([e, k]) => [e, b64(k)])).toEqual([...n.epochKeys].map(([e, k]) => [e, b64(k)]));
    return n;
  };

  it.each([['old', 'new'], ['new', 'old'], ['new', 'new']] as [Era, Era][])('two admins (%s and %s) changing the crew at once end on one log both builds read', (ea, eb) => {
    for (let round = 0; round < 20; round++) {
      const { ids, log } = crew(5, 2);
      const [, a, b, x, y] = ids as DeviceIdentity[];
      const era = [ea, eb];
      const who = [a!, b!];
      // A real race: each removes someone else without having seen the other.
      const logs = [x!, y!].map((gone, i) => [...log, ...new nowCircle.CircleAdmin(who[i]!).remove(nowCircle.replay(log, who[i]!), gone.deviceId, T0 + i)]);
      for (let pass = 0; pass < 10; pass++)
        for (const [i, j] of [[0, 1], [1, 0]] as const) {
          const ours = logs[i]!;
          const merged = era[i] === 'old' ? (oldCircle.mergeLogs(ours as never, logs[j]! as never, who[i]!) as unknown as nowCircle.CircleOp[]) : nowCircle.mergeLogs(ours, logs[j]!, who[i]!);
          logs[i] = era[i] === 'old' || merged === ours ? merged : [...merged, ...nowCircle.reissueLost(ours, merged, who[i]!, T0 + pass)];
        }
      expect(nowCircle.opHash(logs[0]!.at(-1)!)).toBe(nowCircle.opHash(logs[1]!.at(-1)!));
      const st = same(logs[0]!, a!);
      // The old build drops the change that lost; this one signs it again.
      const gone = [x!, y!].filter((m) => !st.members.has(m.deviceId)).length;
      expect(gone).toBeGreaterThanOrEqual(ea === 'new' && eb === 'new' ? 2 : 1);
    }
  });

  it('a key change after someone left is accepted by the preview', () => {
    const { ids, log } = crew(4, 1);
    const [owner, leaver, friend] = ids as DeviceIdentity[];
    const left = [...log, new nowCircle.CircleAdmin(leaver!).remove(nowCircle.replay(log, leaver!), leaver!.deviceId, T0)[0]!];
    expect(nowCircle.needsRekey(left)).toBe(true);
    const rotated = [...left, ...new nowCircle.CircleAdmin(owner!).rotate(nowCircle.replay(left, owner!), T0)];
    expect(same(rotated, friend!).members.has(leaver!.deviceId)).toBe(false);
  });

  it('frozen code is the frozen code', () => {
    expect('reissueLost' in oldCircle).toBe(false);
    expect(typeof exportIdentity(generateIdentity())).toBe('string');
  });
});
