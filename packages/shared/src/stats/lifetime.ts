import type { RiskyEventKind } from '../driving/types';
import { BADGES, type BadgeId, type TripSummary, type WalkSummary } from './core';

/**
 * Lifetime counters (D144): what the retention purge removed, kept as totals so "All" stats and badges do not shrink.
 * Counters only: no coordinates, no trip ids, no route data, no place names.
 */
export interface Lifetime {
  v: 1;
  /** Purge cutoff (ms) these counters cover: stored rows all ended at or after it. 0 = nothing folded yet. */
  before: number;
  drives: number;
  drivenM: number;
  driveS: number;
  /** Distance of scored drives and Σ score × distance, for the distance-weighted average. */
  scoredM: number;
  scoreDist: number;
  topKph: number;
  longestM: number;
  events: Partial<Record<RiskyEventKind, number>>;
  /** Badge counters that need history: drives scoring ≥ 95, drives with a late-night event. */
  smooth: number;
  lateNight: number;
  walks: number;
  walkedM: number;
  walkS: number;
  /** Earned badges and the time each was first recorded. */
  badges: Partial<Record<BadgeId, number>>;
}

export const EMPTY_LIFETIME: Lifetime = {
  v: 1,
  before: 0,
  drives: 0,
  drivenM: 0,
  driveS: 0,
  scoredM: 0,
  scoreDist: 0,
  topKph: 0,
  longestM: 0,
  events: {},
  smooth: 0,
  lateNight: 0,
  walks: 0,
  walkedM: 0,
  walkS: 0,
  badges: {},
};

const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);

/** Defensive read of a stored or restored row: anything malformed counts as zero. */
export function parseLifetime(x: unknown): Lifetime {
  if (!x || typeof x !== 'object') return { ...EMPTY_LIFETIME, events: {}, badges: {} };
  const o = x as Record<string, unknown>;
  const events: Lifetime['events'] = {};
  if (o.events && typeof o.events === 'object') {
    for (const [k, n] of Object.entries(o.events as Record<string, unknown>)) if (num(n) > 0) events[k as RiskyEventKind] = num(n);
  }
  const badges: Lifetime['badges'] = {};
  if (o.badges && typeof o.badges === 'object') {
    for (const [k, at] of Object.entries(o.badges as Record<string, unknown>)) if ((BADGES as readonly string[]).includes(k)) badges[k as BadgeId] = num(at);
  }
  return {
    v: 1,
    before: num(o.before),
    drives: num(o.drives),
    drivenM: num(o.drivenM),
    driveS: num(o.driveS),
    scoredM: num(o.scoredM),
    scoreDist: num(o.scoreDist),
    topKph: num(o.topKph),
    longestM: num(o.longestM),
    events,
    smooth: num(o.smooth),
    lateNight: num(o.lateNight),
    walks: num(o.walks),
    walkedM: num(o.walkedM),
    walkS: num(o.walkS),
    badges,
  };
}

/** Adds the trips and walks about to be purged. Passenger trips never count (as in computeStats). */
export function foldLifetime(l: Lifetime, trips: TripSummary[], walks: WalkSummary[], before: number): Lifetime {
  const out: Lifetime = { ...l, events: { ...l.events }, badges: { ...l.badges }, before: Math.max(l.before, before) };
  for (const t of trips) {
    if (t.passenger) continue;
    out.drives++;
    out.drivenM += t.distanceM;
    out.driveS += t.durationS;
    if (t.score !== null) {
      out.scoredM += t.distanceM;
      out.scoreDist += t.score * t.distanceM;
    }
    out.topKph = Math.max(out.topKph, t.topSpeedKph);
    out.longestM = Math.max(out.longestM, t.distanceM);
    for (const [k, n] of Object.entries(t.events)) out.events[k as RiskyEventKind] = (out.events[k as RiskyEventKind] ?? 0) + (n ?? 0);
    if ((t.score ?? 0) >= 95) out.smooth++;
    if ((t.events.lateNight ?? 0) > 0) out.lateNight++;
  }
  for (const w of walks) {
    out.walks++;
    out.walkedM += w.distanceM;
    out.walkS += Math.max(0, (w.endedAt - w.startedAt) / 1000);
  }
  return out;
}

/** Records badges not yet recorded, dated `now`. */
export function recordBadges(l: Lifetime, badges: readonly BadgeId[], now: number): Lifetime {
  const add = badges.filter((b) => l.badges[b] === undefined);
  if (add.length === 0) return l;
  const out: Lifetime = { ...l, badges: { ...l.badges } };
  for (const b of add) out.badges[b] = now;
  return out;
}

/**
 * Restore (D144): keep the lifetime that covers more (later `before`); badges from both, earliest date kept.
 * Backup rows that ended before the result's `before` are already counted and must be skipped by the caller.
 */
export function mergeLifetime(local: Lifetime, backup: Lifetime): Lifetime {
  const base = backup.before > local.before ? backup : local;
  const badges: Lifetime['badges'] = { ...base.badges };
  for (const src of [local, backup]) {
    for (const [k, at] of Object.entries(src.badges) as [BadgeId, number][]) {
      const cur = badges[k];
      badges[k] = cur === undefined ? at : Math.min(cur, at);
    }
  }
  return { ...base, events: { ...base.events }, badges };
}

/** Recorded badge ids, in BADGES order. */
export function lifetimeBadges(l: Lifetime | null | undefined): BadgeId[] {
  return l ? BADGES.filter((b) => l.badges[b] !== undefined) : [];
}
