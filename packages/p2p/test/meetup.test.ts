import { describe, expect, it } from 'vitest';
import { haversineM } from '@crewmap/shared/geo';
import { inviteOp, organizerReceive, startOrganizing, type MeetOp } from '@crewmap/shared/meetup';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { utf8 } from '../src/crypto/sodium';
import { companionKindAllowed, isCompanionKind, sealJson } from '../src/companions';
import { meetupJoin, openMeetup } from '../src/meetup';
import { BASELINE_CAPS, CAPS, LOCAL_CAPS, PROTOCOL_VERSION, capMask, peerSupports } from '../src/protocol';
import { KINDS, Router } from '../src/router';
import { DEFAULT_SHARING, SHARE_CELL_M, type LocationShare } from '../src/sharing';
import { TestNet, tick } from './net';

const NOW = 1_790_000_000_000;
// A public landmark (Trois-Rivières, downtown).
const FIX = { lat: 46.34312, lng: -72.54227, acc: 8, t: NOW + 12_345 };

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

describe('meetup wire (D86)', () => {
  it('is a sealed, acked companion kind and a new capability bit (protocol 12)', () => {
    expect(KINDS.meetup).toMatchObject({ durable: true, ack: true, fn: 'presence' });
    expect(isCompanionKind('meetup')).toBe(true);
    expect(LOCAL_CAPS).toContain('meetup');
    expect(CAPS.meetup).toBe(65536);
    expect(Object.values(CAPS).filter((b) => b === CAPS.meetup)).toHaveLength(1);
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(12);
  });

  it('older builds are recognised as not supporting it; unknown stays "try"', () => {
    const oldMask = capMask(LOCAL_CAPS.filter((c) => c !== 'meetup'));
    expect(peerSupports({ pv: 11, cp: oldMask }, 'meetup')).toBe(false);
    expect(peerSupports({ pv: 12, cp: capMask(LOCAL_CAPS) }, 'meetup')).toBe(true);
    expect(peerSupports({}, 'meetup')).toBe(BASELINE_CAPS.includes('meetup'));
    expect(peerSupports(null, 'meetup')).toBeNull();
  });

  it('any crew may carry it: the invite has no location and the join is coarsened per policy', () => {
    for (const location of ['exact', 'approx', 'city', 'hidden'] as LocationShare[]) expect(companionKindAllowed('meetup', { ...DEFAULT_SHARING, location })).toBe(true);
  });

  it('join precision follows my sharing policy toward the organizer', () => {
    const exact = meetupJoin('m1', FIX, { location: 'exact' })!;
    expect(exact).toEqual({ v: 1, op: 'join', id: 'm1', t: FIX.t, lat: FIX.lat, lng: FIX.lng, acc: 8, prec: 'p' });
    for (const [location, prec] of [
      ['approx', 'a'],
      ['city', 'c'],
    ] as const) {
      const j = meetupJoin('m1', FIX, { location })!;
      expect(j.prec).toBe(prec);
      const cell = SHARE_CELL_M[location];
      expect(j.acc).toBeGreaterThanOrEqual(cell / 2);
      expect(haversineM(j, FIX)).toBeGreaterThan(0);
      expect(haversineM(j, FIX)).toBeLessThan(cell);
      expect(j.t % 60_000).toBe(0);
      // Same grid as presence: two fixes in one cell give the same point.
      expect(meetupJoin('m1', { ...FIX, lat: FIX.lat + 0.00001 }, { location })).toMatchObject({ lat: j.lat, lng: j.lng });
    }
    expect(meetupJoin('m1', FIX, { location: 'hidden' })).toBeNull();
  });

  it('is readable by the one recipient only; malformed payloads give null', () => {
    const { ids } = crew(3);
    const [org, alex, sam] = ids as [DeviceIdentity, DeviceIdentity, DeviceIdentity];
    const op: MeetOp = { v: 1, op: 'invite', id: 'm1', t: NOW, until: NOW + 120_000 };
    const sealed = sealJson(alex.boxPk, op);
    expect(openMeetup(alex, sealed)).toEqual(op);
    expect(openMeetup(sam, sealed)).toBeNull();
    expect(openMeetup(org, sealed)).toBeNull();
    expect(openMeetup(alex, sealJson(alex.boxPk, { v: 1, op: 'join', id: 'm1', t: NOW, lat: 200, lng: 0, acc: 1, prec: 'p' }))).toBeNull();
    expect(openMeetup(alex, utf8('not sealed'))).toBeNull();
  });

  it('end to end over the relay: invite → join → the organizer sees a joined member with the coarse position', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const a = phone(net, ids[0]!, log);
    const b = phone(net, ids[1]!, log);
    let s = startOrganizing('m1', [b.id.deviceId], [], Date.now());
    const invites: MeetOp[] = [];
    b.router.on('meetup', (m) => {
      const op = openMeetup(b.id, m.payload);
      if (op) invites.push(op);
    });
    a.router.on('meetup', (m) => {
      const op = openMeetup(a.id, m.payload);
      if (op) s = organizerReceive(s, m.sender, op, Date.now()).s;
    });
    await a.router.sendTo(b.id.deviceId, 'meetup', sealJson(b.id.boxPk, inviteOp(s)));
    await tick();
    expect(invites[0]).toMatchObject({ op: 'invite', id: 'm1' });
    const join = meetupJoin('m1', { ...FIX, t: Date.now() }, { location: 'approx' })!;
    await b.router.sendTo(a.id.deviceId, 'meetup', sealJson(a.id.boxPk, join));
    await tick();
    expect(s.members[0]).toMatchObject({ id: b.id.deviceId, status: 'joined', pos: { prec: 'a', lat: join.lat, lng: join.lng } });
  });

  it('a newer op or extra fields from a future build are ignored, not misread', () => {
    const { ids } = crew(2);
    const alex = ids[1]!;
    expect(openMeetup(alex, sealJson(alex.boxPk, { v: 1, op: 'reschedule', id: 'm1', t: NOW }))).toBeNull();
    expect(openMeetup(alex, sealJson(alex.boxPk, { v: 2, op: 'invite', id: 'm1', t: NOW, until: NOW + 1 }))).toBeNull();
    expect(openMeetup(alex, sealJson(alex.boxPk, { v: 1, op: 'decline', id: 'm1', t: NOW, why: 'busy' }))).toEqual({ v: 1, op: 'decline', id: 'm1', t: NOW });
  });
});
