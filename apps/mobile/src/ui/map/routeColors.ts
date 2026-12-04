import type { Congestion, NavRoute } from '@crewmap/shared/navigation';

/**
 * Route preview colours (pure, no map imports so Vitest covers it). Each candidate keeps one colour for the whole
 * preview (map line + card chip), by its position in the candidate list; the selected one is drawn on top, wider,
 * with traffic colours on its moderate / heavy / severe stretches. No candidate hue is a traffic hue (green, amber,
 * red), so a coloured alternative never reads as congestion.
 */
export const ROUTE_COLORS = ['#5B6CFF', '#0EA5E9', '#A855F7', '#EC4899', '#8B5E3C'] as const;

export const CONGESTION_COLOR: Record<Congestion, string | null> = {
  unknown: null,
  low: null,
  moderate: '#FFB224',
  heavy: '#E5484D',
  severe: '#8E1B1E',
};

export function routeColor(index: number): string {
  const n = ROUTE_COLORS.length;
  return ROUTE_COLORS[((Math.trunc(Number.isFinite(index) ? index : 0) % n) + n) % n]!;
}

/** Colour of a route among the preview candidates (by id); the first colour when it is not a candidate. */
export function colorOfRoute(routeId: string, candidates: readonly { route: { id: string } }[] | null): string {
  const i = candidates?.findIndex((c) => c.route.id === routeId) ?? -1;
  return routeColor(Math.max(0, i));
}

/**
 * Cumulative length of the route as Mapbox measures `line-progress` (Web Mercator plane, not metres), normalised
 * to 0..1. Gradient stops and the trim fraction use this so they land exactly where the map draws them, even on
 * long north-south routes where metres and Mercator length diverge.
 */
export function progressCum(geometry: NavRoute['geometry']): number[] {
  const out = new Array<number>(geometry.length);
  let acc = 0;
  let prev: [number, number] | null = null;
  for (let i = 0; i < geometry.length; i++) {
    const p = geometry[i]!;
    const lat = (Math.max(-85, Math.min(85, p.lat)) * Math.PI) / 180;
    const xy: [number, number] = [(p.lng * Math.PI) / 180, Math.log(Math.tan(Math.PI / 4 + lat / 2))];
    if (prev) acc += Math.hypot(xy[0] - prev[0], xy[1] - prev[1]);
    out[i] = acc;
    prev = xy;
  }
  return acc > 0 ? out.map((v) => v / acc) : out.map(() => 0);
}

/** The whole route as one LineString, built once per route (the trim is a style prop, not a geometry cut). */
export function routeLine(route: Pick<NavRoute, 'geometry'>): GeoJSON.Feature<GeoJSON.LineString> | null {
  if (route.geometry.length < 2) return null;
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.geometry.map((p) => [p.lng, p.lat]) } };
}

/**
 * A one-colour `line-gradient`. Mapbox only takes a line-progress expression there: a bare colour fails with
 * "color ramp must be an expression", and a `step` needs at least one stop.
 */
export function solidGradient(color: string): unknown[] {
  return ['interpolate', ['linear'], ['line-progress'], 0, color, 1, color];
}

/**
 * `line-gradient` for the selected route: `base` where traffic is free / unknown, congestion colours elsewhere,
 * as hard `step` stops at each colour run's start (by `line-progress`, see progressCum).
 */
export function routeGradient(
  route: Pick<NavRoute, 'geometry' | 'congestion'>,
  base: string = ROUTE_COLORS[0],
  prog: readonly number[] = progressCum(route.geometry),
): unknown[] {
  const colorAt = (i: number) => (i < route.congestion.length ? CONGESTION_COLOR[route.congestion[i]!] : null) ?? base;
  const segs = route.geometry.length - 1;
  if (segs < 1) return solidGradient(base);
  const expr: unknown[] = ['step', ['line-progress'], colorAt(0)];
  let cur = colorAt(0);
  let last = 0;
  for (let i = 1; i < segs; i++) {
    const c = colorAt(i);
    const at = prog[i] ?? 0;
    if (c === cur) continue;
    // Stops must strictly ascend; a zero-length run is invisible anyway, so its colour just replaces the previous.
    if (at > last) expr.push(at, c);
    else if (expr.length > 3) expr[expr.length - 1] = c;
    else expr[2] = c;
    cur = c;
    last = Math.max(last, at);
  }
  return expr.length > 3 ? expr : solidGradient(expr[2] as string);
}

/**
 * `line-progress` fraction already driven, from the distance along the route (`fromM`, metres, from `cum`).
 * Located by distance, not by nearest vertex, so loops and self-crossing routes trim correctly.
 */
export function trimFraction(cum: readonly number[] | undefined, prog: readonly number[], fromM: number): number {
  if (!cum || cum.length !== prog.length || cum.length < 2 || !(fromM > 0)) return 0;
  if (fromM >= cum[cum.length - 1]!) return 1;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! <= fromM) lo = mid;
    else hi = mid;
  }
  const len = cum[lo + 1]! - cum[lo]!;
  const t = len > 0 ? (fromM - cum[lo]!) / len : 0;
  return Math.min(1, Math.max(0, prog[lo]! + (prog[lo + 1]! - prog[lo]!) * t));
}

/** Unselected candidates, each with its own colour (drawn under the selected route; tapping one selects it). */
export function alternativeFeatures(
  candidates: readonly { route: Pick<NavRoute, 'id' | 'geometry'> }[],
  selectedId: string,
): { type: 'FeatureCollection'; features: GeoJSON.Feature<GeoJSON.LineString, { id: string; color: string }>[] } {
  return {
    type: 'FeatureCollection',
    features: candidates.flatMap((c, i) =>
      c.route.id === selectedId || c.route.geometry.length < 2
        ? []
        : [{ type: 'Feature' as const, properties: { id: c.route.id, color: routeColor(i) }, geometry: { type: 'LineString' as const, coordinates: c.route.geometry.map((p) => [p.lng, p.lat]) } }],
    ),
  };
}
