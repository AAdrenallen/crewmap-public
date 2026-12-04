import { describe, expect, it } from 'vitest';
import { CONGESTION_COLOR, ROUTE_COLORS, alternativeFeatures, colorOfRoute, progressCum, routeColor, routeGradient, routeLine, solidGradient, trimFraction } from './routeColors';

const g = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: 45.5 + i * 0.001, lng: -73.6 }));
const TRAFFIC = ['#22A06B', '#F5A524', '#E5484D', '#9B1C31', ...Object.values(CONGESTION_COLOR).filter((c): c is string => c !== null)];

describe('route preview colours', () => {
  it('gives each candidate its own colour, none of them a traffic colour', () => {
    expect(new Set(ROUTE_COLORS).size).toBe(ROUTE_COLORS.length);
    for (const c of ROUTE_COLORS) expect(TRAFFIC.map((t) => t.toLowerCase())).not.toContain(c.toLowerCase());
    expect(routeColor(0)).toBe(ROUTE_COLORS[0]);
    expect(routeColor(ROUTE_COLORS.length)).toBe(ROUTE_COLORS[0]);
    expect(routeColor(-1)).toBe(ROUTE_COLORS[ROUTE_COLORS.length - 1]);
    expect(routeColor(Number.NaN)).toBe(ROUTE_COLORS[0]);
  });

  it('colours every unselected alternative (never an undefined colour) and leaves out the selected one', () => {
    const cands = ['a', 'b', 'c'].map((id) => ({ route: { id, geometry: g(3) } }));
    const fc = alternativeFeatures(cands, 'b');
    expect(fc.features.map((f) => f.properties.id)).toEqual(['a', 'c']);
    expect(fc.features.map((f) => f.properties.color)).toEqual([ROUTE_COLORS[0], ROUTE_COLORS[2]]);
    expect(colorOfRoute('c', cands)).toBe(ROUTE_COLORS[2]);
    expect(colorOfRoute('zzz', cands)).toBe(ROUTE_COLORS[0]);
    expect(colorOfRoute('a', null)).toBe(ROUTE_COLORS[0]);
  });

  it('colours the selected route by line-progress steps, traffic colours only where traffic is slow', () => {
    const geometry = g(5);
    const prog = progressCum(geometry);
    expect(prog[0]).toBe(0);
    expect(prog.at(-1)).toBeCloseTo(1, 12);
    expect(prog[2]).toBeCloseTo(0.5, 3);
    const grad = routeGradient({ geometry, congestion: ['low', 'low', 'heavy', 'unknown'] }, ROUTE_COLORS[3], prog);
    expect(grad).toEqual(['step', ['line-progress'], ROUTE_COLORS[3], prog[2], CONGESTION_COLOR.heavy, prog[3], ROUTE_COLORS[3]]);
    expect(routeGradient({ geometry: g(4), congestion: [] }, ROUTE_COLORS[1])).toEqual(solidGradient(ROUTE_COLORS[1]));
    expect(routeGradient({ geometry, congestion: ['heavy'] }, ROUTE_COLORS[0])).toEqual(['step', ['line-progress'], CONGESTION_COLOR.heavy, prog[1], ROUTE_COLORS[0]]);
  });

  it('always gives a line-progress expression with stops, never a bare colour (Mapbox rejects one as line-gradient)', () => {
    expect(solidGradient('#5B6CFF')).toEqual(['interpolate', ['linear'], ['line-progress'], 0, '#5B6CFF', 1, '#5B6CFF']);
    expect(routeGradient({ geometry: g(1), congestion: [] }, ROUTE_COLORS[2])).toEqual(solidGradient(ROUTE_COLORS[2]));
    expect(routeGradient({ geometry: g(4), congestion: ['heavy', 'heavy', 'heavy'] })).toEqual(solidGradient(CONGESTION_COLOR.heavy!));
    for (const congestion of [[], ['low', 'heavy'], ['severe']] as const) {
      const grad = routeGradient({ geometry: g(4), congestion: [...congestion] });
      expect(grad).toContainEqual(['line-progress']);
      expect(grad.length).toBeGreaterThanOrEqual(5);
    }
  });

  it('keeps gradient stops strictly ascending across zero-length segments', () => {
    const p = g(3);
    const geometry = [p[0]!, p[1]!, p[1]!, p[2]!];
    const grad = routeGradient({ geometry, congestion: ['low', 'heavy', 'severe'] }) as unknown[];
    const stops = grad.slice(3).filter((_, i) => i % 2 === 0) as number[];
    for (let i = 1; i < stops.length; i++) expect(stops[i]!).toBeGreaterThan(stops[i - 1]!);
    expect(grad.at(-1)).toBe(CONGESTION_COLOR.severe);
  });

  it('builds one LineString per route, none for a degenerate one', () => {
    expect(routeLine({ geometry: g(4) })!.geometry.coordinates).toHaveLength(4);
    expect(routeLine({ geometry: g(1) })).toBeNull();
  });
});

describe('travelled part of the route (trim fraction)', () => {
  const geometry = g(5);
  const cum = [0, 100, 200, 300, 400];
  const prog = progressCum(geometry);

  it('maps the snapped distance to line-progress, mid-segment', () => {
    expect(trimFraction(cum, prog, 150)).toBeCloseTo((prog[1]! + prog[2]!) / 2, 12);
    expect(trimFraction(cum, prog, 0)).toBe(0);
    expect(trimFraction(undefined, prog, 150)).toBe(0);
    expect(trimFraction(cum, prog, 400)).toBe(1);
    expect(trimFraction(cum, prog, 9999)).toBe(1);
  });

  it('follows Mercator length, not metres, so trim matches the drawn line far from the equator', () => {
    const tall = [{ lat: 0, lng: 0 }, { lat: 60, lng: 0 }, { lat: 70, lng: 0 }];
    const p = progressCum(tall);
    expect(p[1]!).toBeLessThan(60 / 70);
    expect(trimFraction([0, 600, 700], p, 600)).toBeCloseTo(p[1]!, 12);
  });

  it('trims by distance on a loop, keeping the second pass over the same place', () => {
    const loop = [geometry[0]!, geometry[2]!, geometry[0]!, geometry[2]!];
    const lp = progressCum(loop);
    expect(trimFraction([0, 200, 400, 600], lp, 300)).toBeCloseTo(0.5, 9);
    expect(trimFraction([0, 200, 400, 600], lp, 500)).toBeCloseTo(5 / 6, 9);
  });
});
