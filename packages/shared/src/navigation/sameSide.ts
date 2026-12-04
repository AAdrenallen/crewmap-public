import { projectOnPolyline, toLocalXY, type LatLng } from '../geo';

/** The slice of a map POI (D64 fuel / EV) the picker needs; structural so shared stays free of the hazards package. */
export interface StopPoiLike extends LatLng {
  id: string;
  kind: string;
  name: string | null;
  brand?: string;
  prices?: Partial<Record<string, { c10: number }>>;
  maxKw?: number;
}

export interface BestStopOpts {
  /** Largest sideways distance from the route (m). */
  maxDetourM: number;
  /** Look this far ahead of the car along the route (m). */
  maxAheadM: number;
}

export const BEST_STOP_DEFAULTS: BestStopOpts = { maxDetourM: 300, maxAheadM: 15_000 };

/** Tunables (price units are the Régie's tenths of a cent per litre). */
export const BEST_STOP_TUNING = {
  /** Right-hand band starts here: closer than this to the centreline counts as same side (lane-width slop). */
  rightSlackM: 15,
  /** A left-hand stop means crossing oncoming traffic. */
  leftPenalty: 1000,
  /** Fuel with no known price ranks after any priced station. */
  noPrice: 5000,
  /** Detour cost per metre sideways. */
  perDetourM: 0.05,
  /** EV: kW is capped here and each kW is worth this many units. */
  evKwCap: 350,
  evPerKw: 2,
  /** EV: cost per km ahead (nearest first among equals). */
  evPerKmAhead: 5,
} as const;

export interface BestStop<P extends StopPoiLike = StopPoiLike> {
  poi: P;
  /** Along-route position of the stop (m) and distance still to drive to it. */
  alongM: number;
  aheadM: number;
  /** Signed sideways offset (m): positive = right of travel, negative = left. */
  offsetM: number;
  side: 'right' | 'left';
  /** Price in c10 for the asked grade, null for chargers or unknown. */
  c10: number | null;
  score: number;
}

/** Signed right-hand offset of `p` from segment a→b (m): positive right, negative left. */
function rightOffsetM(a: LatLng, b: LatLng, p: LatLng): number {
  const d = toLocalXY(a, b);
  const q = toLocalXY(a, p);
  const len = Math.hypot(d.x, d.y);
  if (len === 0) return 0;
  return -(d.x * q.y - d.y * q.x) / len;
}

/**
 * Best fuel or EV stop in the next `maxAheadM` of the route, on the driver's side of the road. Fuel is ranked by the
 * price of `grade`, chargers by power then nearness; a stop on the left (cross-traffic) carries a heavy penalty.
 * Pure and offline: the POIs come from the cached D64 sources. `null` when nothing qualifies.
 */
export function pickBestRouteStop<P extends StopPoiLike>(
  route: { geometry: LatLng[]; cum: number[] },
  alongM: number,
  pois: readonly P[],
  grade: string,
  opts: Partial<BestStopOpts> & { kind?: 'fuel' | 'charging' } = {},
): BestStop<P> | null {
  const { geometry: line, cum } = route;
  if (line.length < 2) return null;
  const maxDetourM = opts.maxDetourM ?? BEST_STOP_DEFAULTS.maxDetourM;
  const maxAheadM = opts.maxAheadM ?? BEST_STOP_DEFAULTS.maxAheadM;
  const kind = opts.kind ?? 'fuel';
  const endM = alongM + maxAheadM;
  let from = 0;
  while (from < line.length - 2 && cum[from + 1]! <= alongM) from++;
  let to = from + 1;
  while (to < line.length - 1 && cum[to]! < endM) to++;
  const T = BEST_STOP_TUNING;
  let best: BestStop<P> | null = null;
  for (const poi of pois) {
    if (poi.kind !== kind) continue;
    const pr = projectOnPolyline(poi, line, cum, from, to);
    if (pr.alongM < alongM || pr.alongM > endM) continue;
    const offsetM = rightOffsetM(line[pr.segmentIndex]!, line[pr.segmentIndex + 1]!, poi);
    if (offsetM > maxDetourM || offsetM < -maxDetourM) continue;
    const left = offsetM < -T.rightSlackM;
    const aheadM = pr.alongM - alongM;
    const c10 = kind === 'fuel' ? poi.prices?.[grade]?.c10 ?? null : null;
    let score =
      kind === 'fuel'
        ? (c10 ?? T.noPrice) + Math.abs(offsetM) * T.perDetourM
        : -Math.min(poi.maxKw ?? 0, T.evKwCap) * T.evPerKw + (aheadM / 1000) * T.evPerKmAhead + Math.abs(offsetM) * T.perDetourM;
    if (left) score += T.leftPenalty;
    if (!best || score < best.score) best = { poi, alongM: pr.alongM, aheadM, offsetM, side: left ? 'left' : 'right', c10, score };
  }
  return best;
}
