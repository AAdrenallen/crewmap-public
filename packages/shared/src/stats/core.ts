import { haversineM } from '../geo';
import type { RiskyEventKind } from '../driving/types';
import type { Lifetime } from './lifetime';

export interface TripSummary {
  id: string;
  startedAt: number;
  endedAt: number;
  distanceM: number;
  durationS: number;
  topSpeedKph: number;
  avgSpeedKph: number;
  score: number | null;
  passenger: boolean;
  events: Partial<Record<RiskyEventKind, number>>;
}

export interface WalkSummary {
  startedAt: number;
  endedAt: number;
  distanceM: number;
  kind: 'walk' | 'run';
  /** Steps counted during the walk (hardware counter), when available. */
  steps?: number;
}

/** A stay of ≥ 10 min somewhere. `city` from reverse geocoding (cached), `placeKey` a ~150 m cell or saved place id. */
export interface Visit {
  t: number;
  placeKey: string;
  city: string | null;
}

export type Period = 'week' | 'month' | 'all';

export interface Stats {
  period: Period;
  drivenKm: number;
  walkedKm: number;
  movingMin: number;
  trips: number;
  avgScore: number | null;
  /** Distance-weighted score per ISO week (oldest → newest), for trend charts. */
  scoreTrend: { weekStart: number; score: number | null; km: number }[];
  events: Partial<Record<RiskyEventKind, number>>;
  longestTrip: { id: string; km: number } | null;
  topSpeedKph: number;
  places: number;
  cities: number;
  /** Consecutive days (ending today/yesterday) with any tracked movement. */
  activeStreakDays: number;
  /** Consecutive scored trips with score ≥ 90. */
  cleanTripStreak: number;
  badges: BadgeId[];
}

export const BADGES = [
  'smoothOperator',
  'nightOwl',
  'roadWarrior',
  'explorer',
  'earlyBird',
  'weekStreak',
  'featherFoot',
  'walker',
] as const;
export type BadgeId = (typeof BADGES)[number];

const DAY = 86_400_000;

/** Local-midnight-aligned day index using a fixed UTC offset (minutes), so tests are timezone-independent. */
export function dayOf(t: number, tzOffsetMin: number): number {
  return Math.floor((t + tzOffsetMin * 60_000) / DAY);
}

export function weekStart(t: number, tzOffsetMin: number): number {
  const d = dayOf(t, tzOffsetMin);
  const dow = (d + 3) % 7; // 1970-01-01 was a Thursday → Monday-based week
  return (d - dow) * DAY - tzOffsetMin * 60_000;
}

export function periodStart(period: Period, now: number, tzOffsetMin: number): number {
  if (period === 'all') return -Infinity;
  if (period === 'week') return weekStart(now, tzOffsetMin);
  const local = new Date(now + tzOffsetMin * 60_000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - tzOffsetMin * 60_000;
}

export function computeStats(
  input: { trips: TripSummary[]; walks: WalkSummary[]; visits: Visit[]; lateNightTrips?: number; lifetime?: Lifetime | null },
  period: Period,
  now: number,
  tzOffsetMin: number,
): Stats {
  const from = periodStart(period, now, tzOffsetMin);
  const trips = input.trips.filter((t) => t.startedAt >= from && !t.passenger);
  const walks = input.walks.filter((w) => w.startedAt >= from);
  const visits = input.visits.filter((v) => v.t >= from);
  const scored = trips.filter((t) => t.score !== null);
  const wsum = scored.reduce((s, t) => s + t.distanceM, 0);
  const events: Partial<Record<RiskyEventKind, number>> = {};
  for (const t of trips) for (const [k, n] of Object.entries(t.events)) events[k as RiskyEventKind] = (events[k as RiskyEventKind] ?? 0) + (n ?? 0);
  const longest = trips.reduce<TripSummary | null>((m, t) => (!m || t.distanceM > m.distanceM ? t : m), null);

  // Weekly trend over the last 8 weeks (or the whole period for 'all', capped at 26).
  const weeks = period === 'week' ? 1 : period === 'month' ? 5 : 26;
  const trend: Stats['scoreTrend'] = [];
  const thisWeek = weekStart(now, tzOffsetMin);
  for (let i = weeks - 1; i >= 0; i--) {
    const ws = thisWeek - i * 7 * DAY;
    const wt = input.trips.filter((t) => !t.passenger && t.startedAt >= ws && t.startedAt < ws + 7 * DAY);
    const sc = wt.filter((t) => t.score !== null);
    const w = sc.reduce((s, t) => s + t.distanceM, 0);
    trend.push({
      weekStart: ws,
      score: w > 0 ? Math.round(sc.reduce((s, t) => s + t.score! * t.distanceM, 0) / w) : null,
      km: Math.round(wt.reduce((s, t) => s + t.distanceM, 0) / 100) / 10,
    });
  }

  // Active streak: consecutive days with a trip or walk, ending today or yesterday (all-time data).
  const days = new Set<number>();
  for (const t of input.trips) days.add(dayOf(t.startedAt, tzOffsetMin));
  for (const w of input.walks) days.add(dayOf(w.startedAt, tzOffsetMin));
  let streak = 0;
  let d = dayOf(now, tzOffsetMin);
  if (!days.has(d)) d--;
  while (days.has(d)) {
    streak++;
    d--;
  }

  // Clean-trip streak: most recent consecutive scored trips ≥ 90.
  let clean = 0;
  for (const t of [...input.trips].filter((x) => x.score !== null && !x.passenger).sort((a, b) => b.startedAt - a.startedAt)) {
    if (t.score! >= 90) clean++;
    else break;
  }

  const stats: Stats = {
    period,
    drivenKm: round1(trips.reduce((s, t) => s + t.distanceM, 0) / 1000),
    walkedKm: round1(walks.reduce((s, w) => s + w.distanceM, 0) / 1000),
    movingMin: Math.round((trips.reduce((s, t) => s + t.durationS, 0) + walks.reduce((s, w) => s + (w.endedAt - w.startedAt) / 1000, 0)) / 60),
    trips: trips.length,
    avgScore: wsum > 0 ? Math.round(scored.reduce((s, t) => s + t.score! * t.distanceM, 0) / wsum) : null,
    scoreTrend: trend,
    events,
    longestTrip: longest ? { id: longest.id, km: round1(longest.distanceM / 1000) } : null,
    topSpeedKph: trips.reduce((m, t) => Math.max(m, t.topSpeedKph), 0),
    places: new Set(visits.map((v) => v.placeKey)).size,
    cities: new Set(visits.map((v) => v.city).filter((c): c is string => !!c)).size,
    activeStreakDays: streak,
    cleanTripStreak: clean,
    badges: [],
  };
  // 'All' adds what the retention purge folded away (D144); the folded rows are gone, so nothing counts twice.
  const life = period === 'all' ? input.lifetime : null;
  if (life) {
    const scoredM = wsum + life.scoredM;
    stats.drivenKm = round1(trips.reduce((s, t) => s + t.distanceM, 0) / 1000 + life.drivenM / 1000);
    stats.walkedKm = round1(walks.reduce((s, w) => s + w.distanceM, 0) / 1000 + life.walkedM / 1000);
    stats.movingMin = Math.round((trips.reduce((s, t) => s + t.durationS, 0) + walks.reduce((s, w) => s + (w.endedAt - w.startedAt) / 1000, 0) + life.driveS + life.walkS) / 60);
    stats.trips += life.drives;
    stats.avgScore = scoredM > 0 ? Math.round((scored.reduce((s, t) => s + t.score! * t.distanceM, 0) + life.scoreDist) / scoredM) : null;
    for (const [k, n] of Object.entries(life.events)) events[k as RiskyEventKind] = (events[k as RiskyEventKind] ?? 0) + (n ?? 0);
    if (life.longestM > (longest?.distanceM ?? 0)) stats.longestTrip = { id: '', km: round1(life.longestM / 1000) };
    stats.topSpeedKph = Math.max(stats.topSpeedKph, life.topKph);
  }
  stats.badges = badgesFor({ ...input, lifetime: life }, stats, tzOffsetMin);
  return stats;
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

/** `lifetime` (D144, 'All' only): purged drives still count, and badges recorded before a purge stay earned. */
export function badgesFor(input: { trips: TripSummary[]; walks: WalkSummary[]; visits: Visit[]; lifetime?: Lifetime | null }, s: Stats, tzOffsetMin: number): BadgeId[] {
  const out: BadgeId[] = [];
  const life = input.lifetime;
  const all = input.trips.filter((t) => !t.passenger);
  if (all.filter((t) => (t.score ?? 0) >= 95).length + (life?.smooth ?? 0) >= 5) out.push('smoothOperator');
  if (all.filter((t) => (t.events.lateNight ?? 0) > 0).length + (life?.lateNight ?? 0) >= 3) out.push('nightOwl');
  if (s.drivenKm >= 500) out.push('roadWarrior');
  if (new Set(input.visits.map((v) => v.city).filter(Boolean)).size >= 10) out.push('explorer');
  if (all.some((t) => {
    const h = new Date(t.startedAt + tzOffsetMin * 60_000).getUTCHours();
    return h >= 4 && h < 6;
  })) out.push('earlyBird');
  if (s.activeStreakDays >= 7) out.push('weekStreak');
  const recent = [...all].sort((a, b) => b.startedAt - a.startedAt).slice(0, 20);
  if (recent.length >= 20 && recent.every((t) => (t.events.hardBrake ?? 0) === 0)) out.push('featherFoot');
  if (s.walkedKm >= 50) out.push('walker');
  if (!life) return out;
  const earned = new Set(out);
  return BADGES.filter((b) => earned.has(b) || life.badges[b] !== undefined);
}

// --- Visibility (F1e) -------------------------------------------------------------------------------------------------

export interface StatsVisibility {
  score: boolean;
  distance: boolean;
  topSpeed: boolean;
  events: boolean;
  trips: boolean;
  places: boolean;
  streaks: boolean;
  badges: boolean;
  /** Home leave / return counts (leaderboard aggregate only, D57). */
  home: boolean;
}

export const DEFAULT_VISIBILITY: StatsVisibility = {
  score: true,
  distance: true,
  topSpeed: true,
  events: false,
  trips: true,
  places: false,
  streaks: true,
  badges: true,
  home: false,
};

/** The only stats that ever leave the phone: fields the owner allowed, nothing else. */
export type SharedStats = Partial<Omit<Stats, 'period'>> & { period: Period; updatedAt: number };

export function shareableStats(s: Stats, v: StatsVisibility, now: number): SharedStats {
  const out: SharedStats = { period: s.period, updatedAt: now };
  if (v.score) {
    out.avgScore = s.avgScore;
    out.scoreTrend = s.scoreTrend;
  }
  if (v.distance) {
    out.drivenKm = s.drivenKm;
    out.walkedKm = s.walkedKm;
    out.movingMin = s.movingMin;
    out.longestTrip = s.longestTrip ? { id: '', km: s.longestTrip.km } : null;
  }
  if (v.topSpeed) out.topSpeedKph = s.topSpeedKph;
  if (v.events) out.events = s.events;
  if (v.trips) out.trips = s.trips;
  if (v.places) {
    out.places = s.places;
    out.cities = s.cities;
  }
  if (v.streaks) {
    out.activeStreakDays = s.activeStreakDays;
    out.cleanTripStreak = s.cleanTripStreak;
  }
  if (v.badges) out.badges = s.badges;
  return out;
}

/** Which shared fields each visibility switch carries (kept in step with `shareableStats`). */
const VIS_FIELDS: Record<keyof StatsVisibility, (keyof SharedStats)[]> = {
  score: ['avgScore', 'scoreTrend'],
  distance: ['drivenKm', 'walkedKm', 'movingMin', 'longestTrip'],
  topSpeed: ['topSpeedKph'],
  events: ['events'],
  trips: ['trips'],
  places: ['places', 'cities'],
  streaks: ['activeStreakDays', 'cleanTripStreak'],
  badges: ['badges'],
  home: [],
};

/** Everything on: the full shareable summary, narrowed per crew afterwards with `restrictShared`. */
export const ALL_VISIBLE: StatsVisibility = { score: true, distance: true, topSpeed: true, events: true, trips: true, places: true, streaks: true, badges: true, home: true };

/** Drop the fields a visibility forbids from an already shareable summary. */
export function restrictShared(s: SharedStats, v: StatsVisibility): SharedStats {
  const out: SharedStats = { ...s };
  for (const [k, fields] of Object.entries(VIS_FIELDS) as [keyof StatsVisibility, (keyof SharedStats)[]][]) {
    if (!v[k]) for (const f of fields) delete out[f];
  }
  return out;
}

export type LeaderboardMetric = 'avgScore' | 'drivenKm' | 'walkedKm' | 'activeStreakDays' | 'cleanTripStreak' | 'cities';

/** Rank people by a metric, using only what each one shares (missing = not ranked). */
export function leaderboard(entries: { id: string; stats: SharedStats }[], metric: LeaderboardMetric): { id: string; value: number; rank: number }[] {
  const rows = entries
    .map((e) => ({ id: e.id, value: e.stats[metric] as number | null | undefined }))
    .filter((r): r is { id: string; value: number } => typeof r.value === 'number')
    .sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));
  let rank = 0;
  let prev: number | null = null;
  return rows.map((r, i) => {
    if (r.value !== prev) rank = i + 1;
    prev = r.value;
    return { ...r, rank };
  });
}

// --- Walks and stays --------------------------------------------------------------------------------------------------

/**
 * Walk distance the way the health apps do it (docs/RESEARCH.md "Walk distance"): the hardware step counter
 * (sensor hub, ~free) × a stride that depends on cadence, learnt per user from GPS. Apple keeps a GPS calibration
 * factor per step-frequency band (US10352724) and calibrates only on steady-cadence stretches with good GPS
 * (US8187182); Fitbit starts from ~0.415 × height. We start from a population stride-vs-cadence line, learn a factor
 * per band, and fuse GPS and steps per segment by inverse variance, so neither a coarse fix nor a stale stride
 * dominates. No extra GPS is ever requested for this.
 */
export const WALK = {
  /** Fixes worse than this are ignored for distance (time still counts). */
  maxFixAccM: 100,
  /** A segment between two fixes this good is counted in full when there are no steps. */
  goodSegAccM: 30,
  /** Population prior: stride (m) = a + b × cadence (steps/s); ≈0.57 m at 1.5, 0.78 at 1.8, 1.45 at 2.8 (jog). */
  priorA: -0.45,
  priorB: 0.68,
  strideMinM: 0.3,
  strideMaxM: 1.9,
  /** Cadence band edges (steps/s): slow walk, walk, brisk, power walk, jog, run. */
  bands: [1.4, 1.7, 2.0, 2.4, 2.8],
  cadenceMin: 0.8,
  cadenceMax: 3.8,
  /** Calibration stretch: ≥ this long and steps, both ends and every fix in it ≤ calibAccM, cadence within ±15 %. */
  calibMinS: 60,
  calibMinSteps: 60,
  calibAccM: 20,
  calibCadenceTol: 0.15,
  /** EMA weight of a new calibration factor (adapts to shoes, injuries, age); a band needs this weight to be used. */
  factorAlpha: 0.3,
  bandMinWeight: 2,
  /** Relative distance error of steps × stride: band calibrated, only an overall factor, prior only. */
  relErrBand: 0.04,
  relErrGlobal: 0.07,
  relErrPrior: 0.12,
  /** Cadence at or above which a walk counts as a run (health apps classify by cadence, not GPS speed). */
  runCadence: 2.5,
} as const;

export interface StrideState {
  /** Per band: learnt factor over the prior and its (capped) weight. */
  f: number[];
  w: number[];
}

/** Per-user stride by cadence: the prior line × a GPS-learnt factor per cadence band (overall factor as fallback). */
export class StrideModel {
  readonly f: number[];
  readonly w: number[];

  constructor(st?: StrideState | number | null) {
    const n = WALK.bands.length + 1;
    this.f = Array(n).fill(1);
    this.w = Array(n).fill(0);
    this.load(st);
  }

  /** Replace the learnt state in place (shared with a running WalkTracker). A number is a pre-cadence single stride
   *  (m, learnt at walking pace): it seeds the walking band at weight 1, i.e. the overall factor. Corrupt = prior. */
  load(st: StrideState | number | null | undefined): void {
    const n = this.f.length;
    if (typeof st === 'number') {
      if (!Number.isFinite(st)) return;
      // From the prior each time: a re-start before the first saved walk must not learn the same seed twice.
      this.f.fill(1);
      this.w.fill(0);
      this.learn(1.8, st);
      return;
    }
    if (!st || !Array.isArray(st.f) || !Array.isArray(st.w) || st.f.length !== n || st.w.length !== n || ![...st.f, ...st.w].every((x) => Number.isFinite(x))) return;
    this.f.splice(0, n, ...st.f);
    this.w.splice(0, n, ...st.w);
  }

  static band(cadence: number): number {
    let i = 0;
    while (i < WALK.bands.length && cadence >= WALK.bands[i]!) i++;
    return i;
  }

  private static prior(cadence: number): number {
    return WALK.priorA + WALK.priorB * cadence;
  }

  private global(): number | null {
    const W = this.w.reduce((a, b) => a + b, 0);
    return W > 0 ? this.f.reduce((a, f, i) => a + f * this.w[i]!, 0) / W : null;
  }

  /** Stride (m) at a cadence and its relative error. */
  stride(cadence: number): { m: number; rel: number } {
    const b = StrideModel.band(cadence);
    const g = this.global();
    const [k, rel] = this.w[b]! >= WALK.bandMinWeight ? [this.f[b]!, WALK.relErrBand] : g !== null ? [g, WALK.relErrGlobal] : [1, WALK.relErrPrior];
    return { m: Math.min(WALK.strideMaxM, Math.max(WALK.strideMinM, StrideModel.prior(cadence) * k)), rel };
  }

  /** A clean GPS stretch: measured stride at this cadence. Returns false when it was implausible and ignored. */
  learn(cadence: number, strideM: number): boolean {
    if (cadence < WALK.cadenceMin || cadence > WALK.cadenceMax || strideM < WALK.strideMinM || strideM > WALK.strideMaxM) return false;
    const k = strideM / StrideModel.prior(cadence);
    if (!(k > 0.5 && k < 2)) return false;
    const b = StrideModel.band(cadence);
    this.f[b] = this.w[b] === 0 ? k : this.f[b]! + WALK.factorAlpha * (k - this.f[b]!);
    this.w[b] = Math.min(10, this.w[b]! + 1);
    return true;
  }

  toJSON(): StrideState {
    return { f: this.f, w: this.w };
  }
}

type WalkFix = { t: number; lat: number; lng: number; speed: number | null; accuracy?: number };

/**
 * GPS waiting for the steps that cover it. The step counter is read when a fix is processed, and lags (non-wakeup
 * sensor, deferred fix batches), so GPS segments are held until a reading adds steps, then fused as one stretch.
 */
interface Span {
  /** Counter reading and fix time at the start of the stretch. */
  steps: number;
  t: number;
  gpsM: number;
  gatedM: number;
  /** Summed GPS variance (m²) and the worst fix accuracy in the stretch. */
  varM2: number;
  worst: number;
}

interface Calib {
  t0: number;
  steps0: number;
  gpsM: number;
}

/** Detects walks/runs from fixes + activity: on-foot activity at 0.5–4.5 m/s for ≥ 3 min and ≥ 200 m. */
export class WalkTracker {
  private cur: {
    start: number;
    last: number;
    dist: number;
    /** Last fix used for distance (good enough). */
    prev: { lat: number; lng: number; acc: number };
    runS: number;
    totS: number;
    steps: number;
    stepS: number;
    idleSince: number | null;
    /** Null until the step counter first reports during this walk. */
    span: Span | null;
    lastSteps: number | null;
    calib: Calib | null;
  } | null = null;

  constructor(private readonly model: StrideModel = new StrideModel()) {}

  /** A walk is being tracked (the app counts steps meanwhile). */
  get active(): boolean {
    return this.cur !== null;
  }

  /**
   * `steps`: the step counter's running total since the walk started, read now (null = no counter). `fresh`: the fix
   * is recent enough to pair with that reading; a stale (batched) fix only adds GPS to the open stretch.
   */
  onFix(f: WalkFix, onFoot: boolean, steps: number | null = null, fresh = true): WalkSummary | null {
    const v = f.speed ?? 0;
    const acc = f.accuracy ?? 0;
    const moving = onFoot && v >= 0.5 && v <= 4.5;
    if (!this.cur) {
      if (moving && acc <= WALK.maxFixAccM)
        this.cur = { start: f.t, last: f.t, dist: 0, prev: { lat: f.lat, lng: f.lng, acc }, runS: 0, totS: 0, steps: 0, stepS: 0, idleSince: null, span: null, lastSteps: null, calib: null };
      return null;
    }
    const c = this.cur;
    if (steps !== null) c.lastSteps = steps;
    const dt = (f.t - c.last) / 1000;
    if (moving) {
      if (acc <= WALK.maxFixAccM) this.segment(f, acc, fresh ? steps : null);
      c.totS += dt;
      if (v > 2.5) c.runS += dt;
      c.last = f.t;
      c.idleSince = null;
      return null;
    }
    c.idleSince ??= f.t;
    if (!onFoot || f.t - c.idleSince > 120_000) return this.close();
    return null;
  }

  private segment(f: WalkFix, acc: number, steps: number | null): void {
    const c = this.cur!;
    const p = c.prev;
    const gps = haversineM(p, f);
    const worst = Math.max(acc, p.acc);
    // Coarse fixes count only the move beyond their own uncertainty (no phantom metres from Wi-Fi jitter).
    const gated = worst <= WALK.goodSegAccM ? gps : Math.max(0, gps - worst);
    c.prev = { lat: f.lat, lng: f.lng, acc };
    if (!c.span) {
      c.dist += gated;
      if (steps !== null) c.span = { steps, t: f.t, gpsM: 0, gatedM: 0, varM2: 0, worst: 0 };
      return;
    }
    const sp = c.span;
    sp.gpsM += gps;
    sp.gatedM += gated;
    sp.varM2 += Math.max(1, Math.hypot(acc, p.acc) / 2) ** 2;
    sp.worst = Math.max(sp.worst, worst);
    if (steps === null) return;
    const ds = steps - sp.steps;
    const sec = (f.t - sp.t) / 1000;
    const cad = sec > 0 ? ds / sec : 0;
    // No new steps yet (lag) or an impossible cadence (a lagging burst): keep holding.
    if (ds <= 0 || cad < WALK.cadenceMin || cad > WALK.cadenceMax) return;
    this.fuse(sp, ds, sec, cad);
    c.span = { steps, t: f.t, gpsM: 0, gatedM: 0, varM2: 0, worst: 0 };
  }

  /** One stretch: GPS and steps × stride fused by inverse variance; a clean steady stretch teaches the model. */
  private fuse(sp: Span, ds: number, sec: number, cad: number): void {
    const c = this.cur!;
    const st = this.model.stride(cad);
    const dSteps = ds * st.m;
    const vs = Math.max(0.25, st.rel * dSteps) ** 2;
    const vg = sp.varM2;
    // No usable fix in the stretch (all over the accuracy gate): steps alone.
    c.dist += vg > 0 ? (sp.gatedM / vg + dSteps / vs) / (1 / vg + 1 / vs) : dSteps;
    c.steps += ds;
    c.stepS += sec;
    this.calibrate(sp, ds, sec, cad);
  }

  private calibrate(sp: Span, ds: number, sec: number, cad: number): void {
    const c = this.cur!;
    if (sp.worst > WALK.calibAccM) {
      c.calib = null;
      return;
    }
    let k = c.calib;
    if (k && k.t0 < sp.t) {
      const sofar = (sp.steps - k.steps0) / ((sp.t - k.t0) / 1000);
      if (Math.abs(cad - sofar) > sofar * WALK.calibCadenceTol) k = null;
    }
    k ??= { t0: sp.t, steps0: sp.steps, gpsM: 0 };
    k.gpsM += sp.gpsM;
    const n = sp.steps + ds - k.steps0;
    const total = (sp.t - k.t0) / 1000 + sec;
    if (total >= WALK.calibMinS && n >= WALK.calibMinSteps) {
      this.model.learn(n / total, k.gpsM / n);
      c.calib = null;
    } else c.calib = k;
  }

  close(): WalkSummary | null {
    const c = this.cur;
    this.cur = null;
    if (!c) return null;
    // Flush the open stretch: by close the walker has stopped, so the latest reading covers it.
    if (c.span) {
      const sp = c.span;
      const ds = c.lastSteps !== null ? c.lastSteps - sp.steps : 0;
      const sec = (c.last - sp.t) / 1000;
      const cad = sec > 0 ? ds / sec : 0;
      if (ds > 0 && cad >= WALK.cadenceMin && cad <= WALK.cadenceMax) {
        this.cur = c;
        this.fuse(sp, ds, sec, cad);
        this.cur = null;
      } else c.dist += sp.gatedM;
    }
    if (c.last - c.start < 180_000 || c.dist < 200) return null;
    const cadence = c.stepS > 0 ? c.steps / c.stepS : null;
    const run = cadence !== null && c.steps >= WALK.calibMinSteps ? cadence >= WALK.runCadence : c.runS > c.totS / 2;
    return { startedAt: c.start, endedAt: c.last, distanceM: c.dist, kind: run ? 'run' : 'walk', ...(c.steps > 0 ? { steps: c.steps } : {}) };
  }
}

/** Stay tuning: a coarse fix never breaks a stay unless it is clearly outside; the visit is the accuracy-weighted centre. */
export const STAY = { radiusM: 120, minMs: 10 * 60_000, maxFixAccM: 250 } as const;

/** Detects stays (≥ 10 min within 120 m) → visits, like iOS visits: anchored on the accuracy-weighted centre. */
export class StayDetector {
  private anchor: { lat: number; lng: number; t: number; w: number } | null = null;
  private emitted = false;

  onFix(f: { t: number; lat: number; lng: number; accuracy?: number }): { lat: number; lng: number; t: number } | null {
    const acc = Math.max(5, f.accuracy ?? 20);
    if (acc > STAY.maxFixAccM) return null;
    const w = 1 / (acc * acc);
    // Outside only when even the fix's uncertainty can't put it inside.
    if (!this.anchor || haversineM(this.anchor, f) - acc > STAY.radiusM) {
      this.anchor = { lat: f.lat, lng: f.lng, t: f.t, w };
      this.emitted = false;
      return null;
    }
    const a = this.anchor;
    const k = w / (a.w + w);
    a.lat += (f.lat - a.lat) * k;
    a.lng += (f.lng - a.lng) * k;
    a.w += w;
    if (!this.emitted && f.t - a.t >= STAY.minMs) {
      this.emitted = true;
      return { lat: a.lat, lng: a.lng, t: a.t };
    }
    return null;
  }
}

/** ~150 m cell key for unnamed places. */
export function cellKey(lat: number, lng: number): string {
  return `${Math.round(lat / 0.00135)}:${Math.round(lng / 0.0019)}`;
}

