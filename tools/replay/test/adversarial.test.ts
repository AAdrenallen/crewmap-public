import { describe, expect, it } from 'vitest';
import { fuse, type Hazard } from '@crewmap/hazards';
import { CircleAdmin, DEFAULT_TRANSPORT_CONFIG, generateIdentity, openJson, publicIdentity, replay, sealJson } from '@crewmap/p2p';
import { ConvoyTracker } from '@crewmap/shared/companions';
import { destination, pointAlong, type LatLng } from '@crewmap/shared/geo';
import { presenceFreshAt } from '@crewmap/shared/location';
import { GpsLossEstimator, RouteProgress, parseMapboxRoute } from '@crewmap/shared/navigation';
import { PLACES, T0 } from '../src/fixtures';
import { highwayRampRoute, twoTurnsRoute } from '../src/mapboxFixture';
import { PUBLIC_RELAY, SimDirectNet, SimRelayNet } from '../src/sim/network';
import { SimClock } from '../src/sim/clock';
import { SimPhone, SimWakeNet } from '../src/sim/phone';

describe('Adversarial replay scenarios (T7)', () => {
  it('tunnelDropout: estimates 45 s of motion along the route and recovers on exit fix', () => {
    const route = parseMapboxRoute(highwayRampRoute(PLACES.valClair).routes[0]!, 'tunnel-r');
    const est = new GpsLossEstimator(route);
    const v = 20; // m/s (72 km/h)
    let t = T0;
    let lastAlong = 0;

    for (let i = 0; i <= 10; i++) {
      const p = pointAlong(route.geometry, route.cum, i * v);
      const res = est.onFix({ t, lat: p.lat, lng: p.lng, speed: v, heading: 330, accuracy: 8 }, t);
      expect(res?.source).toBe('gps');
      lastAlong = res?.alongM ?? lastAlong;
      t += 1000;
    }

    const mid = est.sample(t + 15_000);
    expect(mid?.source).toBe('estimated');
    expect(mid?.frozen).toBe(false);

    const endGap = est.sample(t + 45_000);
    expect(endGap?.source).toBe('estimated');
    expect(endGap!.alongM!).toBeGreaterThan(lastAlong + 700);
    expect(endGap!.alongM!).toBeLessThan(lastAlong + 1100);

    const exitP = pointAlong(route.geometry, route.cum, endGap!.alongM!);
    const recovered = est.onFix({ t: t + 46_000, lat: exitP.lat, lng: exitP.lng, speed: v, heading: 330, accuracy: 8 }, t + 46_000);
    expect(recovered?.source).toBe('gps');
    expect(recovered?.recovered).toBe(true);
    expect(est.estimating).toBe(false);
  });

  it('deviceClockSkew: clamps future-skewed sender timestamps to local receivedAt across a +30 s skewed peer clock', async () => {
    // 30 s ahead sender clock (`seen`) is bounded by local `receivedAt` so freshness never trusts future clocks.
    expect(presenceFreshAt({ t: T0, seen: T0 + 30_000, receivedAt: T0 + 2_000 })).toBe(T0 + 2_000);
    expect(presenceFreshAt({ t: T0, seen: T0 - 30_000, receivedAt: T0 + 2_000 })).toBe(T0);

    const clock = new SimClock(T0);
    const skewedClock = {
      now: () => clock.now() + 30_000,
      setTimeout: clock.setTimeout.bind(clock),
      clearTimeout: clock.clearTimeout.bind(clock),
      every: clock.every.bind(clock),
    };
    const relays = new SimRelayNet(clock);
    relays.addRelay('wss://relay.test', PUBLIC_RELAY);
    const direct = new SimDirectNet(clock, relays.online, 0);
    const wake = new SimWakeNet(clock);
    const owner = generateIdentity();
    const peer = generateIdentity();
    const admin = new CircleAdmin(owner);
    const genesis = admin.create('Crew', 'Owner', T0);
    const log = [...genesis, ...admin.add(replay(genesis, owner), publicIdentity(peer), 'Peer', T0)];
    const cfg = { config: { ...DEFAULT_TRANSPORT_CONFIG }, publicRelays: ['wss://relay.test'], pcRelays: [] as string[] };
    const a = new SimPhone('Owner', owner, log, skewedClock as unknown as SimClock, relays, direct, wake, cfg);
    const b = new SimPhone('Peer', peer, log, clock, relays, direct, wake, cfg);
    a.setState('foreground');
    b.setState('foreground');
    await clock.runUntil(T0 + 2_000);

    const clamped: number[] = [];
    b.router.on('chat', (m) => {
      const parsed = openJson(b.id, m.payload) as { fixAt?: number } | null;
      if (parsed?.fixAt !== undefined) {
        expect(m.sentAt).toBeGreaterThanOrEqual(T0 + 25_000);
        expect(m.receivedAt).toBeLessThan(T0 + 10_000);
        clamped.push(presenceFreshAt({ t: parsed.fixAt, seen: m.sentAt, receivedAt: m.receivedAt }));
      }
    });
    void a.router.sendTo(b.id.deviceId, 'chat', sealJson(b.id.boxPk, { fixAt: T0 }));
    await clock.runUntil(T0 + 5_000);
    expect(clamped).toHaveLength(1);
    expect(clamped[0]).toBeLessThan(T0 + 10_000);
  });

  it('packetReordering: deduplicates out-of-order and duplicated envelopes across direct and multi-relay paths', async () => {
    const clock = new SimClock(T0);
    const relays = new SimRelayNet(clock);
    relays.addRelay('wss://r-slow.test', { latencyMs: [150, 200], loss: 0, downtime: 0 });
    relays.addRelay('wss://r-fast.test', { latencyMs: [5, 10], loss: 0, downtime: 0 });
    const direct = new SimDirectNet(clock, relays.online, 1);
    const wake = new SimWakeNet(clock);
    const idA = generateIdentity();
    const idB = generateIdentity();
    const admin = new CircleAdmin(idA);
    const genesis = admin.create('Crew', 'A', T0);
    const log = [...genesis, ...admin.add(replay(genesis, idA), publicIdentity(idB), 'B', T0)];
    const cfg = {
      config: { ...DEFAULT_TRANSPORT_CONFIG },
      publicRelays: ['wss://r-slow.test', 'wss://r-fast.test'],
      pcRelays: [] as string[],
    };
    const a = new SimPhone('A', idA, log, clock, relays, direct, wake, cfg);
    const b = new SimPhone('B', idB, log, clock, relays, direct, wake, cfg);
    a.setState('foreground');
    b.setState('foreground');
    await clock.runUntil(T0 + 1_000);

    const seenSeqs: number[] = [];
    b.router.on('chat', (m) => {
      const payload = openJson(b.id, m.payload) as { seq?: number } | null;
      if (payload?.seq !== undefined) seenSeqs.push(payload.seq);
    });

    void a.router.sendTo(b.id.deviceId, 'chat', sealJson(b.id.boxPk, { seq: 1 }));
    void a.router.sendTo(b.id.deviceId, 'chat', sealJson(b.id.boxPk, { seq: 2 }));
    await clock.runUntil(T0 + 2_000);
    b.setState('offline');
    await clock.runUntil(T0 + 3_000);
    b.setState('foreground');
    await clock.runUntil(T0 + 6_000);

    expect(seenSeqs).toHaveLength(2);
    expect([...seenSeqs].sort()).toEqual([1, 2]);
  });

  it('urbanCanyonTeleport: rejects a single 500 m canyon jump without false off-route rerouting', () => {
    const route = parseMapboxRoute(twoTurnsRoute(PLACES.valClair).routes[0]!, 'canyon-r');
    const prog = new RouteProgress(route);
    const v = 50 / 3.6;
    let t = T0;

    for (let s = 0; s < 140; s += v) {
      const p = pointAlong(route.geometry, route.cum, s);
      const st = prog.update({ t, lat: p.lat, lng: p.lng, speed: v, heading: 90, accuracy: 6 });
      expect(st.offRoute).toBe(false);
      t += 1000;
    }

    const jumpBase = pointAlong(route.geometry, route.cum, 154);
    const teleported = destination(jumpBase, 0, 500);
    const spike = prog.update({ t, lat: teleported.lat, lng: teleported.lng, speed: 120, heading: 90, accuracy: 25 });
    expect(spike.offRoute).toBe(false);
    expect(spike.shouldReroute).toBe(false);

    const backOn = pointAlong(route.geometry, route.cum, 168);
    const next = prog.update({ t: t + 1000, lat: backOn.lat, lng: backOn.lng, speed: v, heading: 90, accuracy: 6 });
    expect(next.offRoute).toBe(false);
    expect(next.shouldReroute).toBe(false);
  });

  it('freezingRain: fuses anonymous and friend bursts with independent-reporter weighting and age fade', () => {
    const mk = (id: string, source: Hazard['source'], by: string, ageS: number): Hazard => ({
      id: `${source}:${id}`,
      source,
      type: 'hazard',
      subtype: 'freezing_rain',
      lat: PLACES.valClair.lat,
      lng: PLACES.valClair.lng,
      heading: 0,
      street: 'Rue Sainte-Catherine',
      reportedAt: T0 - ageS * 1000,
      expiresAt: T0 + 1800_000,
      reliability: 7,
      confirmations: 1,
      by,
    });

    // Two duplicate reports from the same reporter plus one from another friend: only 2 independent sources count.
    const dupOnly = fuse([mk('1', 'friends', 'u1', 10), mk('2', 'friends', 'u1', 5)], 'hazard', T0 - 5000, T0);
    const independent = fuse([mk('1', 'friends', 'u1', 10), mk('2', 'friends', 'u2', 5)], 'hazard', T0 - 5000, T0);
    expect(dupOnly.independent).toBe(1);
    expect(independent.independent).toBe(2);
    expect(independent.confidence).toBeGreaterThan(dupOnly.confidence);

    // Aged burst fades cleanly compared with a fresh burst.
    const aged = fuse([mk('1', 'friends', 'u1', 2400), mk('2', 'friends', 'u2', 2400)], 'hazard', T0 - 2400_000, T0);
    expect(aged.fade).toBeLessThan(independent.fade);
    expect(aged.confidence).toBeLessThan(independent.confidence);
  });

  it('splitConvoy: ranks in-route cars by progress and flags the diverging off-route group', () => {
    const start: LatLng = PLACES.valClair;
    const line: LatLng[] = Array.from({ length: 101 }, (_, i) => destination(start, 0, i * 100));
    const tracker = new ConvoyTracker();
    tracker.setLine(line, 'lead');

    const leadPos = destination(start, 0, 2400);
    const followPos = destination(start, 0, 1900);
    // Split group takes a parallel/side road 350 m east of the convoy route.
    const splitPos = destination(destination(start, 0, 2100), 90, 350);

    tracker.update('lead', { lat: leadPos.lat, lng: leadPos.lng, spd: 25, t: T0 });
    tracker.update('follow', { lat: followPos.lat, lng: followPos.lng, spd: 25, t: T0 });
    tracker.update('split', { lat: splitPos.lat, lng: splitPos.lng, spd: 20, t: T0 });

    const standings = tracker.standings(['lead', 'follow', 'split'], new Set());
    const byId = Object.fromEntries(standings.map((s) => [s.id, s]));

    expect(byId['lead']!.onRoute).toBe(true);
    expect(byId['follow']!.onRoute).toBe(true);
    expect(byId['split']!.onRoute).toBe(false);
    expect(byId['lead']!.order).toBe(1);
    expect(byId['follow']!.gapM!).toBeGreaterThan(450);
    expect(byId['follow']!.gapM!).toBeLessThan(550);
    expect(byId['follow']!.gapS!).toBeGreaterThan(15);
  });
});
