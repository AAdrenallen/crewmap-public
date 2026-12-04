import { describe, expect, it } from 'vitest';
import { guestReceive, hostReceive, hostSnapshot, startHosting, type GuestSession, type HostSession, type MusicOp } from '@crewmap/shared/music';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { utf8 } from '../src/crypto/sodium';
import { companionKindAllowed, isCompanionKind, sealJson } from '../src/companions';
import { openMusic } from '../src/music';
import { BASELINE_CAPS, CAPS, LOCAL_CAPS, PROTOCOL_VERSION, capMask, peerSupports } from '../src/protocol';
import { KINDS, Router } from '../src/router';
import { DEFAULT_SHARING, type LocationShare } from '../src/sharing';
import { TestNet, tick } from './net';

const NOW = 1_790_000_000_000;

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

describe('music wire (D92)', () => {
  it('is a sealed, acked companion kind and a new capability bit (protocol 13)', () => {
    expect(KINDS.music).toMatchObject({ durable: true, ack: true, fn: 'presence' });
    expect(isCompanionKind('music')).toBe(true);
    expect(LOCAL_CAPS).toContain('musicQueue');
    expect(Object.values(CAPS).filter((b) => b === CAPS.musicQueue)).toHaveLength(1);
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(13);
    for (const location of ['exact', 'approx', 'city', 'hidden'] as LocationShare[]) expect(companionKindAllowed('music', { ...DEFAULT_SHARING, location })).toBe(true);
  });

  it('older builds are recognised as not supporting it', () => {
    const oldMask = capMask(LOCAL_CAPS.filter((c) => c !== 'musicQueue'));
    expect(peerSupports({ pv: 12, cp: oldMask }, 'musicQueue')).toBe(false);
    expect(peerSupports({ pv: 13, cp: capMask(LOCAL_CAPS) }, 'musicQueue')).toBe(true);
    expect(peerSupports({}, 'musicQueue')).toBe(BASELINE_CAPS.includes('musicQueue'));
  });

  it('is readable by the one recipient only; malformed or future ops give null', () => {
    const { ids } = crew(3);
    const [host, alex, sam] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const op: MusicOp = { v: 1, op: 'open', s: 'mq', t: NOW };
    const sealed = sealJson(alex.boxPk, op);
    expect(openMusic(alex, sealed)).toEqual(op);
    expect(openMusic(sam, sealed)).toBeNull();
    expect(openMusic(host, sealed)).toBeNull();
    expect(openMusic(alex, sealJson(alex.boxPk, { v: 1, op: 'shuffle', s: 'mq', t: NOW }))).toBeNull();
    expect(openMusic(alex, utf8('not sealed'))).toBeNull();
  });

  it('end to end over the relay: open → join → add → the guest sees the fair snapshot', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const host = phone(net, ids[0]!, log);
    const guest = phone(net, ids[1]!, log);
    let h: HostSession = startHosting('mq', host.id.deviceId, [guest.id.deviceId]);
    let g: GuestSession[] = [];
    const toGuest = (op: MusicOp) => host.router.sendTo(guest.id.deviceId, 'music', sealJson(guest.id.boxPk, op));
    const toHost = (op: MusicOp) => guest.router.sendTo(host.id.deviceId, 'music', sealJson(host.id.boxPk, op));
    guest.router.on('music', (m) => {
      const op = openMusic(guest.id, m.payload);
      if (op) g = guestReceive(g, m.sender, op, Date.now()).list;
    });
    host.router.on('music', (m) => {
      const op = openMusic(host.id, m.payload);
      if (!op) return;
      const r = hostReceive(h, m.sender, op, Date.now());
      h = r.h;
      if (r.effect.kind === 'changed' || r.effect.kind === 'joined') {
        const snap = hostSnapshot(h, Date.now());
        h = snap.h;
        void toGuest(snap.op);
      }
    });
    await toGuest({ v: 1, op: 'open', s: 'mq', t: Date.now() });
    await tick();
    expect(g[0]).toMatchObject({ s: 'mq', joined: false });
    await toHost({ v: 1, op: 'join', s: 'mq', t: Date.now() });
    await tick();
    await tick();
    expect(g[0]).toMatchObject({ joined: true, up: [] });
    await toHost({ v: 1, op: 'add', s: 'mq', t: Date.now(), song: { id: 's1', title: 'Hey Jude', artist: 'The Beatles', url: null } });
    await tick();
    await tick();
    expect(g[0]!.up).toEqual([{ id: 's1', by: guest.id.deviceId, title: 'Hey Jude', artist: 'The Beatles', url: null }]);
  });
});
