import { haversineM, type LatLng } from '@crewmap/shared/geo';
import { FUEL_GRADES, type FuelGrade, type Poi } from './types';

/**
 * Fill up now or later (D117): a local, per-area daily price history built from the Régie prices the phone already
 * downloads (no extra request). One median per grade per day per area cell; advice only after enough days, and only
 * claims the data supports (a typical weekday dip, a price low or high for the area). Never leaves the phone.
 */
export const PRICE_HISTORY = {
  /** Stations within this distance of me make the area median. */
  radiusM: 15_000,
  /** At least this many stations with a price for a median. */
  minStations: 4,
  /** Area cell (degrees): one history per ~20 km square. */
  cellDeg: 0.2,
  maxCells: 4,
  maxDays: 120,
  /** No advice before this many days of data in the window. */
  minDays: 21,
  windowDays: 56,
  /** A weekday pattern needs this many samples per weekday. */
  minPerWeekday: 3,
  /** A dip must be at least this many tenths of a cent (1.5 ¢/L) to be worth waiting for. */
  minDipC10: 15,
  /** Look this many days ahead for a dip. */
  aheadDays: 3,
} as const;

export interface DayPrices {
  /** Local day, YYYY-MM-DD. */
  d: string;
  /** Weekday 0–6 (Sunday 0), local. */
  w: number;
  /** Median price per grade, tenths of a cent. */
  g: Partial<Record<FuelGrade, number>>;
}

export type PriceHistory = Record<string, DayPrices[]>;

export const cellKey = (p: LatLng, deg: number = PRICE_HISTORY.cellDeg) => `${Math.floor(p.lat / deg)}:${Math.floor(p.lng / deg)}`;

const localDay = (t: number) => {
  const d = new Date(t);
  return { d: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, w: d.getDay() };
};

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/** Median current price per grade around `at` (null when too few stations). */
export function areaMedians(stations: readonly Poi[], at: LatLng): Partial<Record<FuelGrade, number>> | null {
  const by: Record<FuelGrade, number[]> = { regular: [], premium: [], diesel: [] };
  for (const s of stations) {
    if (s.kind !== 'fuel' || !s.prices || haversineM(s, at) > PRICE_HISTORY.radiusM) continue;
    for (const g of FUEL_GRADES) {
      const p = s.prices[g];
      if (p && p.c10 > 0) by[g].push(p.c10);
    }
  }
  const out: Partial<Record<FuelGrade, number>> = {};
  for (const g of FUEL_GRADES) if (by[g].length >= PRICE_HISTORY.minStations) out[g] = median(by[g]);
  return Object.keys(out).length ? out : null;
}

/** Record today's medians for my area (replaces today's entry: the latest prices of the day win). */
export function recordDay(h: PriceHistory, at: LatLng, medians: Partial<Record<FuelGrade, number>>, now: number): PriceHistory {
  const key = cellKey(at);
  const day = localDay(now);
  const list = (h[key] ?? []).filter((e) => e.d !== day.d);
  list.push({ d: day.d, w: day.w, g: medians });
  list.sort((a, b) => (a.d < b.d ? -1 : 1));
  const next: PriceHistory = { ...h, [key]: list.slice(-PRICE_HISTORY.maxDays) };
  // Keep the most recently used cells.
  const keys = Object.keys(next).sort((a, b) => (next[b]!.at(-1)!.d > next[a]!.at(-1)!.d ? 1 : -1));
  for (const k of keys.slice(PRICE_HISTORY.maxCells)) delete next[k];
  return next;
}

export type FuelAdvice = { kind: 'good' } | { kind: 'high' } | { kind: 'wait'; weekday: number; dipC10: number };

/**
 * Advice for `grade` at today's area median `todayC10`. Null without enough history or nothing to say.
 * - wait: one of the next 3 weekdays is typically ≥ 1.5 ¢/L below today's weekday (deviation from each day's own
 *   ±3-day average, so a trend does not fake a pattern).
 * - good: today is in the lowest quarter of the last 8 weeks.
 * - high: today is in the highest quarter.
 */
export function fuelAdvice(days: readonly DayPrices[], grade: FuelGrade, todayC10: number, now: number): FuelAdvice | null {
  const cutoff = localDay(now - PRICE_HISTORY.windowDays * 86_400_000).d;
  const today = localDay(now);
  const pts = days.filter((e) => e.d >= cutoff && e.d < today.d && e.g[grade] !== undefined).map((e) => ({ ...e, v: e.g[grade]! }));
  if (pts.length < PRICE_HISTORY.minDays) return null;
  // Weekday pattern: each day's deviation from its neighbours' mean (±3 days, by calendar date).
  const t = (d: string) => Date.parse(`${d}T12:00:00Z`);
  const dev: number[][] = [[], [], [], [], [], [], []];
  for (const p of pts) {
    const near = pts.filter((q) => Math.abs(t(q.d) - t(p.d)) <= 3 * 86_400_000);
    if (near.length < 5) continue;
    dev[p.w]!.push(p.v - near.reduce((a, q) => a + q.v, 0) / near.length);
  }
  const avg = dev.map((xs) => (xs.length >= PRICE_HISTORY.minPerWeekday ? xs.reduce((a, b) => a + b, 0) / xs.length : null));
  const mineDev = avg[today.w];
  if (mineDev !== null && mineDev !== undefined) {
    let best: { weekday: number; dip: number } | null = null;
    for (let k = 1; k <= PRICE_HISTORY.aheadDays; k++) {
      const w = (today.w + k) % 7;
      const a = avg[w];
      if (a === null || a === undefined) continue;
      const dip = mineDev - a;
      if (dip >= PRICE_HISTORY.minDipC10 && (!best || dip > best.dip)) best = { weekday: w, dip };
    }
    if (best) return { kind: 'wait', weekday: best.weekday, dipC10: Math.round(best.dip) };
  }
  const sorted = pts.map((p) => p.v).sort((a, b) => a - b);
  const q = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))]!;
  if (todayC10 <= q(0.25)) return { kind: 'good' };
  if (todayC10 >= q(0.75)) return { kind: 'high' };
  return null;
}
