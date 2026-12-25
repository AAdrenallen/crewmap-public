import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeAvatar, randomAvatar } from '../src/avatar';
import { applyOp, inviteOp, newSession, type DriveAlongSession } from '../src/companions/session';
import { TripDetector, type TripDetectorEvent } from '../src/driving/tripDetector';
import { DRIVING_THRESHOLDS } from '../src/driving/thresholds';
import { MUSIC } from '../src/music/thresholds';
import { pickMatch } from '../src/music/match';
import { addItem, emptyQueue, next, upcoming, type MusicQueue } from '../src/music/queue';
import { guestReceive, hostNext, hostReceive, hostSnapshot, hostTake, restoreHost, startHosting, type GuestSession } from '../src/music/session';
import { computeStats, EMPTY_LIFETIME, foldLifetime, mergeLifetime, recordBadges, type TripSummary, type WalkSummary } from '../src/stats';

/** Invariants added 2026-12-21 (docs/INVARIANTS.md). `exhaustive` tests enumerate every case of the stated model. */
const SEED = 20261221;
const T0 = Date.UTC(2026, 5, 15, 12);
const DAY = 86_400_000;

describe('TD trip state machine', () => {
  const th = DRIVING_THRESHOLDS.trip;
  // Legs of steady behaviour, so trips really start and end, with gaps, bad fixes, clock steps back and activity noise.
  const leg = fc.record({
    n: fc.integer({ min: 1, max: 60 }),
    dt: fc.constantFrom(1, 5, 15, 60, 400, 700),
    speed: fc.constantFrom(null, 0, 0.8, 1.6, 3, 7, 14, 33),
    act: fc.constantFrom(null, 'automotive', 'walking', 'still'),
    bad: fc.integer({ min: 0, max: 9 }),
    back: fc.boolean(),
    tick: fc.boolean(),
  });

  it('TD1 every trip is started, then points, then exactly one end or discard; trips never overlap and their points are ordered and inside them', () => {
    let trips = 0;
    fc.assert(
      fc.property(fc.array(leg, { minLength: 1, maxLength: 12 }), (legs) => {
        const d = new TripDetector();
        const events: TripDetectorEvent[] = [];
        let t = T0;
        let lat = 45.5;
        for (const l of legs) {
          if (l.act) d.onActivity({ t, activity: l.act as 'still', confidence: 90 });
          for (let i = 0; i < l.n; i++) {
            t += l.dt * 1000;
            lat += ((l.speed ?? 10) * l.dt) / 111_320;
            events.push(...d.onLocation({ t: l.back && i === 3 ? t - 5000 : t, lat, lng: -73.6, accuracy: i % 10 < l.bad - 7 ? 200 : 8, speed: l.speed, heading: 0 }));
            if (l.tick) events.push(...d.tick(t + 1000));
          }
        }
        events.push(...d.flush());
        let open: number | null = null;
        let lastEnd = -Infinity;
        for (const e of events) {
          if (e.type === 'started') {
            expect(open).toBeNull();
            expect(e.startedAt).toBeGreaterThan(lastEnd);
            open = e.startedAt;
          } else expect(open).not.toBeNull();
          if (e.type === 'ended') {
            trips++;
            expect(e.startedAt).toBe(open);
            expect((e.endedAt - e.startedAt) / 1000).toBeGreaterThanOrEqual(th.minDurationS);
            expect(e.distanceM).toBeGreaterThanOrEqual(th.minDistanceM);
            expect(e.points.every((p, i) => i === 0 || p.t > e.points[i - 1]!.t)).toBe(true);
            expect(e.points[0]!.t).toBe(e.startedAt);
            expect(e.points.some((p) => p.t === e.endedAt)).toBe(true);
            lastEnd = e.endedAt;
          }
          if (e.type === 'ended' || e.type === 'discarded') open = null;
        }
        expect(open).toBeNull();
        expect(d.currentState).not.toBe('driving');
      }),
      { seed: SEED, numRuns: 500 },
    );
    // The generator must actually produce trips, or the property says nothing.
    expect(trips).toBeGreaterThan(100);
  }, 30_000);
});

describe('LT retention and lifetime totals', () => {
  const tripArb = fc.record({ ago: fc.integer({ min: 0, max: 400 * 24 }), km: fc.integer({ min: 1, max: 400 }), score: fc.option(fc.integer({ min: 0, max: 100 })), passenger: fc.boolean(), top: fc.integer({ min: 20, max: 160 }), brakes: fc.integer({ min: 0, max: 4 }) });
  const toTrip = (x: { ago: number; km: number; score: number | null; passenger: boolean; top: number; brakes: number }, i: number): TripSummary => {
    const startedAt = T0 - x.ago * 3600_000;
    return { id: `t${i}`, startedAt, endedAt: startedAt + 600_000, distanceM: x.km * 1000, durationS: 600, topSpeedKph: x.top, avgSpeedKph: 50, score: x.score, passenger: x.passenger, events: x.brakes ? { hardBrake: x.brakes } : {} };
  };
  type State = { trips: TripSummary[]; walks: WalkSummary[]; lifetime: typeof EMPTY_LIFETIME };
  const all = (s: State) => computeStats({ ...s, visits: [] }, 'all', T0, 0);
  // As db.purgeOlderThan: record badges, fold what goes, drop it.
  const purge = (s: State, cutoff: number): State => ({
    lifetime: foldLifetime(recordBadges(s.lifetime, all(s).badges, T0), s.trips.filter((t) => t.endedAt < cutoff), s.walks.filter((w) => w.endedAt < cutoff), cutoff),
    trips: s.trips.filter((t) => t.endedAt >= cutoff),
    walks: s.walks.filter((w) => w.endedAt >= cutoff),
  });
  const same = (a: ReturnType<typeof all>, b: ReturnType<typeof all>) => {
    expect([a.trips, a.avgScore, a.topSpeedKph, a.events, a.longestTrip?.km ?? null]).toEqual([b.trips, b.avgScore, b.topSpeedKph, b.events, b.longestTrip?.km ?? null]);
    // Shown to 0.1 km: a total ending in exactly .x5 may round either way after the sums are added in another order.
    expect(Math.abs(a.drivenKm - b.drivenKm)).toBeLessThan(0.101);
    expect(Math.abs(a.walkedKm - b.walkedKm)).toBeLessThan(0.101);
  };
  const walkArb = fc.record({ ago: fc.integer({ min: 0, max: 400 * 24 }), m: fc.integer({ min: 100, max: 20_000 }) });

  it('LT1 any sequence of purges (retention changed up and down) keeps the all-time totals and every earned badge', () => {
    fc.assert(
      fc.property(fc.array(tripArb, { maxLength: 25 }), fc.array(walkArb, { maxLength: 8 }), fc.array(fc.integer({ min: 0, max: 400 }), { minLength: 1, maxLength: 5 }), (ts, ws, days) => {
        let s: State = { trips: ts.map(toTrip), walks: ws.map((w) => ({ startedAt: T0 - w.ago * 3600_000, endedAt: T0 - w.ago * 3600_000 + 600_000, distanceM: w.m, kind: 'walk' as const })), lifetime: EMPTY_LIFETIME };
        const before = all(s);
        for (const d of days) s = purge(s, T0 - d * DAY);
        const after = all(s);
        same(after, before);
        for (const b of before.badges) expect(after.badges).toContain(b);
      }),
      { seed: SEED, numRuns: 400 },
    );
  });

  it('LT2 restoring an older backup of the same phone counts nothing twice, whichever side purged more', () => {
    fc.assert(
      fc.property(fc.array(tripArb, { maxLength: 20 }), fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 400 }), (ts, da, db) => {
        const full: State = { trips: ts.map(toTrip), walks: [], lifetime: EMPTY_LIFETIME };
        const phone = purge(full, T0 - da * DAY);
        const backup = purge(full, T0 - db * DAY);
        const lifetime = mergeLifetime(phone.lifetime, backup.lifetime);
        const rows = new Map([...phone.trips, ...backup.trips].filter((t) => t.endedAt >= lifetime.before).map((t) => [t.id, t]));
        same(all({ trips: [...rows.values()], walks: [], lifetime }), all(full));
      }),
      { seed: SEED, numRuns: 400 },
    );
  });
});

describe('MQ music queue', () => {
  it('MQ1 fair turns (exhaustive: every sequence of 8 steps over 3 people and "next"): nobody is passed more than twice by anyone, and songs of one person keep their order', () => {
    const people = ['a', 'b', 'c'];
    let checked = 0;
    const walk = (q: MusicQueue, depth: number, n: number, passed: Record<string, Record<string, number>>, played: Record<string, number>) => {
      if (depth === 0) {
        checked++;
        const up = upcoming(q);
        if (up.length !== q.items.length || new Set(up.map((i) => i.id)).size !== up.length) throw new Error('upcoming lost a song');
        return;
      }
      for (const u of people) {
        const r = addItem(q, u, { title: `s${n}`, artist: 'x' }, `i${n}`, T0 + n * 60_000);
        const starts = !q.items.some((i) => i.by === u);
        walk(r.q, depth - 1, n + 1, starts ? { ...passed, [u]: {} } : passed, played);
      }
      const r = next(q);
      if (!r.item) return;
      const by = r.item.by;
      const at = Number(r.item.id.slice(1));
      if (at < (played[by] ?? -1)) throw new Error('order within one person broken');
      const p2: typeof passed = { ...passed, [by]: {} };
      for (const w of new Set(r.q.items.map((i) => i.by))) {
        if (w === by) continue;
        const c = (passed[w]?.[by] ?? 0) + 1;
        if (c > 2) throw new Error(`${w} was passed ${c} times by ${by}`);
        p2[w] = { ...passed[w], [by]: c };
      }
      walk(r.q, depth - 1, n, p2, { ...played, [by]: at });
    };
    walk(emptyQueue(), 8, 0, {}, {});
    expect(checked).toBeGreaterThan(20_000);
  }, 30_000);

  it('MQ2 host and guests agree after any run of adds, removes, skips, app restarts and snapshots arriving in any order', () => {
    const step = fc.oneof(
      fc.record({ k: fc.constant('add' as const), who: fc.nat(3), n: fc.nat(40) }),
      fc.record({ k: fc.constant('remove' as const), who: fc.nat(3), n: fc.nat(40) }),
      fc.record({ k: fc.constantFrom('next' as const, 'take' as const, 'restart' as const), who: fc.nat(3), n: fc.nat(40) }),
    );
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), fc.nat(), (steps, salt) => {
        const guests = ['g0', 'g1', 'g2'];
        let h = startHosting('s', 'host', guests);
        for (const g of guests) h = hostReceive(h, g, { v: 1, op: 'join', s: 's', t: T0 } as never, T0).h;
        const ops: Parameters<typeof guestReceive>[2][] = [];
        const added = new Set<string>();
        steps.forEach((s, i) => {
          const from = ['host', ...guests][s.who]!;
          const now = T0 + i * 30_000;
          if (s.k === 'add' && from !== 'host') {
            const id = `id${i}`;
            const r = hostReceive(h, from, { v: 1, op: 'add', s: 's', t: now, song: { id, by: from, title: `t${s.n}`, artist: 'x', url: null } } as never, now);
            h = r.h;
            if (r.effect.kind === 'changed') added.add(id);
          } else if (s.k === 'remove' && from !== 'host') {
            const it = h.queue.items[s.n % Math.max(1, h.queue.items.length)];
            const r = hostReceive(h, from, { v: 1, op: 'remove', s: 's', t: now, id: it?.id ?? 'none' } as never, now);
            if (it) expect(r.effect.kind === 'changed').toBe(it.by === from);
            h = r.h;
          } else if (s.k === 'next') h = hostNext(h).h;
          else if (s.k === 'take') h = hostTake(h, h.queue.items[s.n % Math.max(1, h.queue.items.length)]?.id ?? '').h;
          else if (s.k === 'restart') h = restoreHost(JSON.parse(JSON.stringify({ h, at: now })), 'host', now)!;
          expect(new Set(h.queue.items.map((x) => x.id)).size).toBe(h.queue.items.length);
          expect(h.queue.items.length).toBeLessThanOrEqual(MUSIC.maxItems);
          for (const x of h.queue.items) expect(added.has(x.id)).toBe(true);
          expect(upcoming(h.queue)).toHaveLength(h.queue.items.length);
          const snap = hostSnapshot(h, now);
          h = snap.h;
          ops.push(snap.op);
        });
        if (!ops.length) return;
        const order = ops.map((o, i) => ({ o, k: (i * 7919 + salt) % 1009 })).sort((a, b) => a.k - b.k);
        let list: GuestSession[] = [];
        for (const { o } of order) list = guestReceive(list, 'host', o, T0).list;
        expect(list).toHaveLength(1);
        expect(list[0]!.up.map((x) => x.id)).toEqual(upcoming(h.queue).map((x) => x.id));
        expect(list[0]!.cur?.id ?? null).toBe(h.queue.current?.id ?? null);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('MQ3 (f4312a9) another recording of the song (live, remix, acoustic...) is never played without asking', () => {
    const word = fc.stringMatching(/^[a-z]{3,9}$/);
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 4 }), word, fc.constantFrom('live', 'remix', 'acoustic', 'karaoke', 'instrumental', 'sped up'), fc.constantFrom('(@)', '- @', '@'), fc.boolean(), (title, artist, v, form, swap) => {
        const plain = title.join(' ');
        const other = `${plain} ${form.replace('@', v)}`;
        const [want, got] = swap ? [other, plain] : [plain, other];
        fc.pre(!new RegExp(`\\b(${v}|mix|live|remix|cover|demo)\\b`).test(plain));
        expect(pickMatch({ title: want, artist, dur: 200_000 }, [{ title: got, artist, dur: 200_000 }]).sure).toBeNull();
        expect(pickMatch({ title: want, artist, dur: 200_000 }, [{ title: want, artist, dur: 201_000 }]).sure).not.toBeNull();
      }),
      { seed: SEED, numRuns: 500 },
    );
  });
});

describe('fixed bugs: sessions and avatars', () => {
  it('DA1 (35dd459) a re-sent invite re-invites whoever declined or left, and never touches those who joined', () => {
    const op = fc.record({ who: fc.nat(3), op: fc.constantFrom('accept' as const, 'decline' as const, 'leave' as const) });
    fc.assert(
      fc.property(fc.array(op, { maxLength: 12 }), (ops) => {
        const ids = ['m0', 'm1', 'm2', 'm3'];
        const host = newSession('s', { id: 'host', name: 'H' }, ids.map((id) => ({ id, name: id })), null, T0);
        let peer: DriveAlongSession = host;
        for (const o of ops) peer = applyOp(peer, ids[o.who]!, { v: 1, op: o.op, sid: 's', t: T0 }, T0)!;
        const after = applyOp(peer, 'host', inviteOp(host, T0 + 1), T0 + 1)!;
        for (const id of ids) expect(after.members[id]!.state).toBe(peer.members[id]!.state === 'joined' ? 'joined' : 'invited');
        expect(after.members.host!.state).toBe('joined');
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('AV1 (b71dec9) every shuffled avatar survives the trip over the wire unchanged', () => {
    for (let i = 0; i < 500; i++) {
      const a = randomAvatar();
      expect(normalizeAvatar(JSON.parse(JSON.stringify(a)))).toEqual(a);
    }
  });
});
