import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { open } from '../src/crypto/envelope';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { fromUtf8, unb64 } from '../src/crypto/sodium';
import { PresenceBook, PresencePublisher, type Presence } from '../src/presence';
import { planRideCards } from '../src/rideCardPlan';
import { Router } from '../src/router';
import { customFromSummary, floorOverrideFromCrews, shareSummary } from '../src/shareSummary';
import {
  ALL_FRIENDS_CREW_ID,
  DEFAULT_SHARING,
  checkInAllowed,
  docStatsPolicy,
  isAllFriendsCrew,
  mergeOverrides,
  planPresence,
  quantizePresence,
  resolveShareChain,
  type LocationShare,
  type SharingPolicy,
  type UserOverride,
} from '../src/sharing';
import { TestNet, tick } from './net';

const rawHere: Presence = {
  lat: 45.50888812345678,
  lng: -73.56166898765,
  acc: 5.74,
  spd: 22.264321,
  hdg: 359.8,
  act: 'automotive',
  bat: 64.6,
  chg: true,
  t: 1_780_000_000_000,
  prec: 'p',
  trail: [[45.5011119, -73.5622224, 1_780_000_000_123.7]],
};

function crew(n: number) {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log: CircleOp[] = admin.create('Crew', 'P0', 1_780_000_000_000);
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, 1_780_000_000_000)];
  return { ids, log };
}

function phone(net: TestNet, id: DeviceIdentity, log: CircleOp[]) {
  const st = replay(log, id);
  const router = new Router({ self: id, circle: () => st, pool: net.pool(id.deviceId), publicRelays: ['wss://t'], retryMs: [50, 100] });
  router.start(Math.floor(Date.now() / 1000) - 60);
  return { id, st, router };
}

describe('All Friends crew & 3-tier sharing precedence', () => {
  it('recognizes the synthetic All Friends crew id', () => {
    expect(isAllFriendsCrew(ALL_FRIENDS_CREW_ID)).toBe(true);
    expect(isAllFriendsCrew('crew-123')).toBe(false);
    expect(isAllFriendsCrew(null)).toBe(false);
  });

  it('mergeOverrides layers top over base and merges statsVis per field', () => {
    expect(mergeOverrides(null, null)).toBeNull();
    expect(mergeOverrides({ location: 'approx', battery: false, statsVis: { score: false, badges: false } }, { battery: true, statsVis: { badges: true } })).toEqual({
      location: 'approx',
      battery: true,
      statsVis: { score: false, badges: true },
    });
  });

  it('resolveShareChain enforces individual > All Friends > crew across every field', () => {
    const crewPol: SharingPolicy = { ...DEFAULT_SHARING, location: 'exact', speed: true, battery: true, stats: true, trips: true, checkIn: true, rideCard: true };
    const allFriends: UserOverride = { location: 'city', speed: false, battery: false, stats: false, trips: false, checkIn: false, rideCard: false, tripOnly: true, statsVis: { score: false, topSpeed: false } };
    const individual: UserOverride = { location: 'exact', battery: true, stats: true, statsVis: { topSpeed: true } };

    // All Friends overrides crew when no individual override exists.
    const af = resolveShareChain(crewPol, allFriends, undefined);
    expect(af).toMatchObject({ location: 'city', speed: false, battery: false, stats: false, trips: false, checkIn: false, rideCard: false, tripOnly: true });
    expect(af.statsVis.score).toBe(false);
    expect(af.statsVis.topSpeed).toBe(false);

    // Individual override beats All Friends (and explicit wider location clears All Friends' tripOnly).
    const ind = resolveShareChain(crewPol, allFriends, individual);
    expect(ind.location).toBe('exact');
    expect(ind.tripOnly).toBeUndefined();
    expect(ind.battery).toBe(true);
    expect(ind.stats).toBe(true);
    expect(ind.speed).toBe(false); // inherited from All Friends
    expect(ind.statsVis.score).toBe(false); // inherited from All Friends
    expect(ind.statsVis.topSpeed).toBe(true); // overridden by individual
  });

  it('wire presence enforces individual > All Friends > crew with zero leaks', async () => {
    const net = new TestNet();
    const { ids, log } = crew(3);
    const [me, afOnly, individual] = ids.map((id) => phone(net, id, log));
    const pks = new Map([afOnly!, individual!].map((x) => [x.id.deviceId, x.id.boxPk]));
    const pub = new PresencePublisher(me!.router, () => [afOnly!.id.deviceId, individual!.id.deviceId]);
    const bookAf = new PresenceBook(afOnly!.router, afOnly!.id);
    const bookInd = new PresenceBook(individual!.router, individual!.id);

    const settings = {
      ghost: false,
      policy: DEFAULT_SHARING, // exact, speed, battery
      allFriendsOverride: { location: 'hidden' as const, battery: false, speed: false },
      overrides: { [individual!.id.deviceId]: { location: 'exact' as const, battery: true } },
      boxPkOf: (id: string) => pks.get(id) ?? null,
    };
    await pub.publish(rawHere, settings);
    await tick();
    await pub.publish({ ...rawHere, t: rawHere.t + 1 }, settings);
    await tick();

    // afOnly is hidden by All Friends (no location, paused, no trip timing leak).
    expect(bookAf.get(me!.id.deviceId)).toBeNull();
    expect(bookAf.isPaused(me!.id.deviceId)).toBe(true);
    expect(bookAf.isOffTrip(me!.id.deviceId)).toBe(false);

    // individual overrides All Friends for location & battery, while keeping All Friends' speed=false!
    const got = bookInd.get(me!.id.deviceId)!;
    expect(got.prec).toBe('p');
    expect(got.bat).toBe(65);
    expect(got.spd).toBeNull();
    expect(got.lat).toBe(45.50889);

    // Epoch-readable broadcast payloads must never contain coordinates.
    const readable = net.published.flatMap((ev) => {
      try {
        return [fromUtf8(open(afOnly!.st, unb64(ev.content)).payload)];
      } catch {
        return [];
      }
    });
    expect(readable.join('\n')).not.toContain('45.5088');
  });

  it('shareSummary & checkInAllowed respect All Friends hidden and never leak check-in', () => {
    const crews = [{ id: 'fam', pol: { ...DEFAULT_SHARING, location: 'exact' as const, checkIn: true } }];
    const afHidden: UserOverride = { location: 'hidden' };
    const sAf = shareSummary(crews, null, afHidden);
    expect(sAf.location).toBe('hidden');
    expect(sAf.checkIn).toBe(false);
    expect(sAf.fromAllFriends).toBe(true);

    const sInd = shareSummary(crews, { location: 'exact' }, afHidden);
    expect(sInd.location).toBe('exact');
    expect(sInd.checkIn).toBe(true);
    expect(sInd.fromAllFriends).toBeUndefined();
  });

  it('floorOverrideFromCrews never widens any crew policy', () => {
    const a: SharingPolicy = { ...DEFAULT_SHARING, location: 'exact', battery: true, speed: false, checkIn: true };
    const b: SharingPolicy = { ...DEFAULT_SHARING, location: 'city', battery: false, speed: true, checkIn: false };
    const floor = floorOverrideFromCrews([a, b]);
    expect(floor).toMatchObject({ location: 'city', battery: false, speed: false, checkIn: false });
  });

  it('planPresence, planRideCards, and docStatsPolicy honor All Friends floor without leaks', () => {
    const crewPol: SharingPolicy = { ...DEFAULT_SHARING, rideCard: true, stats: true, trips: true };
    const af: UserOverride = { stats: false, location: 'approx' };
    const ov = { b: { stats: true, location: 'exact' as const } };

    const plan = planPresence(['a', 'b'], crewPol, ov, () => true, true, af);
    expect(plan.base.location).toBe('approx');
    expect(plan.tiers[0]?.members).toEqual(['b']);

    // Ride card: 'a' has stats=false via All Friends (blocked); 'b' overrides stats=true (allowed).
    const cards = planRideCards([{ id: 'c1', members: ['me', 'a', 'b'], policy: crewPol }], 'me', ov, af);
    expect(cards.map((c) => c.kind === 'friend' && c.friendId)).toEqual(['b']);

    // Yjs doc floor: 'a' still has stats=false, so crew-wide doc strips stats completely so 'a' never leaks 'b's view.
    const docPol = docStatsPolicy(crewPol, ['a', 'b'], ov, af);
    expect(docPol.stats).toBe(false);
  });

  it('quantizePresence shrinks floats cleanly and is idempotent (property test)', () => {
    const once = quantizePresence(rawHere);
    expect(once.lat).toBe(45.50889);
    expect(once.lng).toBe(-73.56167);
    expect(once.acc).toBe(6);
    expect(once.spd).toBe(22.3);
    expect(once.hdg).toBe(0);
    expect(once.bat).toBe(65);
    expect(once.trail).toEqual([[45.50111, -73.56222, 1_780_000_000_124]]);
    expect(JSON.stringify(once).length).toBeLessThan(JSON.stringify(rawHere).length - 20);
    expect(quantizePresence(once)).toEqual(once);

    const locArb = fc.constantFrom<LocationShare>('exact', 'approx', 'city', 'hidden');
    const ovArb = fc.record(
      {
        location: fc.option(locArb, { nil: undefined }),
        speed: fc.option(fc.boolean(), { nil: undefined }),
        battery: fc.option(fc.boolean(), { nil: undefined }),
      },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(
        fc.double({ min: -89, max: 89, noNaN: true }),
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: 0, max: 1000, noNaN: true }),
        fc.double({ min: 0, max: 100, noNaN: true }),
        fc.double({ min: -360, max: 720, noNaN: true }),
        fc.double({ min: 0, max: 100, noNaN: true }),
        (lat, lng, acc, spd, hdg, bat) => {
          const p: Presence = { ...rawHere, lat, lng, acc, spd, hdg, bat, trail: undefined };
          const q = quantizePresence(p);
          expect(Math.abs(q.lat - lat)).toBeLessThanOrEqual(0.0000051);
          expect(Math.abs(q.lng - lng)).toBeLessThanOrEqual(0.0000051);
          expect(Number.isInteger(q.acc)).toBe(true);
          expect(Number.isInteger(q.bat!)).toBe(true);
          expect(q.hdg! >= 0 && q.hdg! < 360 && Number.isInteger(q.hdg!)).toBe(true);
          expect(quantizePresence(q)).toEqual(q);
        },
      ),
      { numRuns: 100 },
    );
    // Precedence property: individual defined fields always win over All Friends and crew.
    fc.assert(
      fc.property(locArb, ovArb, ovArb, (crewLoc, af, ind) => {
        const res = resolveShareChain({ ...DEFAULT_SHARING, location: crewLoc }, af, ind);
        const expectedLoc = ind.location ?? af.location ?? crewLoc;
        const expectedSpd = ind.speed ?? af.speed ?? DEFAULT_SHARING.speed;
        const expectedBat = ind.battery ?? af.battery ?? DEFAULT_SHARING.battery;
        expect(res.location).toBe(expectedLoc);
        expect(res.speed).toBe(expectedSpd);
        expect(res.battery).toBe(expectedBat);
      }),
      { numRuns: 200 },
    );
  });

  it('adversarial fixes: checkIn leak, docStatsPolicy on AF off, rideCard summary, NaN guard, onlyHidden ghost', async () => {
    // 1. All Friends enables checkIn, individual only hides location -> checkIn MUST be blocked.
    const afCheckIn: UserOverride = { location: 'exact', checkIn: true };
    const indHiddenOnly: UserOverride = { location: 'hidden' };
    const eff = resolveShareChain(DEFAULT_SHARING, afCheckIn, indHiddenOnly);
    expect(checkInAllowed(eff, indHiddenOnly, afCheckIn)).toBe(false);

    // 2. docStatsPolicy strips stats when All Friends is OFF if any member has stats: false.
    expect(docStatsPolicy(DEFAULT_SHARING, ['a', 'b'], { b: { stats: false } }, null).stats).toBe(false);

    // 3. customFromSummary preserves rideCard across multiple crews.
    const s = shareSummary([{ id: 'c1', pol: { ...DEFAULT_SHARING, rideCard: false } }, { id: 'c2', pol: { ...DEFAULT_SHARING, rideCard: true } }], null);
    expect(s.rideCard).toBe(true);
    expect(customFromSummary(s).rideCard).toBe(true);

    // 4. quantizePresence guards NaN/Infinity across every numeric field and trail.
    const qBad = quantizePresence({
      ...rawHere,
      lat: Number.NaN,
      lng: Number.POSITIVE_INFINITY,
      acc: Number.NaN,
      spd: Number.NaN,
      hdg: Number.POSITIVE_INFINITY,
      bat: Number.NaN,
      trail: [[Number.NaN, -73.5, 100], [45.501119, -73.502229, 200.6]],
    });
    expect(qBad.lat).toBe(0);
    expect(qBad.lng).toBe(0);
    expect(qBad.acc).toBe(0);
    expect(qBad.spd).toBeNull();
    expect(qBad.hdg).toBeNull();
    expect(qBad.bat).toBeNull();
    expect(qBad.trail).toEqual([[45.50112, -73.50223, 201]]);

    // 5. onlyHidden sends ghost only to hidden peer and never publishes (0,0) to visible peer.
    const net = new TestNet();
    const { ids, log } = crew(3);
    const [me, hiddenPeer, visiblePeer] = ids.map((id) => phone(net, id, log));
    const pks = new Map([hiddenPeer!, visiblePeer!].map((x) => [x.id.deviceId, x.id.boxPk]));
    const pub = new PresencePublisher(me!.router, () => [hiddenPeer!.id.deviceId, visiblePeer!.id.deviceId]);
    const bookH = new PresenceBook(hiddenPeer!.router, hiddenPeer!.id);
    const bookV = new PresenceBook(visiblePeer!.router, visiblePeer!.id);
    await pub.publish(
      { ...rawHere, lat: 0, lng: 0, acc: 0, spd: null, hdg: null, bat: null, chg: false, act: 'unknown' },
      {
        ghost: false,
        policy: DEFAULT_SHARING,
        overrides: { [hiddenPeer!.id.deviceId]: { location: 'hidden' } },
        boxPkOf: (id) => pks.get(id) ?? null,
        onlyHidden: true,
      },
    );
    await tick();
    expect(bookH.isPaused(me!.id.deviceId)).toBe(true);
    expect(bookV.get(me!.id.deviceId)).toBeNull();
  });
});
