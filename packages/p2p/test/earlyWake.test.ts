import { describe, expect, it, vi } from 'vitest';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { utf8 } from '../src/crypto/sodium';
import { Router } from '../src/router';
import { TestNet, tick } from './net';

function setup() {
  const net = new TestNet();
  const [a, b] = [generateIdentity(), generateIdentity()];
  const admin = new CircleAdmin(a);
  let log: CircleOp[] = admin.create('Crew', 'A', Date.now());
  log = [...log, ...admin.add(replay(log, a), publicIdentity(b), 'B', Date.now())];
  const ping = vi.fn(async () => true);
  const st = replay(log, a);
  const router = new Router({
    self: a,
    circle: () => st,
    pool: net.pool(a.deviceId),
    publicRelays: ['wss://t'],
    retryMs: [60, 100],
    wake: { endpoint: async () => null, ping },
    wakeEndpointOf: (peer) => peer,
  });
  router.start(Math.floor(Date.now() / 1000) - 60);
  return { router, ping, b };
}

describe('early wake for acked sends', () => {
  it('pings a peer that has never been heard from at once, urgently, not after the ack timeout', async () => {
    const { router, ping, b } = setup();
    await router.sendTo(b.deviceId, 'emote', utf8('{"preset":"honkHonk"}'));
    expect(ping).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledWith(b.deviceId, true);
    router.stop();
  });

  it('does not ping a second time when the retry fires right after', async () => {
    const { router, ping, b } = setup();
    await router.sendTo(b.deviceId, 'emote', utf8('{"preset":"honkHonk"}'));
    await new Promise((r) => setTimeout(r, 200));
    await tick();
    expect(ping).toHaveBeenCalledTimes(1);
    router.stop();
  });

  it('does not wake a peer heard from moments ago; the retry still wakes it', async () => {
    const { router, ping, b } = setup();
    (router as unknown as { lastSeen: Map<string, number> }).lastSeen.set(b.deviceId, Date.now());
    await router.sendTo(b.deviceId, 'emote', utf8('{"preset":"honkHonk"}'));
    expect(ping).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 200));
    await tick();
    expect(ping).toHaveBeenCalledTimes(1);
    router.stop();
  });

  it('never pings for kinds that need no ack', async () => {
    const { router, ping, b } = setup();
    await router.sendTo(b.deviceId, 'presence', utf8('{}'));
    expect(ping).not.toHaveBeenCalled();
    router.stop();
  });
});
