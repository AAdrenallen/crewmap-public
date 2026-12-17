import { describe, expect, it, vi } from 'vitest';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { utf8 } from '../src/crypto/sodium';
import { Router, sentinelRelays, wakesFromSentinel } from '../src/router';
import { DEFAULT_TRANSPORT_CONFIG, type DirectLinks, type RelayPool, type TransportConfig } from '../src/transport/types';
import { TestNet, tick } from './net';

const PUB = ['wss://a', 'wss://b', 'wss://c'];
const PC = ['wss://pc'];

function spyPool(inner: RelayPool) {
  const subs: string[][] = [];
  const pubs: string[][] = [];
  const pool: RelayPool = {
    ...inner,
    subscribe: (relays, f, p) => {
      subs.push([...relays]);
      return inner.subscribe(relays, f, p);
    },
    publish: (relays, ev) => {
      pubs.push([...relays]);
      return inner.publish(relays, ev);
    },
  };
  return { pool, subs, pubs };
}

function setup() {
  const net = new TestNet();
  const [a, b] = [generateIdentity(), generateIdentity()];
  const admin = new CircleAdmin(a);
  let log: CircleOp[] = admin.create('Crew', 'A', Date.now());
  log = [...log, ...admin.add(replay(log, a), publicIdentity(b), 'B', Date.now())];
  const stA = replay(log, a);
  const stB = replay(log, b);
  const spy = spyPool(net.pool(a.deviceId));
  const directClose = vi.fn();
  const direct = {
    onMessage: () => undefined,
    onSignal: () => undefined,
    handleSignal: () => undefined,
    connect: vi.fn(),
    connected: () => [],
    send: () => false,
    close: directClose,
  } as unknown as DirectLinks;
  const ra = new Router({ self: a, circle: () => stA, pool: spy.pool, publicRelays: PUB, pcRelays: PC, retryMs: [5000], direct });
  const rb = new Router({ self: b, circle: () => stB, pool: net.pool(b.deviceId), publicRelays: PUB, retryMs: [5000] });
  const since = Math.floor(Date.now() / 1000) - 60;
  ra.start(since);
  rb.start(since);
  return { ra, rb, a, b, spy, directClose, direct, since };
}

describe('sentinel relay choice', () => {
  const all = (m: 'p2p' | 'relay'): TransportConfig =>
    Object.fromEntries(Object.keys(DEFAULT_TRANSPORT_CONFIG).map((k) => [k, m])) as unknown as TransportConfig;

  it('keeps public relay[0] when every function is p2p', () => {
    expect(sentinelRelays(all('p2p'), PUB, PC)).toEqual(['wss://a']);
  });
  it('keeps only the PC relay when every function uses it', () => {
    expect(sentinelRelays(all('relay'), PUB, PC)).toEqual(['wss://pc']);
  });
  it('keeps one of each with a mixed config (two sockets: senders split traffic by mode)', () => {
    const mixed = { ...all('p2p'), sync: 'relay' } as TransportConfig;
    expect(sentinelRelays(mixed, PUB, PC)).toEqual(['wss://a', 'wss://pc']);
  });
  it('fails over to the next public relay, wrapping around', () => {
    expect(sentinelRelays(all('p2p'), PUB, PC, 1)).toEqual(['wss://b']);
    expect(sentinelRelays(all('p2p'), PUB, PC, 3)).toEqual(['wss://a']);
  });
  it('wakes the radio for acked kinds and viewer demand, never for presence, sync or acks', () => {
    for (const k of ['emote', 'chat', 'sos', 'where-ask', 'loc-request', 'check-in']) expect(wakesFromSentinel(k)).toBe(true);
    // A viewer's 'watch' (renewed every 2 min while their app is open) is served by presence on the sentinel; widening would cost more than it saves.
    expect(wakesFromSentinel('watch')).toBe(false);
    for (const k of ['presence', 'presence-live', 'sync-update', 'sync-sv', 'ack', 'hazards', 'nope']) expect(wakesFromSentinel(k)).toBe(false);
  });
});

describe('router sentinel mode', () => {
  it('narrows subscriptions and publishes to one relay, closes direct links, still receives and acks', async () => {
    const { ra, rb, a, b, spy, directClose, since } = setup();
    const woke: string[] = [];
    ra.onSentinelWake((k) => woke.push(k));
    const got = vi.fn();
    ra.on('emote', got);
    ra.enterSentinel(since);
    expect(ra.inSentinel).toBe(true);
    expect(directClose).toHaveBeenCalled();
    expect(spy.subs.at(-1)).toEqual(['wss://a']);
    const acked = new Promise<boolean>((r) => rb.onDelivery((d) => r(d.ok)));
    await rb.sendTo(a.deviceId, 'emote', utf8('{"preset":"honkHonk"}'));
    await tick();
    expect(got).toHaveBeenCalledTimes(1);
    expect(woke).toEqual(['emote']);
    expect(await acked).toBe(true);
    // The ack went out on the sentinel relay only: the pool never reopens the others.
    expect(spy.pubs.length).toBeGreaterThan(0);
    for (const p of spy.pubs) expect(p).toEqual(['wss://a']);
    expect(b.deviceId).toBeTruthy();
    ra.stop();
    rb.stop();
  });

  it('does not wake for plain presence and never dials WebRTC while narrowed', async () => {
    const { ra, rb, a, direct, since } = setup();
    const woke = vi.fn();
    ra.onSentinelWake(woke);
    ra.enterSentinel(since);
    await rb.sendTo(a.deviceId, 'presence', utf8('{}'));
    await rb.sendTo(a.deviceId, 'presence-live', utf8('{}'));
    await tick();
    expect(woke).not.toHaveBeenCalled();
    expect(direct.connect).not.toHaveBeenCalled();
    ra.stop();
    rb.stop();
  });

  it('widens back to every relay, and day rollover / catch-up resubscribes stay narrowed meanwhile', () => {
    const { ra, rb, spy, since } = setup();
    ra.enterSentinel(since);
    ra.resubscribe(since);
    expect(spy.subs.at(-1)).toEqual(['wss://a']);
    ra.failoverSentinel(since);
    expect(spy.subs.at(-1)).toEqual(['wss://b']);
    ra.exitSentinel(since);
    expect(ra.inSentinel).toBe(false);
    expect(spy.subs.at(-1)).toEqual(PUB);
    ra.stop();
    rb.stop();
  });
});
