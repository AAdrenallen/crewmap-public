/** Weather along a route (D95): sample points, Open-Meteo request + parse, ETA hour matching, worst condition ahead. Pure. */
import type { LatLng } from '../geo';
import { pointAlong } from '../geo';

export const ROUTE_WEATHER = {
  /** Distance between sample points. */
  spacingM: 30_000,
  maxPoints: 10,
  /** Refresh at most this often while navigating. */
  refreshMs: 30 * 60_000,
  /** Voice line for a condition at least this severe, once per kind. */
  severeAt: 5,
  /** Ignore conditions closer than this behind/at the driver when picking "ahead". */
  aheadMinM: 500,
} as const;

export type WxKind = 'clear' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'heavyRain' | 'snow' | 'heavySnow' | 'freezing' | 'storm';

export const WX_SEVERITY: Record<WxKind, number> = { clear: 0, cloudy: 0, fog: 1, drizzle: 1, rain: 2, heavyRain: 3, snow: 4, heavySnow: 5, freezing: 6, storm: 6 };

/** WMO weather code (Open-Meteo `weather_code`) to a kind. */
export function wxKind(code: number): WxKind {
  if (code >= 95) return 'storm';
  if (code === 56 || code === 57 || code === 66 || code === 67) return 'freezing';
  if (code === 75 || code === 77 || code === 86) return 'heavySnow';
  if ((code >= 71 && code <= 74) || code === 85) return 'snow';
  if (code === 65 || code === 82 || code === 81) return 'heavyRain';
  if ((code >= 61 && code <= 64) || code === 80) return 'rain';
  if (code >= 51 && code <= 55) return 'drizzle';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 2 && code <= 3) return 'cloudy';
  return 'clear';
}

export interface RouteLike {
  geometry: LatLng[];
  cum: number[];
  distanceM: number;
  durationS: number;
}

export interface WxPoint {
  alongM: number;
  lat: number;
  lng: number;
  /** Expected arrival (ms epoch). */
  etaMs: number;
}

/** Points every `spacingM` from the driver's position to the end (always includes the start and the destination), at most `maxPoints`. */
export function sampleRoute(route: RouteLike, fromAlongM: number, nowMs: number, cfg: { spacingM: number; maxPoints: number } = ROUTE_WEATHER): WxPoint[] {
  const total = route.distanceM;
  const from = Math.min(Math.max(0, fromAlongM), total);
  const left = total - from;
  const marks = [from];
  if (left > 1000) {
    const n = Math.max(1, Math.min(cfg.maxPoints - 1, Math.round(left / cfg.spacingM)));
    for (let i = 1; i <= n; i++) marks.push(from + (left * i) / n);
  }
  return marks.map((alongM) => {
    const p = pointAlong(route.geometry, route.cum, alongM);
    const etaMs = nowMs + (total > 0 ? ((alongM - from) / total) * route.durationS * 1000 : 0);
    return { alongM, lat: p.lat, lng: p.lng, etaMs };
  });
}

export function openMeteoUrl(points: WxPoint[]): string {
  const q = new URLSearchParams({
    latitude: points.map((p) => p.lat.toFixed(3)).join(','),
    longitude: points.map((p) => p.lng.toFixed(3)).join(','),
    hourly: 'weather_code,temperature_2m',
    forecast_days: '3',
    timezone: 'GMT',
    timeformat: 'unixtime',
  });
  return `https://api.open-meteo.com/v1/forecast?${q.toString()}`;
}

/** Index of the forecast hour nearest the ETA (hourly times in unix seconds); -1 when there are none. */
export function hourIndexFor(times: number[], etaMs: number): number {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < times.length; i++) {
    const d = Math.abs(times[i]! * 1000 - etaMs);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export interface WxSample {
  alongM: number;
  etaMs: number;
  kind: WxKind;
  severity: number;
  tempC: number | null;
}

/** Open-Meteo answer (an array for several locations, an object for one) matched to the points; points without data are dropped. */
export function parseOpenMeteo(json: unknown, points: WxPoint[]): WxSample[] {
  const list = Array.isArray(json) ? json : [json];
  const out: WxSample[] = [];
  points.forEach((pt, i) => {
    const h = (list[i] as { hourly?: { time?: number[]; weather_code?: (number | null)[]; temperature_2m?: (number | null)[] } } | undefined)?.hourly;
    if (!h || !Array.isArray(h.time) || !Array.isArray(h.weather_code)) return;
    const k = hourIndexFor(h.time, pt.etaMs);
    const code = k >= 0 ? h.weather_code[k] : null;
    if (typeof code !== 'number') return;
    const kind = wxKind(code);
    const temp = h.temperature_2m?.[k];
    out.push({ alongM: pt.alongM, etaMs: pt.etaMs, kind, severity: WX_SEVERITY[kind], tempC: typeof temp === 'number' ? Math.round(temp) : null });
  });
  return out;
}

/** Most severe sample ahead of the driver (ties: the nearest); null when nothing worse than clear/cloudy is coming. */
export function worstAhead(samples: WxSample[], alongM: number, minM: number = ROUTE_WEATHER.aheadMinM): { sample: WxSample; distanceM: number } | null {
  let best: WxSample | null = null;
  for (const s of samples) {
    if (s.alongM < alongM + minM || s.severity <= 0) continue;
    if (!best || s.severity > best.severity) best = s;
  }
  return best ? { sample: best, distanceM: best.alongM - alongM } : null;
}

/** The sample the driver is currently in (the last one at or behind, else the first). */
export function hereSample(samples: WxSample[], alongM: number): WxSample | null {
  let cur: WxSample | null = null;
  for (const s of samples) if (s.alongM <= alongM + 1) cur = s;
  return cur ?? samples[0] ?? null;
}
