import { describe, expect, it } from 'vitest';
import { SosSession } from '@crewmap/shared/safety';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { open, seal } from '../src/crypto/envelope';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { KINDS } from '../src/router';
import { CAPS, LOCAL_CAPS } from '../src/protocol';
import { openSos, sealSos, sosRecipients } from '../src/sos';

const NOW = 1_780_000_000_000;

function crew() {
  const owner = generateIdentity();
  const alex = generateIdentity();
  const sam = generateIdentity();
  const admin = new CircleAdmin(owner);
  let log: CircleOp[] = admin.create('Crew', 'Owner', NOW);
  log = [...log, ...admin.add(replay(log, owner), publicIdentity(alex), 'Alex', NOW + 1)];
  log = [...log, ...admin.add(replay(log, owner), publicIdentity(sam), 'Sam', NOW + 2)];
  return { owner, alex, sam, admin, log };
}

const msg = () => new SosSession(() => 'sos-1').start(NOW + 100, 0.5)!;

describe('SOS wire (D73)', () => {
  it('is an acked, durable kind and an advertised capability', () => {
    expect(KINDS.sos).toMatchObject({ durable: true, ack: true });
    expect(LOCAL_CAPS).toContain('sos');
    expect(CAPS.sos).toBeGreaterThan(CAPS.memories);
  });

  it('is sealed to each crewmate only: another member or an outsider cannot read it', () => {
    const { owner, alex, sam, log } = crew();
    const rec = sosRecipients([replay(log, owner)], owner.deviceId);
    expect(rec.map((r) => r.deviceId).sort()).toEqual([alex.deviceId, sam.deviceId].sort());
    const toAlex = sealSos(rec.find((r) => r.deviceId === alex.deviceId)!.boxPk, msg());
    expect(openSos(alex, toAlex)).toMatchObject({ s: 'start', id: 'sos-1', bat: 0.5 });
    expect(openSos(sam, toAlex)).toBeNull();
    expect(openSos(generateIdentity(), toAlex)).toBeNull();
  });

  it('a removed member is not a recipient and cannot open the crew envelope either', () => {
    const { owner, alex, sam, admin, log } = crew();
    const samBefore = replay(log, sam);
    const log2 = [...log, ...admin.remove(replay(log, owner), sam.deviceId, NOW + 10)];
    const ownerAfter = replay(log2, owner);
    const rec = sosRecipients([ownerAfter], owner.deviceId);
    expect(rec.map((r) => r.deviceId)).toEqual([alex.deviceId]);
    const wire = seal(ownerAfter, owner, 'sos', sealSos(rec[0]!.boxPk, msg()), NOW + 11);
    expect(() => open(replay(log2, sam), wire)).toThrow();
    expect(() => open(samBefore, wire)).toThrow();
    expect(openSos(alex, open(replay(log2, alex), wire).payload)).toMatchObject({ id: 'sos-1' });
  });

  it('honours the recipient choice: unselected crews and people get nothing, removed members never', () => {
    const { owner, alex, sam, admin, log } = crew();
    const st = replay(log, owner);
    const ids = (p: Parameters<typeof sosRecipients>[2]) => sosRecipients([st], owner.deviceId, p).map((r) => r.deviceId).sort();
    expect(ids(undefined)).toEqual([alex.deviceId, sam.deviceId].sort());
    expect(ids({ people: { [sam.deviceId]: false } })).toEqual([alex.deviceId]);
    expect(ids({ crews: { [st.circleId]: false } })).toEqual([]);
    expect(ids({ crews: { [st.circleId]: false }, people: { [alex.deviceId]: true } })).toEqual([alex.deviceId]);
    const after = replay([...log, ...admin.remove(st, sam.deviceId, NOW + 10)], owner);
    expect(sosRecipients([after], owner.deviceId, { people: { [sam.deviceId]: true } }).map((r) => r.deviceId)).toEqual([alex.deviceId]);
  });

  it('dedupes recipients across crews and skips myself', () => {
    const a = crew();
    const st = replay(a.log, a.owner);
    expect(sosRecipients([st, st], a.owner.deviceId)).toHaveLength(2);
    expect(sosRecipients([replay(a.log, a.alex)], a.alex.deviceId).map((r) => r.deviceId)).not.toContain(a.alex.deviceId);
  });
});
