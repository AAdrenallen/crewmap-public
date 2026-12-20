import { haversineM, projectOnPolyline, type LatLng } from '../geo';
import { presenceFreshAt } from '../location/presenceCadence';

/**
 * Live crewmate destination (D140): navigating to a crewmate whose position moves. Pure; `Navigator` only makes the
 * Directions call and swaps the route. Every tunable lives here, with tests in liveDest.test.ts and the replay.
 */
export const LIVE_DEST = {
  /** A move re-routes only beyond max(floor for the precision, min(maxMoveM, max(remainingK × remaining, accK × accuracy))). */
  minMoveM: { p: 150, a: 1500, c: 15_000 },
  remainingK: 0.1,
  accK: 2,
  maxMoveM: 2000,
  /** Hysteresis: a pending move is forgotten when they come back within releaseK × the threshold. */
  releaseK: 0.6,
  /** A move counts once seen on this many distinct presence updates, or after it persisted this long. */
  confirmUpdates: 2,
  confirmMs: 30_000,
  /** Directions budget: one live request per max(minIntervalMs, remaining m × msPerM), capped at maxIntervalMs. */
  minIntervalMs: 60_000,
  msPerM: 10,
  maxIntervalMs: 300_000,
  /** Daily budget past its soft cap (D60): the interval is multiplied by this; past the hard cap, no live requests. */
  leanK: 2,
  maxCallsPerNav: 20,
  /** Their position is stale (last known, never "live") after this. */
  staleMs: 5 * 60_000,
  /** Arrived at a precise, fresh friend within arriveM + min(accuracy, arriveAccM), below arriveSlowMs. */
  arriveM: 50,
  arriveAccM: 50,
  arriveSlowMs: 15 / 3.6,
  /** No request and no swap while the next maneuver is closer than this (never interrupt an announced turn). */
  maneuverWindowM: 200,
  /** A route that waited out a maneuver is used only if I'm still on it (within this), and never when older. */
  pendingOnRouteM: 30,
  pendingMaxAgeMs: 90_000,
} as const;

export type LiveDestConfig = typeof LIVE_DEST;
export type LivePrec = 'p' | 'a' | 'c';

/** What a friend view gives me: their policy-filtered presence (nothing else is read). */
export interface LiveFriend {
  paused: boolean;
  presence: { lat: number; lng: number; t: number; seen?: number; receivedAt?: number; prec: LivePrec; acc: number } | null;
}

export type LiveStatus =
  | { kind: 'live'; lat: number; lng: number; prec: LivePrec; acc: number; at: number }
  | { kind: 'stale'; reason: 'old' | 'paused' | 'gone'; at: number | null };

/** Live only with a fresh, visible position; paused, ghost, gone or old is stale (last known, never claimed live). */
export function liveDestStatus(f: LiveFriend | null | undefined, now: number, cfg: LiveDestConfig = LIVE_DEST): LiveStatus {
  const p = f?.presence;
  if (!f) return { kind: 'stale', reason: 'gone', at: null };
  if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return { kind: 'stale', reason: f.paused ? 'paused' : 'gone', at: null };
  const at = presenceFreshAt(p);
  if (f.paused) return { kind: 'stale', reason: 'paused', at };
  if (now - at >= cfg.staleMs) return { kind: 'stale', reason: 'old', at };
  return { kind: 'live', lat: p.lat, lng: p.lng, prec: p.prec, acc: Number.isFinite(p.acc) ? Math.max(0, p.acc) : 0, at };
}

/** Distance a friend must move from the route end before a new route is worth a Directions call. */
export function liveMoveThresholdM(remainingM: number, prec: LivePrec, accM: number, cfg: LiveDestConfig = LIVE_DEST): number {
  const scaled = Math.min(cfg.maxMoveM, Math.max(cfg.remainingK * Math.max(0, remainingM), cfg.accK * Math.max(0, accM)));
  return Math.max(cfg.minMoveM[prec], scaled);
}

/** Minimum time between live Directions requests for this remaining distance and daily budget level. */
export function liveIntervalMs(remainingM: number, budget: 'ok' | 'lean' | 'off', cfg: LiveDestConfig = LIVE_DEST): number {
  const base = Math.min(cfg.maxIntervalMs, Math.max(cfg.minIntervalMs, Math.max(0, remainingM) * cfg.msPerM));
  return budget === 'lean' ? base * cfg.leanK : base;
}

export interface LiveTarget {
  lat: number;
  lng: number;
  prec: LivePrec;
  /** Fresh-at time of the presence this target came from. */
  at: number;
}

export interface LiveTick {
  now: number;
  me: LatLng & { speed: number | null };
  remainingM: number;
  /** Raw (router) remaining seconds on the current route: the ETA delta is measured against it. */
  remainingS: number;
  nextManeuverM: number | null;
  /** RouteProgress says arrived / finished at the current route end. */
  routeArrived: boolean;
  /** Another Directions request (off-route reroute, re-evaluation) is in flight. */
  busy: boolean;
  budget: 'ok' | 'lean' | 'off';
  friend: LiveFriend | null | undefined;
}

export type LiveSkip = 'off' | 'stale' | 'arriving' | 'still' | 'confirming' | 'busy' | 'budget' | 'interval' | 'maneuver';

export interface LiveSwap<R> {
  route: R;
  to: LiveTarget;
  /** New route duration − the remaining time on the old route when asked (s; > 0 = later). */
  deltaS: number;
}

export interface LiveVerdict<R> {
  status: LiveStatus;
  /** 'arrived': end at their current position; 'suppress': ignore the old route end's arrival (they moved on). */
  arrival: 'arrived' | 'suppress' | null;
  /** Ask Directions for a route to this target (the caller then reports `resolved` or `failed`). */
  request: LiveTarget | null;
  /** Swap to this route now (one atomic update). */
  swap: LiveSwap<R> | null;
  skip: LiveSkip | null;
}

/**
 * One navigation to a crewmate (D140). `tick` on every real fix; it decides when a move warrants a new route (threshold
 * scaled with the remaining distance, hysteresis, interval and per-navigation budget), when a ready route may replace
 * the current one (never inside the maneuver window), and arrival at their current position.
 */
export class LiveDestination<R extends { geometry: LatLng[] }> {
  private lastCallAt: number | null = null;
  private failures = 0;
  private candidate: { firstAt: number; lastT: number; n: number } | null = null;
  private inFlight = false;
  private pending: (LiveSwap<R> & { readyAt: number }) | null = null;
  /** Live requests made (the per-navigation budget). */
  calls = 0;

  constructor(
    /** The position the current route ends at. */
    private anchor: { lat: number; lng: number; prec: LivePrec },
    public on = true,
    private readonly cfg: LiveDestConfig = LIVE_DEST,
  ) {}

  get routedTo(): { lat: number; lng: number; prec: LivePrec } {
    return this.anchor;
  }

  setOn(on: boolean): void {
    this.on = on;
    if (!on) {
      this.candidate = null;
      this.pending = null;
    }
  }

  tick(x: LiveTick): LiveVerdict<R> {
    const cfg = this.cfg;
    const status = liveDestStatus(x.friend, x.now, cfg);
    const live = status.kind === 'live' ? status : null;
    const thr = live ? liveMoveThresholdM(x.remainingM, live.prec, live.acc, cfg) : Infinity;
    const moved = live ? haversineM(live, this.anchor) : 0;
    // Within the arrival radius of their CURRENT position (precise only: an area is never "reached" on a guess).
    const near = !!live && live.prec === 'p' && haversineM(x.me, live) <= cfg.arriveM + Math.min(live.acc, cfg.arriveAccM);
    let arrival: LiveVerdict<R>['arrival'] = null;
    if (this.on && live) {
      // Also covers them driving up to me (mutual approach): I only need to slow down next to them.
      if (near && (x.me.speed ?? 0) <= cfg.arriveSlowMs) arrival = 'arrived';
      else if (x.routeArrived && moved >= thr && !near) arrival = 'suppress';
    }
    const out = (skip: LiveSkip | null, request: LiveTarget | null = null, swap: LiveSwap<R> | null = null): LiveVerdict<R> => ({ status, arrival, request, swap, skip });
    if (!this.on) return out('off');
    // A ready route: swap outside the maneuver window, if I'm still on it.
    if (this.pending) {
      const pd = this.pending;
      if (x.now - pd.readyAt > cfg.pendingMaxAgeMs) this.pending = null;
      else if (x.nextManeuverM === null || x.nextManeuverM >= cfg.maneuverWindowM) {
        this.pending = null;
        if (pd.route.geometry.length > 0 && projectOnPolyline(x.me, pd.route.geometry).distanceM <= cfg.pendingOnRouteM) {
          this.anchor = { lat: pd.to.lat, lng: pd.to.lng, prec: pd.to.prec };
          this.candidate = null;
          return out(null, null, { route: pd.route, to: pd.to, deltaS: pd.deltaS });
        }
      } else return out('maneuver');
    }
    if (!live) {
      this.candidate = null;
      return out('stale');
    }
    if (near) {
      this.candidate = null;
      return out('arriving');
    }
    if (moved < thr) {
      // Hysteresis band: forget a pending move only once they are clearly back.
      if (moved < thr * cfg.releaseK) this.candidate = null;
      return out('still');
    }
    const c = this.candidate;
    if (!c) this.candidate = { firstAt: x.now, lastT: live.at, n: 1 };
    else if (live.at !== c.lastT) this.candidate = { ...c, lastT: live.at, n: c.n + 1 };
    const cc = this.candidate!;
    if (cc.n < cfg.confirmUpdates && x.now - cc.firstAt < cfg.confirmMs) return out('confirming');
    if (this.inFlight || this.pending || x.busy) return out('busy');
    if (x.budget === 'off' || this.calls >= cfg.maxCallsPerNav) return out('budget');
    const wait = liveIntervalMs(x.remainingM, x.budget, cfg) * 2 ** this.failures;
    if (this.lastCallAt !== null && x.now - this.lastCallAt < wait) return out('interval');
    if (x.nextManeuverM !== null && x.nextManeuverM < cfg.maneuverWindowM) return out('maneuver');
    this.inFlight = true;
    this.calls++;
    this.lastCallAt = x.now;
    return out(null, { lat: live.lat, lng: live.lng, prec: live.prec, at: live.at });
  }

  /** The live request answered: the route waits for the next `tick` outside the maneuver window. */
  resolved(route: R, to: LiveTarget, deltaS: number, now: number): void {
    this.inFlight = false;
    this.failures = 0;
    if (this.on) this.pending = { route, to, deltaS, readyAt: now };
  }

  /** The live request failed (offline, quota): the next one waits the interval × 2^failures. */
  failed(): void {
    this.inFlight = false;
    this.failures = Math.min(this.failures + 1, 4);
  }

  /**
   * An off-route reroute is about to call Directions: it counts for the interval, and it goes to a confirmed move if
   * there is one (no extra call), else to the current route end. Call `rerouted` with the target when it succeeds.
   */
  offRouteTarget(now: number, friend: LiveFriend | null | undefined): { lat: number; lng: number; prec: LivePrec } {
    this.lastCallAt = now;
    const c = this.candidate;
    const s = this.on && c && (c.n >= this.cfg.confirmUpdates || now - c.firstAt >= this.cfg.confirmMs) ? liveDestStatus(friend, now, this.cfg) : null;
    return s?.kind === 'live' ? { lat: s.lat, lng: s.lng, prec: s.prec } : this.anchor;
  }

  /** The route now ends at `to` (an off-route reroute succeeded): a route still waiting is obsolete. */
  rerouted(to: { lat: number; lng: number; prec: LivePrec }): void {
    if (to.lat !== this.anchor.lat || to.lng !== this.anchor.lng) this.candidate = null;
    this.anchor = { lat: to.lat, lng: to.lng, prec: to.prec };
    this.pending = null;
  }
}

/** The ETA change after a destination move, as an i18n key + whole minutes (under a minute = same time). */
export function liveDelta(deltaS: number): { key: 'nav.live.later' | 'nav.live.sooner' | 'nav.live.same'; min: number } {
  const min = Math.round(Math.abs(deltaS) / 60);
  if (!Number.isFinite(deltaS) || min < 1) return { key: 'nav.live.same', min: 0 };
  return { key: deltaS > 0 ? 'nav.live.later' : 'nav.live.sooner', min };
}
