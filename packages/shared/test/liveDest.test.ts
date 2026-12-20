import { describe, expect, it } from 'vitest';
import { destination, type LatLng } from '../src/geo';
import { LIVE_DEST, LiveDestination, liveDestStatus, liveIntervalMs, liveMoveThresholdM, type LiveFriend, type LiveTick } from '../src/navigation/liveDest';

// Public landmark: Place Jacques-Cartier, Montréal.
const HOME = { lat: 45.5079, lng: -73.5527 };
const T0 = 1_700_000_000_000;
const line = (from: LatLng, bearing: number, m: number): LatLng[] => Array.from({ length: Math.ceil(m / 25) + 1 }, (_, i) => destination(from, bearing, Math.min(m, i * 25)));

const friendAt = (p: LatLng, t: number, extra: Partial<NonNullable<LiveFriend['presence']>> = {}): LiveFriend => ({ paused: false, presence: { lat: p.lat, lng: p.lng, t, prec: 'p', acc: 10, ...extra } });

function tick(over: Partial<LiveTick>): LiveTick {
  return { now: T0, me: { ...destination(HOME, 180, 3000), speed: 14 }, remainingM: 3000, remainingS: 240, nextManeuverM: null, routeArrived: false, busy: false, budget: 'ok', friend: friendAt(HOME, T0), ...over };
}

describe('live crewmate destination (D140): thresholds', () => {
  it('move threshold scales with remaining distance and accuracy, floored per precision, capped', () => {
    expect(liveMoveThresholdM(500, 'p', 5)).toBe(150);
    expect(liveMoveThresholdM(8000, 'p', 5)).toBe(800);
    expect(liveMoveThresholdM(100_000, 'p', 5)).toBe(LIVE_DEST.maxMoveM);
    expect(liveMoveThresholdM(500, 'p', 200)).toBe(400);
    expect(liveMoveThresholdM(500, 'a', 5)).toBe(1500);
    expect(liveMoveThresholdM(500, 'c', 5)).toBe(15_000);
  });

  it('Directions interval: ≥ 1 min, longer when far, doubled when the budget is lean', () => {
    expect(liveIntervalMs(2000, 'ok')).toBe(60_000);
    expect(liveIntervalMs(12_000, 'ok')).toBe(120_000);
    expect(liveIntervalMs(80_000, 'ok')).toBe(LIVE_DEST.maxIntervalMs);
    expect(liveIntervalMs(2000, 'lean')).toBe(120_000);
  });

  it('status: fresh is live; paused, ghost, gone and old are stale, never live', () => {
    expect(liveDestStatus(friendAt(HOME, T0 - 1000), T0).kind).toBe('live');
    expect(liveDestStatus(friendAt(HOME, T0 - LIVE_DEST.staleMs), T0)).toMatchObject({ kind: 'stale', reason: 'old' });
    // A still phone confirms its fix with `seen`: still fresh.
    expect(liveDestStatus(friendAt(HOME, T0 - LIVE_DEST.staleMs * 2, { seen: T0 - 1000, receivedAt: T0 }), T0).kind).toBe('live');
    expect(liveDestStatus({ paused: true, presence: null }, T0)).toMatchObject({ kind: 'stale', reason: 'paused' });
    expect(liveDestStatus({ ...friendAt(HOME, T0), paused: true }, T0)).toMatchObject({ kind: 'stale', reason: 'paused' });
    expect(liveDestStatus(undefined, T0)).toMatchObject({ kind: 'stale', reason: 'gone' });
  });
});

describe('live crewmate destination (D140): decisions', () => {
  const store = destination(HOME, 90, 1200);
  const route = (to: LatLng) => ({ geometry: line(destination(HOME, 180, 3000), 0, 3000).concat([to]) });

  it('jitter at the house never re-routes', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    for (let s = 0; s < 600; s += 5) {
      const j = destination(HOME, (s * 37) % 360, 40 + (s % 3) * 20);
      const v = live.tick(tick({ now: T0 + s * 1000, friend: friendAt(j, T0 + s * 1000) }));
      expect(v.request).toBeNull();
    }
  });

  it('one outlier sample is not confirmed; a real move is confirmed by two updates and asks once', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    expect(live.tick(tick({ now: T0, friend: friendAt(store, T0) })).skip).toBe('confirming');
    expect(live.tick(tick({ now: T0 + 1000, friend: friendAt(HOME, T0 + 1000) })).skip).toBe('still');
    expect(live.tick(tick({ now: T0 + 2000, friend: friendAt(store, T0 + 2000) })).skip).toBe('confirming');
    const v = live.tick(tick({ now: T0 + 7000, friend: friendAt(store, T0 + 7000) }));
    expect(v.request).toMatchObject({ lat: store.lat, lng: store.lng });
    expect(live.tick(tick({ now: T0 + 8000, friend: friendAt(store, T0 + 8000) })).skip).toBe('busy');
  });

  it('a move persisting 30 s without a new update is confirmed too (a still phone sends rarely)', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    const f = friendAt(store, T0);
    expect(live.tick(tick({ now: T0, friend: f })).skip).toBe('confirming');
    expect(live.tick(tick({ now: T0 + LIVE_DEST.confirmMs, friend: f })).request).not.toBeNull();
  });

  it('no request inside the maneuver window; a ready route waits for it and swaps once on route', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    live.tick(tick({ now: T0, friend: friendAt(store, T0) }));
    expect(live.tick(tick({ now: T0 + 5000, friend: friendAt(store, T0 + 5000), nextManeuverM: 150 })).skip).toBe('maneuver');
    const v = live.tick(tick({ now: T0 + 6000, friend: friendAt(store, T0 + 6000), nextManeuverM: 600 }));
    expect(v.request).not.toBeNull();
    live.resolved(route(store), v.request!, 120, T0 + 7000);
    expect(live.tick(tick({ now: T0 + 8000, friend: friendAt(store, T0 + 8000), nextManeuverM: 120 })).swap).toBeNull();
    const s = live.tick(tick({ now: T0 + 9000, friend: friendAt(store, T0 + 9000), nextManeuverM: 900 }));
    expect(s.swap?.deltaS).toBe(120);
    expect(live.routedTo).toMatchObject({ lat: store.lat, lng: store.lng });
    // Now routed to the store: staying there is "still".
    expect(live.tick(tick({ now: T0 + 15_000, friend: friendAt(store, T0 + 15_000) })).skip).toBe('still');
  });

  it('a held route I am no longer on is dropped, not swapped', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    live.tick(tick({ now: T0, friend: friendAt(store, T0) }));
    const v = live.tick(tick({ now: T0 + 5000, friend: friendAt(store, T0 + 5000) }));
    live.resolved({ geometry: line(destination(HOME, 0, 5000), 90, 500) }, v.request!, 60, T0 + 6000);
    expect(live.tick(tick({ now: T0 + 7000, friend: friendAt(store, T0 + 7000) })).swap).toBeNull();
  });

  it('interval and per-navigation budget bound the calls of a friend driving away', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    const asks: number[] = [];
    for (let s = 0; s < 3600; s += 5) {
      const now = T0 + s * 1000;
      const v = live.tick(tick({ now, remainingM: 3000, friend: friendAt(destination(HOME, 90, 300 + s * 15), now) }));
      if (v.request) {
        asks.push(now);
        live.resolved(route(v.request), v.request, 30, now);
        // The next tick swaps (I am on its first point); the friend keeps driving away.
      }
    }
    for (let i = 1; i < asks.length; i++) expect(asks[i]! - asks[i - 1]!).toBeGreaterThanOrEqual(LIVE_DEST.minIntervalMs);
    expect(asks.length).toBeLessThanOrEqual(LIVE_DEST.maxCallsPerNav);
  });

  it('budget off or Live off: no request; failures back off', () => {
    const off = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' }, false);
    expect(off.tick(tick({ friend: friendAt(store, T0) })).skip).toBe('off');
    const b = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    b.tick(tick({ now: T0, friend: friendAt(store, T0) }));
    expect(b.tick(tick({ now: T0 + 5000, budget: 'off', friend: friendAt(store, T0 + 5000) })).skip).toBe('budget');
    const v = b.tick(tick({ now: T0 + 6000, friend: friendAt(store, T0 + 6000) }));
    expect(v.request).not.toBeNull();
    b.failed();
    expect(b.tick(tick({ now: T0 + 6000 + 70_000, friend: friendAt(store, T0 + 76_000) })).skip).toBe('interval');
    expect(b.tick(tick({ now: T0 + 6000 + 121_000, friend: friendAt(store, T0 + 127_000) })).request).not.toBeNull();
  });

  it('arrival at their current position (incl. them coming to me), suppressed at an empty old route end', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    const me = { ...destination(HOME, 180, 3000), speed: 2 };
    expect(live.tick(tick({ me, friend: friendAt(destination(me, 0, 30), T0) })).arrival).toBe('arrived');
    // Passing each other at speed is not arriving.
    expect(live.tick(tick({ me: { ...me, speed: 14 }, friend: friendAt(destination(me, 0, 30), T0) })).arrival).toBeNull();
    // At the house (route end) but they left for the store: keep going.
    expect(live.tick(tick({ me: { ...HOME, speed: 0 }, routeArrived: true, remainingM: 0, friend: friendAt(store, T0) })).arrival).toBe('suppress');
    // Stale: the old route end is the destination.
    expect(live.tick(tick({ me: { ...HOME, speed: 0 }, routeArrived: true, friend: friendAt(store, T0 - LIVE_DEST.staleMs - 1) })).arrival).toBeNull();
    // An approximate area is never "reached" from their position.
    expect(live.tick(tick({ me, friend: friendAt(destination(me, 0, 30), T0, { prec: 'a' }) })).arrival).toBeNull();
  });

  it('approximate presence: a move within the grid is not a move', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'a' });
    const f = friendAt(destination(HOME, 90, 1200), T0, { prec: 'a', acc: 1000 });
    expect(live.tick(tick({ friend: f })).skip).toBe('still');
  });

  it('off-route reroute: counts for the interval and takes a confirmed move', () => {
    const live = new LiveDestination<{ geometry: LatLng[] }>({ ...HOME, prec: 'p' });
    expect(live.offRouteTarget(T0, friendAt(HOME, T0))).toMatchObject(HOME);
    live.tick(tick({ now: T0 + 1000, friend: friendAt(store, T0 + 1000) }));
    live.tick(tick({ now: T0 + 2000, friend: friendAt(store, T0 + 2000) }));
    const to = live.offRouteTarget(T0 + 3000, friendAt(store, T0 + 3000));
    expect(to).toMatchObject(store);
    live.rerouted(to);
    expect(live.tick(tick({ now: T0 + 4000, friend: friendAt(store, T0 + 4000) })).skip).toBe('still');
  });
});

describe('live crewmate destination (D140): ETA delta', () => {
  it('rounds to whole minutes; under a minute is the same time', async () => {
    const { liveDelta } = await import('../src/navigation/liveDest');
    expect(liveDelta(240)).toEqual({ key: 'nav.live.later', min: 4 });
    expect(liveDelta(-130)).toEqual({ key: 'nav.live.sooner', min: 2 });
    expect(liveDelta(20)).toEqual({ key: 'nav.live.same', min: 0 });
    expect(liveDelta(Number.NaN)).toEqual({ key: 'nav.live.same', min: 0 });
  });
});
