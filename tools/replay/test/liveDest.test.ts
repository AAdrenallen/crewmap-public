import { describe, expect, it } from 'vitest';
import { destination, haversineM, pointAlong, projectOnPolyline, type LatLng } from '@crewmap/shared/geo';
import { LIVE_DEST, LiveDestination, liveDestStatus, parseMapboxRoute, RouteProgress, type LiveFriend, type NavRoute } from '@crewmap/shared/navigation';
import { buildDirections } from '../src/mapboxFixture';
import { PLACES, T0 } from '../src/fixtures';

/**
 * D140 replay: I drive toward a crewmate while their presence changes. Drives RouteProgress + LiveDestination exactly
 * the way Navigator does (tick on every fix, request → resolved → swap on a later tick, off-route reroutes counted),
 * with a fake Directions that answers L-shaped routes (north/south leg, a turn, east/west leg).
 */

const START = PLACES.valClair;
const HOUSE = destination(destination(START, 0, 2500), 90, 800);

let routeN = 0;
function routeTo(from: LatLng, to: LatLng): NavRoute {
  const corner = { lat: to.lat, lng: from.lng };
  const dN = haversineM(from, corner) * (to.lat >= from.lat ? 1 : -1);
  const dE = haversineM(corner, to) * (to.lng >= from.lng ? 1 : -1);
  const res = buildDirections(from, [
    { bearing: dN >= 0 ? 0 : 180, lengthM: Math.max(5, Math.abs(dN)), name: 'Rue Nord', type: 'depart', kph: 50, limitKph: 50 },
    { bearing: dE >= 0 ? 90 : 270, lengthM: Math.max(5, Math.abs(dE)), name: 'Rue Est', type: 'turn', modifier: dE >= 0 ? 'right' : 'left', kph: 50, limitKph: 50 },
    { bearing: 90, lengthM: 0.001, name: 'Rue Est', type: 'arrive', kph: 50, limitKph: 50 },
  ]);
  return parseMapboxRoute(res.routes[0]!, `live-${routeN++}`);
}

const at = (p: LatLng, t: number, acc = 8): LiveFriend => ({ paused: false, presence: { lat: p.lat, lng: p.lng, t, prec: 'p', acc } });

interface Run {
  end: 'friend' | 'route' | 'timeout';
  endAt: LatLng;
  endS: number;
  liveCalls: number[];
  offRouteCalls: number[];
  swaps: { s: number; nextM: number | null; to: LatLng }[];
}

function drive(opts: {
  friend: (s: number) => LiveFriend | null | undefined;
  kph?: number;
  maxS?: number;
  budget?: 'ok' | 'lean' | 'off';
  /** Drift this far west of the (northbound) route during these seconds (once), to force an off-route reroute. */
  offRoute?: { fromS: number; toS: number; m: number };
}): Run {
  const first = opts.friend(0);
  const p0 = first?.presence ?? HOUSE;
  let route = routeTo(START, p0);
  let prog = new RouteProgress(route);
  const live = new LiveDestination<NavRoute>({ lat: p0.lat, lng: p0.lng, prec: 'p' });
  let along = 0;
  let rerouted = false;
  const run: Run = { end: 'timeout', endAt: START, endS: 0, liveCalls: [], offRouteCalls: [], swaps: [] };
  const cruise = (opts.kph ?? 50) / 3.6;
  let speed = cruise;
  for (let s = 1; s <= (opts.maxS ?? 1800); s++) {
    const now = T0 + s * 1000;
    const total = route.cum[route.cum.length - 1]!;
    along = Math.min(total, along + speed);
    let pos = pointAlong(route.geometry, route.cum, along);
    if (opts.offRoute && !rerouted && s >= opts.offRoute.fromS && s <= opts.offRoute.toS) pos = destination(pos, 270, opts.offRoute.m);
    const st = prog.update({ t: now, lat: pos.lat, lng: pos.lng, speed, heading: null, accuracy: 5 });
    // A driver slows down for the last stretch.
    speed = st.remainingM < 120 ? 2 : cruise;
    const friend = opts.friend(s);
    if (st.shouldReroute) {
      // Navigator's off-route path: the call counts for the live interval and goes to a confirmed move, if any.
      run.offRouteCalls.push(s);
      const to = live.offRouteTarget(now, friend);
      route = routeTo(pos, to);
      prog = new RouteProgress(route);
      prog.markRerouted(now);
      live.rerouted(to);
      along = 0;
      rerouted = true;
      continue;
    }
    const v = live.tick({
      now,
      me: { lat: pos.lat, lng: pos.lng, speed },
      remainingM: st.remainingM,
      remainingS: st.remainingS,
      nextManeuverM: st.next?.distanceM ?? null,
      routeArrived: st.arrived || st.finished,
      busy: st.offRoute,
      budget: opts.budget ?? 'ok',
      friend,
    });
    if (v.arrival === 'arrived') return { ...run, end: 'friend', endAt: pos, endS: s };
    if (v.swap) {
      run.swaps.push({ s, nextM: st.next?.distanceM ?? null, to: v.swap.to });
      route = v.swap.route;
      prog = new RouteProgress(route);
      prog.markRerouted(now);
      along = projectOnPolyline(pos, route.geometry).alongM;
      continue;
    }
    if (v.request) {
      run.liveCalls.push(s);
      const r = routeTo(pos, v.request);
      live.resolved(r, v.request, r.durationS - st.remainingS, now);
    }
    if ((st.finished || (st.arrived && speed <= 2)) && v.arrival !== 'suppress') return { ...run, end: 'route', endAt: pos, endS: s };
  }
  return run;
}

describe('D140 replay: live crewmate destination', () => {
  it('friend leaves home for a store mid-drive: one swap, outside the 200 m maneuver window, arrival at the store', () => {
    const store = destination(destination(HOUSE, 90, 1500), 0, 600);
    // The move lands ~165 m before my turn: the request waits until the turn is behind me.
    const r = drive({ friend: (s) => (s < 168 ? at(HOUSE, T0 + s * 1000) : at(store, T0 + Math.floor(s / 5) * 5000)) });
    expect(r.swaps).toHaveLength(1);
    expect(r.liveCalls).toHaveLength(1);
    for (const sw of r.swaps) expect(sw.nextM === null || sw.nextM >= LIVE_DEST.maneuverWindowM).toBe(true);
    expect(r.swaps[0]!.s).toBeGreaterThan(180);
    expect(r.end).toBe('friend');
    expect(haversineM(r.endAt, store)).toBeLessThan(LIVE_DEST.arriveM + 10);
  });

  it('friend jittering at a parked house (plus one GPS outlier): no Directions call, no swap', () => {
    const r = drive({
      friend: (s) => {
        const k = Math.floor(s / 10);
        const p = k === 10 ? destination(HOUSE, 45, 260) : destination(HOUSE, (k * 77) % 360, 10 + ((k * 13) % 50));
        return at(p, T0 + k * 10_000, 15);
      },
    });
    expect(r.liveCalls).toHaveLength(0);
    expect(r.swaps).toHaveLength(0);
    expect(r.end).not.toBe('timeout');
    expect(haversineM(r.endAt, HOUSE)).toBeLessThan(120);
  });

  it('friend goes ghost after moving: keeps guiding to the last known position, never asks again', () => {
    const store = destination(HOUSE, 90, 1200);
    const r = drive({ friend: (s) => (s < 40 ? at(HOUSE, T0 + s * 1000) : s < 90 ? at(store, T0 + Math.floor(s / 5) * 5000) : { paused: true, presence: null }) });
    expect(r.liveCalls).toHaveLength(1);
    expect(r.liveCalls.every((s) => s < 90)).toBe(true);
    expect(r.swaps).toHaveLength(1);
    expect(r.end).toBe('route');
    expect(haversineM(r.endAt, store)).toBeLessThan(60);
    expect(liveDestStatus({ paused: true, presence: null }, T0).kind).toBe('stale');
  });

  it('a stale position (older than the limit) never re-routes', () => {
    const store = destination(HOUSE, 90, 1500);
    const r = drive({ friend: (s) => (s < 30 ? at(HOUSE, T0 + s * 1000) : at(store, T0 - LIVE_DEST.staleMs)) });
    expect(r.liveCalls).toHaveLength(0);
    expect(r.end).toBe('route');
    expect(haversineM(r.endAt, HOUSE)).toBeLessThan(60);
  });

  it('friend driving away: calls spaced by the interval and capped per navigation; lean budget halves the rate', () => {
    // They drive east at 36 km/h from the house; I drive at 50 km/h and catch up.
    const away = (s: number) => at(destination(HOUSE, 90, s * 10), T0 + Math.floor(s / 5) * 5000);
    for (const budget of ['ok', 'lean'] as const) {
      const r = drive({ friend: (s) => away(Math.floor(s / 5) * 5), budget, maxS: 3600 });
      const gap = budget === 'lean' ? LIVE_DEST.minIntervalMs * LIVE_DEST.leanK : LIVE_DEST.minIntervalMs;
      expect(r.liveCalls.length).toBeGreaterThan(1);
      expect(r.liveCalls.length).toBeLessThanOrEqual(LIVE_DEST.maxCallsPerNav);
      for (let i = 1; i < r.liveCalls.length; i++) expect((r.liveCalls[i]! - r.liveCalls[i - 1]!) * 1000).toBeGreaterThanOrEqual(gap);
      for (const sw of r.swaps) expect(sw.nextM === null || sw.nextM >= LIVE_DEST.maneuverWindowM).toBe(true);
    }
    expect(drive({ friend: (s) => away(Math.floor(s / 5) * 5), budget: 'off', maxS: 600 }).liveCalls).toHaveLength(0);
  });

  it('off-route reroute still works while Live is on, and takes a confirmed move without an extra call', () => {
    const parked = drive({ friend: (s) => at(HOUSE, T0 + s * 1000), offRoute: { fromS: 60, toS: 90, m: 120 } });
    expect(parked.offRouteCalls.length).toBeGreaterThanOrEqual(1);
    expect(parked.liveCalls).toHaveLength(0);
    expect(parked.end).not.toBe('timeout');
    expect(haversineM(parked.endAt, HOUSE)).toBeLessThan(60);

    const store = destination(HOUSE, 90, 1500);
    const moved = drive({ friend: (s) => (s < 40 ? at(HOUSE, T0 + s * 1000) : at(store, T0 + s * 1000)), offRoute: { fromS: 41, toS: 80, m: 120 } });
    expect(moved.offRouteCalls.length).toBeGreaterThanOrEqual(1);
    expect(moved.liveCalls.length + moved.offRouteCalls.length).toBeLessThanOrEqual(2);
    expect(haversineM(moved.endAt, store)).toBeLessThan(60);
  });
});
