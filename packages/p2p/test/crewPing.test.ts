import { describe, expect, it } from 'vitest';
import { parseCrewPingOp, summarizeCrewPing } from '@crewmap/shared/companions';
import { openJson } from '../src/companions';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { CrewPingSender, type CrewPingRun } from '../src/crewPing';
import { LOCAL_CAP_MASK, PROTOCOL_VERSION, capMask } from '../src/protocol';
import { Router } from '../src/router';
import { TestNet, tick } from './net';

function crew(n: number) {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log: CircleOp[] = admin.create('Crew', 'P0', Date.now());
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, Date.now())];
  return { ids, log };
}

function phone(net: TestNet, id: DeviceIdentity, log: CircleOp[]) {
  const st = replay(log, id);
  const router = new Router({ self: id, circle: () => st, pool: net.pool(id.deviceId), publicRelays: ['wss://t'], retryMs: [50, 100] });
  router.start(Math.floor(Date.now() / 1000) - 60);
  return { id, st, router };
}

const KEY = generateIdentity().boxPk;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 60 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('ping crew sender (D139)', () => {
  it('alerts capable crewmates over the acked path; older builds get the refresh only; no key = unreachable', async () => {
    const net = new TestNet();
    const { ids, log } = crew(4);
    const [a, b, c, d] = ids.map((id) => phone(net, id, log));
    const pings: string[] = [];
    for (const p of [b!, c!, d!]) {
      p.router.on('where-ask', (m) => {
        const op = parseCrewPingOp(openJson(p.id, m.payload));
        if (op) pings.push(`${p.id.deviceId}:${op.c}`);
      });
    }
    const keys = new Map(ids.map((i) => [i.deviceId, i.boxPk]));
    // c runs an older build (no crewPing bit); d is known to us but has no box key yet.
    const protocols: Record<string, { pv: number; cp: number }> = {
      [b!.id.deviceId]: { pv: PROTOCOL_VERSION, cp: LOCAL_CAP_MASK },
      [c!.id.deviceId]: { pv: 17, cp: capMask(['chat', 'askWhere', 'ring']) },
    };
    let n = 0;
    const sender = new CrewPingSender({
      sendTo: (_crew, peer, payload) => a!.router.sendTo(peer, 'where-ask', payload),
      boxPkOf: (peer) => (peer === d!.id.deviceId ? null : (keys.get(peer) ?? null)),
      protocolOf: (peer) => protocols[peer] ?? null,
      now: () => Date.now(),
      newId: () => `p${n++}`,
    });
    a!.router.onDelivery((r) => sender.onDelivery(r));
    const changes: CrewPingRun[] = [];
    sender.onChange((r) => changes.push(r));
    const run = await sender.ping('crew1', ids.map((i) => i.deviceId), a!.id.deviceId);
    expect(run).not.toBe('wait');
    await until(() => sender.run('crew1')?.peers[b!.id.deviceId] === 'delivered');
    const peers = sender.run('crew1')!.peers;
    expect(peers).toEqual({ [b!.id.deviceId]: 'delivered', [c!.id.deviceId]: 'old', [d!.id.deviceId]: 'unreachable' });
    expect(pings).toEqual([`${b!.id.deviceId}:crew1`]);
    const s = summarizeCrewPing(peers);
    expect([s.total, s.delivered, s.waiting, s.old.length, s.unreachable.length]).toEqual([3, 1, 0, 1, 1]);
    expect(changes.length).toBeGreaterThan(1);
    // Per-crew gap.
    expect(await sender.ping('crew1', ids.map((i) => i.deviceId), a!.id.deviceId)).toBe('wait');
  });

  it('an offline crewmate stays "waiting" (relay holds it), then turns delivered when it comes back', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [a, b] = ids.map((id) => phone(net, id, log));
    let got = 0;
    b!.router.on('where-ask', () => got++);
    net.online.set(b!.id.deviceId, false);
    const sender = new CrewPingSender({
      sendTo: (_c, peer, payload) => a!.router.sendTo(peer, 'where-ask', payload),
      boxPkOf: () => b!.id.boxPk,
      protocolOf: () => null,
      now: () => Date.now(),
      newId: () => 'p1',
    });
    a!.router.onDelivery((r) => sender.onDelivery(r));
    await sender.ping('c', [a!.id.deviceId, b!.id.deviceId], a!.id.deviceId);
    await tick();
    expect(sender.run('c')!.peers[b!.id.deviceId]).toBe('waiting');
    net.online.set(b!.id.deviceId, true);
    (b!.router as unknown as { o: { pool: { reconnect(): void } } }).o.pool.reconnect();
    await until(() => sender.run('c')!.peers[b!.id.deviceId] === 'delivered');
    expect(got).toBe(1);
    expect(sender.run('c')!.peers[b!.id.deviceId]).toBe('delivered');
  });

  it('a failed delivery report marks the crewmate unreachable; a late failure never downgrades delivered', () => {
    let env = 0;
    const sender = new CrewPingSender({
      sendTo: async () => `env${env++}`,
      boxPkOf: () => KEY,
      protocolOf: () => null,
      now: () => 1_000_000,
      newId: () => 'p',
    });
    return sender.ping('c', ['me', 'x', 'y'], 'me').then(() => {
      sender.onDelivery({ id: 'env0', kind: 'where-ask', to: 'x', ok: false, latencyMs: 1, attempts: 3 });
      sender.onDelivery({ id: 'env1', kind: 'where-ask', to: 'y', ok: true, latencyMs: 1, attempts: 1 });
      sender.onDelivery({ id: 'env1', kind: 'where-ask', to: 'y', ok: false, latencyMs: 1, attempts: 1 });
      expect(sender.run('c')!.peers).toEqual({ x: 'unreachable', y: 'delivered' });
    });
  });

  it('an ack that beats sendTo (fast direct link) still counts', async () => {
    let deliver: (() => void) | null = null;
    const sender = new CrewPingSender({
      sendTo: async () => {
        deliver?.();
        return 'envX';
      },
      boxPkOf: () => KEY,
      protocolOf: () => null,
      now: () => 5,
      newId: () => 'p',
    });
    deliver = () => sender.onDelivery({ id: 'envX', kind: 'where-ask', to: 'x', ok: true, latencyMs: 1, attempts: 1 });
    await sender.ping('c', ['x'], 'me');
    expect(sender.run('c')!.peers).toEqual({ x: 'delivered' });
  });
});
