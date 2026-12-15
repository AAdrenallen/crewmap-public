import { describe, expect, it } from 'vitest';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { utf8 } from '../src/crypto/sodium';
import { Router } from '../src/router';
import type { DirectLinks } from '../src/transport/types';
import { TestNet } from './net';

const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeDirect(dialed: string[]): DirectLinks {
  return {
    connected: () => [],
    send: () => false,
    onMessage: () => undefined,
    handleSignal: () => undefined,
    onSignal: () => undefined,
    connect: (p: string) => void dialed.push(p),
    disconnect: () => undefined,
    close: () => undefined,
  } as unknown as DirectLinks;
}

/** One-way live stream: `sender` streams presence-live, `viewer` only receives. Returns who the viewer dialed. */
async function viewerDials(sender: DeviceIdentity, viewer: DeviceIdentity): Promise<string[]> {
  const net = new TestNet();
  const admin = new CircleAdmin(sender);
  let log: CircleOp[] = admin.create('Crew', 'S', Date.now());
  log = [...log, ...admin.add(replay(log, sender), publicIdentity(viewer), 'V', Date.now())];
  const since = Math.floor(Date.now() / 1000) - 60;
  const dialed: string[] = [];
  const rs = new Router({ self: sender, circle: () => replay(log, sender), pool: net.pool(sender.deviceId), publicRelays: ['wss://t'], direct: fakeDirect([]) });
  const rv = new Router({ self: viewer, circle: () => replay(log, viewer), pool: net.pool(viewer.deviceId), publicRelays: ['wss://t'], direct: fakeDirect(dialed) });
  rs.start(since);
  rv.start(since);
  await rs.sendLive(viewer.deviceId, 'presence-live', utf8('{}'));
  await flush();
  rs.stop();
  rv.stop();
  return dialed;
}

describe('direct link dialing on one-way live traffic', () => {
  it('the receiving phone dials the sender whichever device id is lower', async () => {
    const [x, y] = [generateIdentity(), generateIdentity()];
    const [lo, hi] = x.deviceId < y.deviceId ? [x, y] : [y, x];
    expect(await viewerDials(lo, hi)).toEqual([lo.deviceId]);
    expect(await viewerDials(hi, lo)).toEqual([hi.deviceId]);
  });
});
