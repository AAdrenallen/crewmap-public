/**
 * End-of-navigation trip summary + on-device ETA calibration. Pure (no platform, no I/O).
 *
 * Stable API for the summary UI:
 *
 *   buildNavSummary(input: NavSummaryInput): NavSummary
 *     input  = { startedAt, endedAt, samples: NavSample[], events: RiskyEvent[], routes: NavRoute[] (every route
 *              followed, first = the one at start), expectedS (traffic-aware route duration at start), destination,
 *              places: LatLng[] (saved places, own + crew), hasCrew, arrived }
 *     output = NavSummary (see the interface): distanceKm, durationS, movingS, topSpeedKph, avgSpeedKph,
 *              expectedS, actualS (driving time without stops), deltaS (actualS − expectedS: > 0 slower, < 0 faster),
 *              stops { count, totalS, items[] }, events / eventCounts / score, chart { t[], speedKph[], limitKph[] |
 *              null } (≤ NAV_SUMMARY.maxChartPoints), destination, canAddPlace, canInform, calibration (observation
 *              to learn from, null when not eligible).
 *   detectNavStops(samples, ctx): NavStop[]           — intermediate stops only (lights, queues and arrival excluded)
 *   shouldSummarize(drivenM, arrived): boolean     — arrival, or a manual end after NAV_SUMMARY.minDrivenM
 *
 *   ETA calibration (private, never synced): EtaCalibration is a small map persisted by the app.
 *   etaContextOf(route, at): EtaContext            — time-of-week bucket, road class, distance bucket
 *   etaContextKey(ctx): string
 *   updateEtaCalibration(cal, ctx, expectedS, actualS): EtaCalibration
 *   etaFactor(ctx, cal): number                    — 1 below ETA_CALIBRATION.minSamples, else clamped 0.8–1.3
 *   calibrateEta(expectedS, ctx, cal): number      — expectedS × etaFactor
 */
import { bboxContains, bboxOf, haversineM, polylineChunks, projectNearPolyline, type BBox, type LatLng, type PolylineChunks } from '../geo';
import type { RiskyEvent, RiskyEventKind } from '../driving/types';
import { tripScore } from '../driving/score';
import { timeBucket } from './recommend';
import type { NavRoute } from './route';

export const NAV_SUMMARY = {
  maxChartPoints: 120,
  /** Below this speed the car is stopped or creeping. */
  stopKph: 6,
  /** A dwell shorter than this is never a stop. */
  stopMinS: 90,
  /** Dwells within this distance of the destination are the arrival, not a stop. */
  arrivalRadiusM: 150,
  /** Farther than this from every followed route: off the road (gas station, parking lot). */
  offRouteM: 35,
  /** Within this distance of a signal / stop sign on the route: a light or its queue… */
  controlNearM: 100,
  /** …unless the dwell there lasts longer than this. */
  queueMaxS: 240,
  /** On the route away from controls (curbside errand vs. a jam): needs this long a dwell. */
  onRouteStopMinS: 300,
  /** Moving more than this during the dwell is a creeping queue, not a stop. */
  creepMaxM: 60,
  /** A sample gap longer than this does not count as moving time. */
  maxGapS: 30,
  /** A faster leg between two fixes is a GPS jump, not driving: it adds no distance, speed or moving time. */
  maxJumpKph: 300,
  /** No saved place within this distance of the destination: offer "add place". */
  placeNearM: 250,
  /** Manual end: summary only after driving at least this far. */
  minDrivenM: 100,
  /** Learn from a drive only when it arrived and covered at least this. */
  learnMinM: 1000,
} as const;

export interface NavSample {
  t: number;
  lat: number;
  lng: number;
  /** m/s, null when unknown. */
  speed: number | null;
  limitKph: number | null;
}

export interface NavStop {
  lat: number;
  lng: number;
  startT: number;
  endT: number;
  durationS: number;
}

export interface NavDestination {
  name: string;
  lat: number;
  lng: number;
}

export interface NavSummaryInput {
  startedAt: number;
  endedAt: number;
  samples: NavSample[];
  /** Risky events of the trip; filtered to the navigation window here. */
  events: RiskyEvent[];
  /** Routes followed (first = at start, then reroutes / switches). */
  routes: NavRoute[];
  /** Traffic-aware route duration at start (s). */
  expectedS: number;
  destination: NavDestination;
  /** Saved places (own and crew). */
  places: LatLng[];
  hasCrew: boolean;
  arrived: boolean;
}

export interface NavSummary {
  startedAt: number;
  endedAt: number;
  distanceKm: number;
  /** Wall-clock navigation time (s), stops included. */
  durationS: number;
  /** Time above NAV_SUMMARY.stopKph (s). */
  movingS: number;
  topSpeedKph: number;
  /** Distance / moving time. */
  avgSpeedKph: number;
  expectedS: number;
  /** Driving time without intermediate stops (s). */
  actualS: number;
  /** actualS − expectedS: positive = slower than expected, negative = faster. */
  deltaS: number;
  stops: { count: number; totalS: number; items: NavStop[] };
  events: RiskyEvent[];
  eventCounts: Partial<Record<RiskyEventKind, number>>;
  /** 0–100 for the navigation window. */
  score: number | null;
  /** Speed over time; limitKph is null when no limit was known during the drive. */
  chart: { t: number[]; speedKph: number[]; limitKph: (number | null)[] | null };
  destination: NavDestination;
  arrived: boolean;
  canAddPlace: boolean;
  canInform: boolean;
  /** What the ETA calibration learns from this drive; null when not eligible. */
  calibration: { context: EtaContext; expectedS: number; actualS: number } | null;
}

export function shouldSummarize(drivenM: number, arrived: boolean): boolean {
  return arrived || drivenM > NAV_SUMMARY.minDrivenM;
}

export function navPathLengthM(samples: readonly (LatLng & { t: number })[], maxJumpKph: number = NAV_SUMMARY.maxJumpKph): number {
  let d = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    const m = haversineM(a, b);
    // Two fixes in the same second are judged over one second.
    if ((m / Math.max(1, (b.t - a.t) / 1000)) * 3.6 <= maxJumpKph) d += m;
  }
  return d;
}

interface IndexedLine {
  line: LatLng[];
  cum: number[];
  box: BBox;
  chunks: PolylineChunks | null;
}

function distToIndexedLineM(p: LatLng, idx: IndexedLine): number {
  if (idx.line.length === 1) return haversineM(p, idx.line[0]!);
  if (!idx.chunks || !bboxContains(idx.box, p)) return Infinity;
  const pr = projectNearPolyline(p, idx.line, idx.cum, idx.chunks);
  return pr ? pr.distanceM : Infinity;
}

function speedKphOf(s: NavSample, prev: NavSample | undefined): number {
  if (s.speed !== null) return s.speed * 3.6;
  if (!prev || s.t <= prev.t) return 0;
  // Fixes closer than a second apart are judged over one second (position noise / batching).
  return (haversineM(prev, s) / Math.max(1, (s.t - prev.t) / 1000)) * 3.6;
}

export interface StopContext {
  destination: LatLng;
  routes: readonly NavRoute[];
}

/**
 * Intermediate stops: dwells below `stopKph` for ≥ `stopMinS`, not at the destination, not creeping (queue), and
 * either off every followed route, or on it but too long for a light / queue (`queueMaxS` near a control,
 * `onRouteStopMinS` elsewhere).
 */
export function detectNavStops(samples: readonly NavSample[], ctx: StopContext, cfg = NAV_SUMMARY): NavStop[] {
  const lines: IndexedLine[] = ctx.routes
    .filter((r) => r.geometry.length > 0)
    .map((r) => ({
      line: r.geometry,
      cum: r.cum,
      box: bboxOf(r.geometry, cfg.offRouteM),
      chunks: r.geometry.length >= 2 ? polylineChunks(r.geometry, cfg.offRouteM) : null,
    }));
  const controls: LatLng[] = ctx.routes.flatMap((r) => r.trafficControls ?? []);
  const ctrlLatMargin = (cfg.controlNearM + 5) / 111_195;
  const stops: NavStop[] = [];
  let i = 0;
  while (i < samples.length) {
    if (speedKphOf(samples[i]!, samples[i - 1]) >= cfg.stopKph) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < samples.length && speedKphOf(samples[j + 1]!, samples[j]) < cfg.stopKph) j++;
    const run = samples.slice(i, j + 1);
    const startT = run[0]!.t;
    // The dwell lasts until the next moving sample (or the last one).
    const endT = samples[j + 1]?.t ?? run[run.length - 1]!.t;
    i = j + 1;
    const durationS = (endT - startT) / 1000;
    if (durationS < cfg.stopMinS) continue;
    const c = { lat: run.reduce((a, s) => a + s.lat, 0) / run.length, lng: run.reduce((a, s) => a + s.lng, 0) / run.length };
    if (haversineM(c, ctx.destination) <= cfg.arrivalRadiusM) continue;
    if (run.some((s) => haversineM(s, run[0]!) > cfg.creepMaxM)) continue;
    const offRoute = lines.length === 0 || lines.every((l) => distToIndexedLineM(c, l) > cfg.offRouteM);
    if (!offRoute) {
      const ctrlLngMargin = ctrlLatMargin / Math.max(0.1, Math.cos((c.lat * Math.PI) / 180));
      const nearControl = controls.some(
        (k) =>
          Math.abs(k.lat - c.lat) <= ctrlLatMargin &&
          Math.abs(k.lng - c.lng) <= ctrlLngMargin &&
          haversineM(c, k) <= cfg.controlNearM,
      );
      if (durationS <= (nearControl ? cfg.queueMaxS : cfg.onRouteStopMinS)) continue;
    }
    stops.push({ lat: c.lat, lng: c.lng, startT, endT, durationS });
  }
  return stops;
}

/** Time-binned speed (mean) and limit (last known) series, ≤ maxPoints points. */
export function navSpeedSeries(samples: readonly NavSample[], maxPoints: number = NAV_SUMMARY.maxChartPoints): NavSummary['chart'] {
  if (samples.length === 0) return { t: [], speedKph: [], limitKph: null };
  const t0 = samples[0]!.t;
  const span = Math.max(1, samples[samples.length - 1]!.t - t0);
  const n = Math.min(maxPoints, samples.length);
  const sum = new Array<number>(n).fill(0);
  const cnt = new Array<number>(n).fill(0);
  const ts = new Array<number>(n).fill(0);
  const lim = new Array<number | null>(n).fill(null);
  samples.forEach((s, k) => {
    const b = Math.min(n - 1, Math.floor(((s.t - t0) / span) * n));
    const v = speedKphOf(s, samples[k - 1]);
    if (v > NAV_SUMMARY.maxJumpKph) return;
    sum[b]! += v;
    ts[b]! += s.t;
    cnt[b]!++;
    if (s.limitKph !== null) lim[b] = s.limitKph;
  });
  const t: number[] = [];
  const speedKph: number[] = [];
  const limitKph: (number | null)[] = [];
  for (let b = 0; b < n; b++) {
    if (cnt[b] === 0) continue;
    t.push(Math.round(ts[b]! / cnt[b]!));
    speedKph.push(Math.round((sum[b]! / cnt[b]!) * 10) / 10);
    limitKph.push(lim[b]!);
  }
  return { t, speedKph, limitKph: limitKph.some((l) => l !== null) ? limitKph : null };
}

export function buildNavSummary(input: NavSummaryInput, cfg = NAV_SUMMARY): NavSummary {
  const { samples, startedAt, endedAt, destination } = input;
  const distanceM = navPathLengthM(samples);
  let movingS = 0;
  // Distance of the timed legs only: a gap adds distance but no time, which would inflate the average.
  let movingM = 0;
  let top = 0;
  for (let k = 1; k < samples.length; k++) {
    const v = speedKphOf(samples[k]!, samples[k - 1]);
    if (v > cfg.maxJumpKph) continue;
    top = Math.max(top, v);
    const gap = (samples[k]!.t - samples[k - 1]!.t) / 1000;
    const dt = gap > 0 ? Math.max(1, gap) : 0;
    // The reported speed can look normal while the position teleports: judge the leg by its length too.
    const m = haversineM(samples[k - 1]!, samples[k]!);
    if (v >= cfg.stopKph && dt > 0 && dt <= cfg.maxGapS && (m / dt) * 3.6 <= cfg.maxJumpKph) {
      movingS += dt;
      movingM += m;
    }
  }
  if (samples[0]) top = Math.max(top, speedKphOf(samples[0], undefined));
  const durationS = Math.max(0, (endedAt - startedAt) / 1000);
  const stops = detectNavStops(samples, { destination, routes: input.routes }, cfg);
  const stopS = stops.reduce((a, s) => a + s.durationS, 0);
  const actualS = Math.max(0, durationS - stopS);
  const events = input.events.filter((e) => e.t >= startedAt && e.t <= endedAt);
  const eventCounts: Partial<Record<RiskyEventKind, number>> = {};
  for (const e of events) eventCounts[e.kind] = (eventCounts[e.kind] ?? 0) + 1;
  const first = input.routes[0];
  const eligible = input.arrived && first !== undefined && distanceM >= cfg.learnMinM && input.expectedS > 0;
  return {
    startedAt,
    endedAt,
    distanceKm: Math.round(distanceM / 10) / 100,
    durationS: Math.round(durationS),
    movingS: Math.round(movingS),
    topSpeedKph: Math.round(top),
    avgSpeedKph: movingS > 0 ? Math.round((movingM / movingS) * 3.6) : 0,
    expectedS: Math.round(input.expectedS),
    actualS: Math.round(actualS),
    deltaS: Math.round(actualS - input.expectedS),
    stops: { count: stops.length, totalS: Math.round(stopS), items: stops },
    events,
    eventCounts,
    score: tripScore(events, distanceM, false),
    chart: navSpeedSeries(samples, cfg.maxChartPoints),
    destination,
    arrived: input.arrived,
    canAddPlace: !input.places.some((p) => haversineM(p, destination) <= cfg.placeNearM),
    canInform: input.hasCrew,
    calibration: eligible ? { context: etaContextOf(first, startedAt), expectedS: input.expectedS, actualS } : null,
  };
}

// --- ETA calibration (on-device only) ---------------------------------------------------------------------------------

export const ETA_CALIBRATION = {
  /** EWMA weight of a new drive. */
  alpha: 0.25,
  minSamples: 3,
  minFactor: 0.8,
  maxFactor: 1.3,
  /** A single drive's ratio is clamped to this range first… */
  obsMin: 0.5,
  obsMax: 2,
  /** …and, once the bucket has minSamples, to ± this share of the current ratio (outliers). */
  outlierFrac: 0.4,
  /** Shorter expected drives are too noisy to learn from (s). */
  minExpectedS: 300,
  /** Distance bucket upper bounds (km): short, medium, long beyond. */
  distKm: [5, 25] as readonly number[],
  /** Motorway/trunk share of the route length at or above which the route class is 'fast'. */
  fastShare: 0.5,
} as const;

export interface EtaContext {
  /** `timeBucket` of the departure (weekday/weekend × time of day). */
  timeBucket: number;
  road: 'fast' | 'city';
  dist: 's' | 'm' | 'l';
}

export interface EtaCalEntry {
  ratio: number;
  n: number;
  updatedAt: number;
}

export type EtaCalibration = Record<string, EtaCalEntry>;

export function etaContextOf(route: Pick<NavRoute, 'distanceM' | 'controls'>, at: number, cfg = ETA_CALIBRATION): EtaContext {
  const km = route.distanceM / 1000;
  const fast = route.distanceM > 0 ? (route.controls?.fastRoadM ?? 0) / route.distanceM : 0;
  return {
    timeBucket: timeBucket(at),
    road: fast >= cfg.fastShare ? 'fast' : 'city',
    dist: km < cfg.distKm[0]! ? 's' : km < cfg.distKm[1]! ? 'm' : 'l',
  };
}

export function etaContextKey(ctx: EtaContext): string {
  return `${ctx.timeBucket}|${ctx.road}|${ctx.dist}`;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function updateEtaCalibration(cal: EtaCalibration, ctx: EtaContext, expectedS: number, actualS: number, now = Date.now(), cfg = ETA_CALIBRATION): EtaCalibration {
  if (!(expectedS >= cfg.minExpectedS) || !(actualS > 0)) return cal;
  const key = etaContextKey(ctx);
  const cur = cal[key];
  let x = clamp(actualS / expectedS, cfg.obsMin, cfg.obsMax);
  if (!cur) return { ...cal, [key]: { ratio: x, n: 1, updatedAt: now } };
  if (cur.n >= cfg.minSamples) x = clamp(x, cur.ratio * (1 - cfg.outlierFrac), cur.ratio * (1 + cfg.outlierFrac));
  // Plain mean until minSamples, then exponentially weighted.
  const a = cur.n < cfg.minSamples ? 1 / (cur.n + 1) : cfg.alpha;
  return { ...cal, [key]: { ratio: cur.ratio + a * (x - cur.ratio), n: cur.n + 1, updatedAt: now } };
}

export function etaFactor(ctx: EtaContext, cal: EtaCalibration, cfg = ETA_CALIBRATION): number {
  const e = cal[etaContextKey(ctx)];
  if (!e || e.n < cfg.minSamples || !Number.isFinite(e.ratio)) return 1;
  return clamp(e.ratio, cfg.minFactor, cfg.maxFactor);
}

export function calibrateEta(expectedS: number, ctx: EtaContext, cal: EtaCalibration): number {
  return expectedS * etaFactor(ctx, cal);
}

/** Validates a persisted calibration (drops malformed entries). */
export function parseEtaCalibration(v: unknown): EtaCalibration {
  const out: EtaCalibration = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
    const o = e as Partial<EtaCalEntry> | null;
    if (o && typeof o.ratio === 'number' && Number.isFinite(o.ratio) && typeof o.n === 'number' && o.n >= 0 && typeof o.updatedAt === 'number') out[k] = { ratio: o.ratio, n: o.n, updatedAt: o.updatedAt };
  }
  return out;
}
