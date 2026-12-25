import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CircleAdmin,
  absorbLog,
  generateIdentity,
  mergeLogs,
  open,
  opHash,
  publicIdentity,
  replay,
  seal,
  utf8,
  MemoryPersistence,
  type CircleOp,
  type DeviceIdentity,
} from '../src/index';

// Deterministic generation (fixed seed); key material itself comes from libsodium's CSPRNG through the public API.
const SEED = 0x2b9a;
const NOW = 1_780_000_000_000;

type Action = { kind: 'add'; admin: boolean } | { kind: 'remove'; pick: number } | { kind: 'rotate' } | { kind: 'rename' };
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  fc.record({ kind: fc.constant('add' as const), admin: fc.boolean() }),
  fc.record({ kind: fc.constant('remove' as const), pick: fc.nat(50) }),
  fc.constant({ kind: 'rotate' as const }),
  fc.constant({ kind: 'rename' as const }),
);

function runActions(actions: Action[]) {
  const owner = generateIdentity();
  const admin = new CircleAdmin(owner);
  let log: CircleOp[] = admin.create('Crew', 'Owner', NOW);
  const members: DeviceIdentity[] = [];
  const removed: { id: DeviceIdentity; logLen: number }[] = [];
  let t = NOW;
  for (const a of actions) {
    t += 1000;
    const st = replay(log, owner);
    if (a.kind === 'add') {
      const m = generateIdentity();
      log = [...log, ...admin.add(st, publicIdentity(m), 'M', t, a.admin ? 'admin' : 'member')];
      members.push(m);
    } else if (a.kind === 'remove') {
      if (members.length === 0) continue;
      const [m] = members.splice(a.pick % members.length, 1);
      log = [...log, ...admin.remove(st, m!.deviceId, t)];
      removed.push({ id: m!, logLen: log.length });
    } else if (a.kind === 'rotate') log = [...log, ...admin.rotate(st, t)];
    else log = [...log, ...admin.rename(st, `C${t}`, t)];
  }
  return { owner, admin, log, members, removed };
}

describe('circle membership + key rotation invariants (fast-check)', () => {
  it('C1 all members replay to the same state; epoch keys are sealed to exactly the current members', () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 8 }), (acts) => {
        const { owner, log, members } = runActions(acts);
        const so = replay(log, owner);
        expect([...so.members.keys()].sort()).toEqual([owner.deviceId, ...members.map((m) => m.deviceId)].sort());
        const k = so.epochKeys.get(so.epoch)!;
        for (const m of members) {
          const sm = replay(log, m);
          expect(sm.head).toBe(so.head);
          expect(sm.epoch).toBe(so.epoch);
          expect(sm.epochKeys.get(sm.epoch)).toEqual(k);
        }
        const last = log[log.length - 1]!.body;
        if (last.type === 'epoch') expect(Object.keys(last.sealed).sort()).toEqual([...so.members.keys()].sort());
      }),
      { seed: SEED, numRuns: 40 },
    );
  });

  it('C2 removed members cannot decrypt any message sealed after their removal (old state or new log)', () => {
    fc.assert(
      fc.property(fc.array(actionArb, { minLength: 1, maxLength: 8 }), (acts) => {
        const { owner, log, removed } = runActions([{ kind: 'add', admin: false }, { kind: 'remove', pick: 0 }, ...acts]);
        const so = replay(log, owner);
        const wire = seal(so, owner, 'chat', utf8('after removal'), NOW + 1e6);
        expect(open(so, wire).sender).toBe(owner.deviceId);
        for (const r of removed) {
          const before = replay(log.slice(0, r.logLen - 2), r.id); // last state they legitimately held
          expect(() => open(before, wire)).toThrow();
          expect(() => open(replay(log, r.id), wire)).toThrow(); // even with the full public log
          // ... and current members reject anything they seal with their old key.
          if (before.epochKeys.has(before.epoch)) expect(() => open(so, seal(before, r.id, 'chat', utf8('x'), NOW))).toThrow();
        }
      }),
      { seed: SEED, numRuns: 30 },
    );
  }, 60_000);

  it('C3 mergeLogs is commutative on forks and on prefixes (every device picks the same log)', () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 5 }), fc.nat(3), fc.nat(3), (acts, x, y) => {
        const { owner, admin, log } = runActions(acts);
        const extend = (n: number, base: CircleOp[], tag: string) => {
          let l = base;
          for (let i = 0; i < n; i++) l = [...l, ...admin.rename(replay(l, owner), `${tag}${i}`, NOW + 9e6 + i)];
          return l;
        };
        const a = extend(x, log, 'a');
        const b = extend(y, log, 'b');
        const ab = mergeLogs(a, b, owner);
        const ba = mergeLogs(b, a, owner);
        expect(ab.map(opHash)).toEqual(ba.map(opHash));
        expect(mergeLogs(ab, ab, owner)).toBe(ab); // idempotent
      }),
      { seed: SEED, numRuns: 40 },
    );
  });

  it('C4 absorbLog: any suffix chunk that starts at or before our head brings us to the full log; re-absorbing is a no-op', () => {
    fc.assert(
      fc.property(fc.array(actionArb, { minLength: 1, maxLength: 6 }), fc.nat(), fc.nat(), (acts, i, j) => {
        const { owner, log } = runActions(acts);
        const oursLen = 1 + (i % log.length);
        const ours = log.slice(0, oursLen);
        const start = j % (oursLen + 1);
        const got = absorbLog(ours, log.slice(start), owner);
        if (oursLen === log.length) expect(got).toBeNull();
        else expect((got as CircleOp[]).map(opHash)).toEqual(log.map(opHash));
        expect(absorbLog(log, log.slice(start), owner)).toBeNull();
        if (oursLen + 1 < log.length) expect(absorbLog(ours, log.slice(oursLen + 1), owner)).toBe('gap');
      }),
      { seed: SEED, numRuns: 40 },
    );
  });
});

describe('Yjs circle doc merge invariants', () => {
  type Edit = { peer: number; op: 'set' | 'del' | 'push'; key: string; val: number };
  const editArb = fc.record({ peer: fc.nat(2), op: fc.constantFrom<Edit['op']>('set', 'del', 'push'), key: fc.constantFrom('a', 'b', 'c'), val: fc.integer() });

  it('Y1 updates commute: three peers applying all updates in any order converge to the same doc', () => {
    fc.assert(
      fc.property(fc.array(editArb, { maxLength: 30 }), fc.array(fc.nat(), { minLength: 3, maxLength: 3 }), (edits, seeds) => {
        const docs = [0, 1, 2].map((i) => {
          const d = new Y.Doc();
          d.clientID = i + 1;
          return d;
        });
        const updates: Uint8Array[] = [];
        docs.forEach((d) => d.on('update', (u: Uint8Array, origin: unknown) => origin !== 'remote' && updates.push(u)));
        for (const e of edits) {
          const d = docs[e.peer]!;
          if (e.op === 'set') d.getMap('m').set(e.key, e.val);
          else if (e.op === 'del') d.getMap('m').delete(e.key);
          else d.getArray('l').push([e.val]);
        }
        const replicas = seeds.map((s) => {
          const r = new Y.Doc();
          const order = updates.map((u, k) => ({ u, k: (k * 2654435761 + s) % 1000003 })).sort((p, q) => p.k - q.k);
          for (const { u } of order) Y.applyUpdate(r, u, 'remote');
          for (const { u } of order) Y.applyUpdate(r, u, 'remote'); // duplicates are harmless
          return JSON.stringify([Object.entries(r.getMap('m').toJSON()).sort(), r.getArray('l').toJSON()]); // key order is not semantic
        });
        expect(new Set(replicas).size).toBe(1);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('Y2 MemoryPersistence: load() after any interleaving of append/compact reproduces the doc', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(fc.integer(), fc.boolean()), { maxLength: 40 }), async (steps) => {
        const d = new Y.Doc();
        const p = new MemoryPersistence();
        d.on('update', (u: Uint8Array) => void p.append(u));
        for (const [v, compact] of steps) {
          d.getArray('l').push([v]);
          if (compact) await p.compact(Y.encodeStateAsUpdate(d));
        }
        const saved = await p.load();
        const r = new Y.Doc();
        if (saved) Y.applyUpdate(r, saved);
        expect(r.getArray('l').toJSON()).toEqual(d.getArray('l').toJSON());
      }),
      { seed: SEED, numRuns: 300 },
    );
  });
});
