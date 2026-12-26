import { beforeAll, describe, expect, it, vi } from 'vitest';
import { generateIdentity, initSodium, publicIdentity, replay, CircleAdmin, createInvite, signInviteShare, type RelayPool } from '@crewmap/p2p';
import sodium from 'libsodium-wrappers-sumo';

const kv = new Map<string, unknown>();
const logs = new Map<string, unknown[]>();
vi.mock('@crewmap/platform', () => ({ platform: {} }));
vi.mock('./db', () => ({
  kvGet: async (k: string, d: unknown) => (kv.has(k) ? kv.get(k) : d),
  kvSet: async (k: string, v: unknown) => void kv.set(k, v),
  loadCircleOps: async (id: string) => logs.get(id) ?? [],
  saveCircleOps: async (id: string, ops: unknown[]) => void logs.set(id, ops),
  deleteCircleData: async (id: string) => void logs.delete(id),
}));

const { CircleManager, invitesKey } = await import('./circle');
const pool: RelayPool = { publish: () => [Promise.resolve('ok')], subscribe: () => ({ close: () => undefined }) };

beforeAll(async () => {
  await initSodium(sodium as never);
});

describe('invites after an admin is removed (D162)', () => {
  it('the first removal after loading voids pending invites, and an old share of one stays refused', async () => {
    const [owner, inviter, evil] = [generateIdentity(), generateIdentity(), generateIdentity()];
    let ops = new CircleAdmin(owner).create('crew', 'o', 1);
    for (const who of [inviter, evil]) ops = [...ops, ...new CircleAdmin(owner).add(replay(ops, owner), publicIdentity(who), 'a', 2, 'admin')];
    const st = replay(ops, owner);
    logs.set(st.circleId, ops);
    // An honest admin shared an invite; the admin about to be removed kept a copy of the share.
    const share = signInviteShare(replay(ops, inviter), inviter, createInvite(replay(ops, inviter), inviter, Date.now(), []).pending)!;

    const crew = new CircleManager(owner, pool, () => null);
    await crew.load(st.circleId);
    await crew.receiveShare(share);
    expect(kv.get(invitesKey(st.circleId))).toHaveLength(1);

    await crew.remove(evil.deviceId);
    expect(kv.get(invitesKey(st.circleId))).toEqual([]);
    await crew.receiveShare(share);
    expect(kv.get(invitesKey(st.circleId))).toEqual([]);
    crew.stop();
  });

  it('a second admin action started before the first finished keeps the log valid', async () => {
    const [owner, a, b] = [generateIdentity(), generateIdentity(), generateIdentity()];
    let ops = new CircleAdmin(owner).create('crew', 'o', 1);
    for (const who of [a, b]) ops = [...ops, ...new CircleAdmin(owner).add(replay(ops, owner), publicIdentity(who), 'a', 2, 'admin')];
    const st = replay(ops, owner);
    logs.set(st.circleId, ops);
    const crew = new CircleManager(owner, pool, () => null);
    await crew.load(st.circleId);
    await Promise.all([crew.remove(a.deviceId), crew.rename('new'), crew.remove(b.deviceId)]);
    const after = replay(logs.get(st.circleId) as typeof ops, owner);
    expect([after.name, after.members.size]).toEqual(['new', 1]);
    crew.stop();
  });
});
