import { describe, expect, it } from 'vitest';
import {
  EMPTY_LIFETIME,
  aggregateFor,
  badgeProgress,
  computeStats,
  foldLifetime,
  mergeLifetime,
  parseLifetime,
  recordBadges,
  type TripSummary,
  type WalkSummary,
} from '../src/stats';

const H = 3600_000;
const D = 24 * H;
const NOW = Date.UTC(2025, 5, 15, 12);
const trip = (id: string, at: number, o: Partial<TripSummary> = {}): TripSummary => ({
  id,
  startedAt: at,
  endedAt: at + 600_000,
  distanceM: 10_000,
  durationS: 600,
  topSpeedKph: 90,
  avgSpeedKph: 60,
  score: 90,
  passenger: false,
  events: {},
  ...o,
});
const walk = (at: number, m: number): WalkSummary => ({ startedAt: at, endedAt: at + 1800_000, distanceM: m, kind: 'walk' });

/** What db.purgeOlderThan does (D144): record badges, fold the rows that go, keep the rest. */
function purge(trips: TripSummary[], walks: WalkSummary[], cutoff: number, life = EMPTY_LIFETIME) {
  const badges = computeStats({ trips, walks, visits: [], lifetime: life }, 'all', NOW, 0).badges;
  const l = foldLifetime(recordBadges(life, badges, NOW), trips.filter((t) => t.endedAt < cutoff), walks.filter((w) => w.endedAt < cutoff), cutoff);
  return { lifetime: l, trips: trips.filter((t) => t.endedAt >= cutoff), walks: walks.filter((w) => w.endedAt >= cutoff) };
}

describe('lifetime (D144)', () => {
  const trips = [
    trip('old1', NOW - 60 * D, { distanceM: 300_000, score: 96, topSpeedKph: 140, events: { hardBrake: 2, lateNight: 1 } }),
    trip('old2', NOW - 50 * D, { distanceM: 250_000, score: 80, events: { speeding: 1 } }),
    trip('oldP', NOW - 45 * D, { distanceM: 99_000, passenger: true }),
    trip('new1', NOW - 2 * D, { distanceM: 20_000, score: 95, topSpeedKph: 100 }),
    trip('new2', NOW - D, { distanceM: 5_000, score: null }),
  ];
  const walks = [walk(NOW - 40 * D, 30_000), walk(NOW - 3 * D, 25_000)];
  const cutoff = NOW - 30 * D;

  it("'All' after the purge equals 'All' before it, without counting anything twice", () => {
    const before = computeStats({ trips, walks, visits: [] }, 'all', NOW, 0);
    const p = purge(trips, walks, cutoff);
    const after = computeStats({ trips: p.trips, walks: p.walks, visits: [], lifetime: p.lifetime }, 'all', NOW, 0);
    expect(p.trips.map((t) => t.id)).toEqual(['new1', 'new2']);
    for (const k of ['drivenKm', 'walkedKm', 'trips', 'avgScore', 'topSpeedKph', 'events', 'longestTrip'] as const) {
      expect(k === 'longestTrip' ? after.longestTrip?.km : after[k]).toEqual(k === 'longestTrip' ? before.longestTrip?.km : before[k]);
    }
    expect(before.badges).toContain('roadWarrior');
    expect(after.badges).toEqual(expect.arrayContaining(before.badges));
    // A second purge with nothing new to fold changes nothing.
    const again = purge(p.trips, p.walks, cutoff, p.lifetime);
    expect(again.lifetime.drives).toBe(p.lifetime.drives);
    expect(again.lifetime.drivenM).toBe(p.lifetime.drivenM);
  });

  it('week and month never use the lifetime', () => {
    const p = purge(trips, walks, cutoff);
    const plain = computeStats({ trips: p.trips, walks: p.walks, visits: [] }, 'month', NOW, 0);
    const withLife = computeStats({ trips: p.trips, walks: p.walks, visits: [], lifetime: p.lifetime }, 'month', NOW, 0);
    expect(withLife).toEqual(plain);
  });

  it('recorded badges stay earned once their rows are gone, and progress shows them done', () => {
    const many = Array.from({ length: 5 }, (_, i) => trip(`s${i}`, NOW - (40 + i) * D, { score: 97 }));
    const p = purge(many, [], cutoff);
    expect(p.trips).toEqual([]);
    expect(p.lifetime.badges.smoothOperator).toBe(NOW);
    const s = computeStats({ trips: [], walks: [], visits: [], lifetime: p.lifetime }, 'all', NOW, 0);
    expect(s.badges).toContain('smoothOperator');
    expect(badgeProgress('smoothOperator', { trips: [], walks: [], visits: [], lifetime: p.lifetime }, s, 0).done).toBe(true);
  });

  it('leaderboard all-time aggregate adds the lifetime', () => {
    const before = aggregateFor({ trips, walks, visits: [] }, 'all', NOW, 0);
    const p = purge(trips, walks, cutoff);
    const after = aggregateFor({ trips: p.trips, walks: p.walks, visits: [], lifetime: p.lifetime }, 'all', NOW, 0);
    for (const k of ['drives', 'drivenKm', 'walks', 'walkedKm', 'longestKm', 'score', 'scoredKm', 'eventsPer100', 'topKph', 'driveHours'] as const) {
      expect(after[k]).toBe(before[k]);
    }
  });

  it('restore keeps the lifetime covering more and merges badges', () => {
    const a = { ...recordBadges(EMPTY_LIFETIME, ['walker'], 100), before: 10, drives: 3 };
    const b = { ...recordBadges(EMPTY_LIFETIME, ['walker', 'nightOwl'], 50), before: 20, drives: 7 };
    const m = mergeLifetime(a, b);
    expect(m.drives).toBe(7);
    expect(m.before).toBe(20);
    expect(m.badges).toEqual({ walker: 50, nightOwl: 50 });
    expect(mergeLifetime(b, parseLifetime(undefined)).drives).toBe(7);
  });

  it('parse drops malformed values and unknown badges', () => {
    const l = parseLifetime({ drives: -3, drivenM: 'x', topKph: 120, events: { hardBrake: 2, bad: NaN }, badges: { walker: 5, nope: 1 } });
    expect(l.drives).toBe(0);
    expect(l.drivenM).toBe(0);
    expect(l.topKph).toBe(120);
    expect(l.events).toEqual({ hardBrake: 2 });
    expect(l.badges).toEqual({ walker: 5 });
    expect(parseLifetime('garbage')).toEqual(EMPTY_LIFETIME);
  });
});
