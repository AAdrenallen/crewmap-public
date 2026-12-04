import { describe, expect, it } from 'vitest';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { utf8 } from '../src/crypto/sodium';
import { KINDS, Router, type Outgoing } from '../src/router';
import { KIND_DURABLE, type Clock, type DirectLinks } from '../src/transport/types';
import { TestNet } from './net';

function setup(directUp: boolean) {
  const net = new TestNet();
  const [a, b] = [generateIdentity(), generateIdentity()];
  const admin = new CircleAdmin(a);
  let log: CircleOp[] = admin.create('Crew', 'A', Date.now());
  log = [...log, ...admin.add(replay(log, a), publicIdentity(b), 'B', Date.now())];
  let now = 1_780_000_000_000;
  const clock: Clock = { now: () => now, setTimeout: () => null, clearTimeout: () => undefined };
  const sentDirect: Uint8Array[] = [];
  const direct = {
    connected: () => (directUp ? [b.deviceId] : []),
    send: (_p: string, bytes: Uint8Array) => (sentDirect.push(bytes), true),
    onMessage: () => undefined,
    handleSignal: () => undefined,
    onSignal: () => undefined,
    connect: () => undefined,
    disconnect: () => undefined,
    close: () => undefined,
  } as unknown as DirectLinks;
  const st = replay(log, a);
  const router = new Router({ self: a, circle: () => st, pool: net.pool(a.deviceId), publicRelays: ['wss://t'], clock, direct });
  router.start(Math.floor(now / 1000) - 60);
  return { net, b, router, sentDirect, advance: (ms: number) => (now += ms) };
}

describe('co-pilot live stream (D107)', () => {
  it('is an ephemeral kind: never acked, stored or outboxed', () => {
    expect(KINDS['copilot-sync']).toMatchObject({ durable: false, ack: false, ttlS: 0 });
  });

  it('goes over the direct link only when one is open, with no relay copy and no retry', async () => {
    const { net, b, router, sentDirect } = setup(true);
    const out: Outgoing[] = [];
    router.onOutgoing((o) => out.push(o));
    for (let i = 0; i < 5; i++) expect(await router.sendLive(b.deviceId, 'copilot-sync', utf8('{}'))).toBe('direct');
    expect(sentDirect).toHaveLength(5);
    expect(net.published).toHaveLength(0);
    expect(router.queued).toBe(0);
    expect(out).toHaveLength(0);
    router.stop();
  });

  it('without a direct link: at most one non-stored relay event per 10 s, the rest dropped', async () => {
    const { net, b, router, advance } = setup(false);
    expect(await router.sendLive(b.deviceId, 'copilot-sync', utf8('{}'))).toBe('relay');
    advance(1500);
    expect(await router.sendLive(b.deviceId, 'copilot-sync', utf8('{}'))).toBe('dropped');
    advance(8600);
    expect(await router.sendLive(b.deviceId, 'copilot-sync', utf8('{}'))).toBe('relay');
    expect(net.published).toHaveLength(2);
    for (const ev of net.published) {
      expect(ev.kind).not.toBe(KIND_DURABLE);
      expect(ev.tags.some((t) => t[0] === 'expiration')).toBe(false);
    }
    expect(router.queued).toBe(0);
    // Acked / durable kinds cannot use the live path.
    expect(await router.sendLive(b.deviceId, 'drive-along', utf8('{}'))).toBe('dropped');
    router.stop();
  });
});
