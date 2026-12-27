import { describe, expect, it, vi } from 'vitest';
import { SosInbox, SosSession, type SosMsg } from '@crewmap/shared/safety';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { b64 } from '../src/crypto/sodium';
import { BEACON_MAX_BYTES, DelayOutbox, OnlineEdge, OUTBOX, SmsFallback, beacon, cleanPhone, outboxTarget, raceRelays, smsUri, splitTarget, type OutboxRow } from '../src/outbox';
import { CAPS, LOCAL_CAPS, capMask, peerSupports, protocolStamp } from '../src/protocol';
import { KINDS, Router, type Incoming, type Outgoing } from '../src/router';
import type { NostrEvent, RelayPool } from '../src/transport/types';
import { TestNet, tick } from './net';

const NOW = 1_780_000_000_000;
// Public landmark (Montréal city hall), never a private place.
const LAT = 45.50858;
const LNG = -73.55396;

function memStore(initial: OutboxRow[] = []) {
  const rows = new Map(initial.map((r) => [r.id, r]));
  return {
    rows,
    load: async () => [...rows.values()],
    put: async (r: OutboxRow) => void rows.set(r.id, { ...r }),
    remove: async (id: string) => void rows.delete(id),
  };
}

const row = (id: string, kind = 'sos', createdAt = NOW) => ({ id, target: outboxTarget('crew1', 'dev-b'), kind, bytes: new Uint8Array([1, 2, 3]), createdAt });

describe('micro-beacon (D106)', () => {
  it('box-seals an SOS in ≤ 180 B (sealed payload: 40 fixed bytes + 48 B seal) and only the recipient opens it', () => {
    const me = generateIdentity();
    const other = generateIdentity();
    const msg = new SosSession(() => 'mx1abcde12345678').start(NOW, 0.42)!;
    const withPos = { ...msg, lat: LAT, lng: LNG, acc: 10 } as typeof msg;
    const b = beacon.fromSos(withPos)!;
    const sealed = beacon.seal(b64(me.boxPk), b)!;
    expect(sealed.length).toBeLessThanOrEqual(BEACON_MAX_BYTES);
    expect(sealed.length).toBe(40 + 48);
    expect(beacon.open(other, sealed)).toBeNull();
    const back = beacon.toSos(beacon.open(me, sealed)!)!;
    expect(back).toMatchObject({ s: 'start', id: 'mx1abcde12345678', t: NOW, bat: 0.42 });
    if (back.s === 'stop') throw new Error('unexpected');
    expect(back.lat).toBeCloseTo(LAT, 5);
    expect(back.lng).toBeCloseTo(LNG, 5);
    expect(back.until - back.t).toBe(900_000);
  });

  it('the longest SOS id the app makes (timestamp + 8 base36 chars, past year 2059 too) fits; a longer one gets no beacon', () => {
    const id = `${(9_999_999_999_999).toString(36)}${'z'.repeat(8)}`;
    expect(id.length).toBeLessThanOrEqual(20);
    expect(beacon.fromSos({ v: 1, s: 'stop', id, t: NOW })).not.toBeNull();
    expect(beacon.fromSos({ v: 1, s: 'stop', id: 'x'.repeat(21), t: NOW })).toBeNull();
  });

  it('decodes a check-in into the existing check-in value; since is exact so the full alert later is the same stop', () => {
    const me = generateIdentity();
    const v = { v: 1 as const, s: 'alert' as const, lat: LAT, lng: LNG, acc: 20, since: NOW - 600_000, crash: true, t: NOW };
    const got = beacon.toCheckIn(beacon.open(me, beacon.seal(b64(me.boxPk), beacon.fromCheckIn(v))!)!)!;
    expect(got).toMatchObject({ s: 'alert', since: NOW - 600_000, crash: true });
    expect(beacon.toCheckIn(beacon.open(me, beacon.seal(b64(me.boxPk), beacon.fromCheckIn({ v: 1, s: 'ok', t: NOW }))!)!)).toEqual({ v: 1, s: 'ok', t: NOW });
    const loc = beacon.open(me, beacon.seal(b64(me.boxPk), { kind: 'loc', t: NOW, latE5: 4550858, lngE5: -7355396, bat: null, msgCode: 0, ref: '' })!)!;
    expect(loc.kind).toBe('loc');
    expect(beacon.toSos(loc)).toBeNull();
    expect(beacon.toCheckIn(loc)).toBeNull();
  });

  it('is capability-gated: only a peer advertising `beacon` gets it (unknown and older builds do not)', () => {
    expect(LOCAL_CAPS).toContain('beacon');
    expect(KINDS.beacon).toMatchObject({ durable: true, ack: true });
    expect(peerSupports(protocolStamp(), 'beacon')).toBe(true);
    expect(peerSupports({ pv: 13, cp: capMask(LOCAL_CAPS.filter((c) => c !== 'beacon')) }, 'beacon')).toBe(false);
    expect(peerSupports(null, 'beacon')).toBeNull();
    expect(peerSupports({ pv: 13, cp: CAPS.sos }, 'beacon') === true).toBe(false);
  });
});

describe('delay outbox (D106)', () => {
  it('flushes every row at once on the offline → online edge (no backoff wait), oldest first', async () => {
    const store = memStore();
    const box = new DelayOutbox(store);
    await box.load(NOW);
    box.stranded(row('full', 'sos', NOW), NOW);
    // Same millisecond: still ordered after the full row.
    box.stranded(row('small', 'beacon', NOW), NOW);
    box.stranded(row('presence', 'presence'), NOW);
    expect(box.size).toBe(2);
    expect(store.rows.size).toBe(2);
    const edge = new OnlineEdge();
    expect(edge.update(true)).toBe(false);
    expect(edge.update(false)).toBe(false);
    expect(edge.update(true)).toBe(true);
    const order: string[] = [];
    const sent = await box.flush(NOW + 10, async (r) => (order.push(r.id), true), true);
    expect(sent).toBe(2);
    expect(order).toEqual(['full', 'small']);
    expect(box.size).toBe(0);
    expect(store.rows.size).toBe(0);
  });

  it('an SOS started and cancelled offline rings once on the receiver after the flush (beacons included)', async () => {
    const me = generateIdentity();
    const pk = b64(me.boxPk);
    const session = new SosSession(() => 'mx1abcde12345678');
    const start = session.start(NOW, 0.5)!;
    const stop = session.cancel(NOW + 5_000)!;
    const box = new DelayOutbox(memStore());
    await box.load(NOW);
    // As the app strands them: full start, its beacon, full stop, its beacon (same millisecond pairs).
    const payloads = new Map<string, SosMsg>();
    for (const [i, m] of [start, stop].entries()) {
      box.stranded(row(`full${i}`, 'sos', m.t), m.t);
      payloads.set(`full${i}`, m);
      box.stranded(row(`beacon${i}`, 'beacon', m.t), m.t);
      payloads.set(`beacon${i}`, beacon.toSos(beacon.open(me, beacon.seal(pk, beacon.fromSos(m)!)!)!)!);
    }
    const inbox = new SosInbox();
    const events: (string | null)[] = [];
    await box.flush(NOW + 60_000, async (r) => (events.push(inbox.apply('alex', payloads.get(r.id)!, NOW + 60_000)), true), true);
    expect(events.filter((e) => e === 'new')).toHaveLength(1);
    expect(events.filter((e) => e === 'stop')).toHaveLength(1);
    expect(inbox.snapshot()).toEqual({});
  });

  it('backs off after a failed flush and only retries rows that are due', async () => {
    const box = new DelayOutbox(memStore());
    await box.load(NOW);
    box.stranded(row('a'), NOW);
    const send = vi.fn(async () => false);
    await box.flush(NOW, send);
    expect(send).toHaveBeenCalledTimes(0);
    await box.flush(NOW + OUTBOX.backoffMs[0]!, send);
    expect(send).toHaveBeenCalledTimes(1);
    const r = box.list()[0]!;
    expect(r.attempts).toBe(1);
    expect(r.nextAt).toBe(NOW + OUTBOX.backoffMs[0]! + OUTBOX.backoffMs[1]!);
    await box.flush(NOW + OUTBOX.backoffMs[0]! + 1000, send);
    expect(send).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) await box.flush(NOW + 60_000, send, true);
    expect(box.list()[0]?.nextAt).toBe(NOW + 60_000 + OUTBOX.backoffMs.at(-1)!);
  });

  it('drops rows older than 48 h, also when loading them back from SQLite', async () => {
    const old = { ...row('old', 'sos', NOW - OUTBOX.maxAgeMs - 1), attempts: 3, nextAt: NOW };
    const fresh = { ...row('fresh', 'check-in', NOW - 3600_000), attempts: 0, nextAt: NOW };
    const store = memStore([old, fresh]);
    const box = new DelayOutbox(store);
    await box.load(NOW);
    expect(box.list().map((r) => r.id)).toEqual(['fresh']);
    expect(store.rows.has('old')).toBe(false);
    expect(box.prune(NOW + OUTBOX.maxAgeMs)).toBe(1);
    expect(box.size).toBe(0);
  });

  it('a row reached (direct, relay or ack) leaves the outbox; target round-trips', async () => {
    const box = new DelayOutbox(memStore());
    await box.load(NOW);
    box.stranded(row('x'), NOW);
    box.reached('x');
    expect(box.size).toBe(0);
    expect(splitTarget(outboxTarget('crew 1', 'dev'))).toEqual({ circleId: 'crew', deviceId: '1 dev' });
    expect(splitTarget(outboxTarget('crew1', 'dev-b'))).toEqual({ circleId: 'crew1', deviceId: 'dev-b' });
  });
});

describe('router hooks (D106)', () => {
  function pair() {
    const net = new TestNet();
    const [a, b] = [generateIdentity(), generateIdentity()];
    const admin = new CircleAdmin(a);
    let log: CircleOp[] = admin.create('Crew', 'A', Date.now());
    log = [...log, ...admin.add(replay(log, a), publicIdentity(b), 'B', Date.now())];
    const mk = (id: typeof a) => {
      const st = replay(log, id);
      const pool = net.pool(id.deviceId);
      const router = new Router({ self: id, circle: () => st, pool, publicRelays: ['wss://t'], retryMs: [60_000] });
      router.start(Math.floor(Date.now() / 1000) - 60);
      return { router, pool };
    };
    return { net, a, b, pa: mk(a), pb: mk(b) };
  }

  it('reports an envelope that reached nobody, and resend delivers the same envelope once the network is back', async () => {
    const { net, a, b, pa, pb } = pair();
    const out: Outgoing[] = [];
    pa.router.onOutgoing((o) => out.push(o));
    const got: Incoming[] = [];
    pb.router.on('sos', (m) => got.push(m));
    net.online.set(a.deviceId, false);
    const id = await pa.router.sendTo(b.deviceId, 'sos', new Uint8Array([7]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id, kind: 'sos', to: b.deviceId, reached: false });
    net.online.set(a.deviceId, true);
    expect(await pa.router.resend(b.deviceId, 'sos', out[0]!.env)).toBe(true);
    await tick();
    expect(got.map((m) => m.id)).toEqual([id]);
    // The same envelope again is a duplicate for the receiver.
    await pa.router.resend(b.deviceId, 'sos', out[0]!.env);
    await tick();
    expect(got).toHaveLength(1);
    pa.router.stop();
    pb.router.stop();
  });
});

describe('raceRelays (D106)', () => {
  it('resolves on the first relay that accepts, gives each 3.5 s, and closes sockets it opened that never answered', async () => {
    vi.useFakeTimers();
    const closed: string[] = [];
    const pool: RelayPool = {
      publish: (relays) => relays.map((r) => (r === 'wss://fast' ? new Promise((res) => setTimeout(() => res('ok'), 200)) : new Promise<string>(() => undefined))),
      subscribe: () => ({ close: () => undefined }),
      listConnectionStatus: () => new Map([['wss://up', true]]),
      close: (rs) => void closed.push(...rs),
    };
    const p = raceRelays(pool, ['wss://stuck', 'wss://fast', 'wss://up'], {} as NostrEvent);
    await vi.advanceTimersByTimeAsync(250);
    expect(await p).toBe(true);
    await vi.advanceTimersByTimeAsync(OUTBOX.relayTimeoutMs);
    expect(closed).toEqual(['wss://stuck']);
    const none = raceRelays({ ...pool, publish: (relays) => relays.map(() => new Promise<string>(() => undefined)) }, ['wss://a'], {} as NostrEvent);
    await vi.advanceTimersByTimeAsync(OUTBOX.relayTimeoutMs + 1);
    expect(await none).toBe(false);
    vi.useRealTimers();
  });
});

describe('SMS fallback (D106)', () => {
  it('formats an sms: URI with readable coordinates and an encoded body; rejects non-numbers', () => {
    const uri = smsUri('+1 (555) 010-0199', 'Alex: SOS. Last position:', LAT, LNG)!;
    expect(uri.startsWith('sms:+15550100199?body=')).toBe(true);
    const body = decodeURIComponent(uri.slice(uri.indexOf('body=') + 5));
    expect(body).toBe(`Alex: SOS. Last position: ${LAT.toFixed(5)},${LNG.toFixed(5)} https://maps.google.com/?q=${LAT.toFixed(5)},${LNG.toFixed(5)}`);
    expect(uri).not.toContain(' ');
    expect(smsUri('5550100', 'x', null, null)).toBe('sms:5550100?body=x');
    expect(smsUri('call me', 'x', LAT, LNG)).toBeNull();
    expect(cleanPhone('12')).toBe('');
  });

  it('fires once, 90 s after arming, only when opted in with a number; disarmed by anything leaving the phone', () => {
    const s = new SmsFallback();
    s.arm(NOW);
    expect(s.dueAt()).toBe(NOW + OUTBOX.smsAfterMs);
    expect(s.take(NOW + 89_000, true, '5550100199')).toBe(false);
    expect(s.take(NOW + 91_000, false, '5550100199')).toBe(false);
    expect(s.take(NOW + 91_000, true, '')).toBe(false);
    expect(s.take(NOW + 91_000, true, '5550100199')).toBe(true);
    expect(s.take(NOW + 92_000, true, '5550100199')).toBe(false);
    expect(s.dueAt()).toBeNull();
    const d = new SmsFallback();
    d.arm(NOW);
    d.disarm();
    expect(d.take(NOW + 91_000, true, '5550100199')).toBe(false);
  });
});

describe('rows of a kind no longer queued', () => {
  it('are removed on load, not sent', async () => {
    const removed: string[] = [];
    const row = (id: string, kind: string) => ({ id, target: 't', kind, bytes: new Uint8Array(1), createdAt: 1000, attempts: 0, nextAt: 0 });
    const box = new DelayOutbox({ load: async () => [row('a', 'arrival'), row('s', 'sos')], put: async () => undefined, remove: async (id) => void removed.push(id) });
    await box.load(2000);
    expect(box.list().map((r) => r.id)).toEqual(['s']);
    expect(removed).toEqual(['a']);
  });
});
