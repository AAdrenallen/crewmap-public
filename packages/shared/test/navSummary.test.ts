import { describe, expect, it } from 'vitest';
import { cumulativeDistances, destination, type LatLng } from '../src/geo';
import type { RiskyEvent } from '../src/driving/types';
import type { NavRoute } from '../src/navigation/route';
import {
  ETA_CALIBRATION,
  NAV_SUMMARY,
  buildNavSummary,
  calibrateEta,
  detectNavStops,
  etaContextKey,
  etaContextOf,
  etaFactor,
  navSpeedSeries,
  parseEtaCalibration,
  shouldSummarize,
  updateEtaCalibration,
  type EtaCalibration,
  type EtaContext,
  type NavSample,
} from '../src/navigation/summary';

// Invented straight east-west road.
const A: LatLng = { lat: 45.0, lng: -73.6 };
const B: LatLng = { lat: 45.0, lng: -73.5 };
const T0 = new Date(2026, 5, 3, 11, 0, 0).getTime(); // a Wednesday, midday

function route(extra: Partial<NavRoute> = {}): NavRoute {
  const geometry = [A, B];
  const cum = cumulativeDistances(geometry);
  return {
    id: 'r1', geometry, cum, distanceM: cum[1]!, durationS: 600, steps: [], maxspeedKph: [50], congestion: ['low'],
    incidents: [], summary: 'Test road', controls: { signals: 1, stops: 0, yields: 0, turns: 0, fastRoadM: 0 },
    trafficControls: [], ...extra,
  };
}

/** Drives A→B at `mps`, sampling every `dt` s; `dwells` pause at a given along-distance (m) for N s, optionally offset north. */
function drive(mps: number, dwells: { atM: number; s: number; offsetM?: number }[] = [], dt = 5, limit: number | null = 50): NavSample[] {
  const total = route().distanceM;
  const out: NavSample[] = [];
  let t = T0;
  let along = 0;
  const todo = [...dwells].sort((a, b) => a.atM - b.atM);
  while (along <= total) {
    const p = destination(A, 90, along);
    out.push({ t, lat: p.lat, lng: p.lng, speed: mps, limitKph: limit });
    const d = todo[0];
    if (d && along + mps * dt > d.atM) {
      todo.shift();
      const here = destination(A, 90, d.atM);
      const at = d.offsetM ? destination(here, 0, d.offsetM) : here;
      for (let k = 0; k <= d.s; k += dt) {
        t += dt * 1000;
        out.push({ t, lat: at.lat, lng: at.lng, speed: 0, limitKph: limit });
      }
      along = d.atM;
    }
    t += dt * 1000;
    along += mps * dt;
  }
  return out;
}

function input(samples: NavSample[], extra: Partial<Parameters<typeof buildNavSummary>[0]> = {}) {
  return {
    startedAt: samples[0]!.t,
    endedAt: samples[samples.length - 1]!.t,
    samples,
    events: [] as RiskyEvent[],
    routes: [route()],
    expectedS: 600,
    destination: { name: 'Test destination', ...B },
    places: [] as LatLng[],
    hasCrew: true,
    arrived: true,
    ...extra,
  };
}

describe('detectNavStops', () => {
  it('counts a gas-station-like dwell off the route', () => {
    const s = drive(15, [{ atM: 3000, s: 300, offsetM: 60 }]);
    const stops = detectNavStops(s, { destination: B, routes: [route()] });
    expect(stops).toHaveLength(1);
    expect(stops[0]!.durationS).toBeGreaterThanOrEqual(300);
  });

  it('ignores a traffic-light stop on the route near a signal', () => {
    const light = destination(A, 90, 3000);
    const r = route({ trafficControls: [{ lat: light.lat, lng: light.lng, kind: 'signal' }] });
    const s = drive(15, [{ atM: 3000, s: 120 }]);
    expect(detectNavStops(s, { destination: B, routes: [r] })).toHaveLength(0);
  });

  it('counts a very long dwell even at a signal', () => {
    const light = destination(A, 90, 3000);
    const r = route({ trafficControls: [{ lat: light.lat, lng: light.lng, kind: 'signal' }] });
    const s = drive(15, [{ atM: 3000, s: NAV_SUMMARY.queueMaxS + 120 }]);
    expect(detectNavStops(s, { destination: B, routes: [r] })).toHaveLength(1);
  });

  it('ignores short dwells and the arrival', () => {
    const total = route().distanceM;
    const s = drive(15, [{ atM: 2000, s: 60, offsetM: 60 }, { atM: total - 40, s: 400 }]);
    expect(detectNavStops(s, { destination: B, routes: [route()] })).toHaveLength(0);
  });

  it('ignores a creeping queue', () => {
    const base = drive(15);
    const t = base[base.length - 1]!.t;
    const creep: NavSample[] = Array.from({ length: 40 }, (_, k) => {
      const p = destination(A, 90, 2000 + k * 4);
      return { t: t + (k + 1) * 5000, lat: p.lat, lng: p.lng, speed: 0.8, limitKph: 50 };
    });
    expect(detectNavStops([...creep], { destination: B, routes: [route()] })).toHaveLength(0);
  });
});

describe('buildNavSummary', () => {
  it('excludes the gas-station stop from actual time; delta sign', () => {
    const s = drive(15, [{ atM: 3000, s: 300, offsetM: 60 }]);
    const sum = buildNavSummary(input(s, { expectedS: 700 }));
    expect(sum.stops.count).toBe(1);
    expect(sum.actualS).toBeLessThan(sum.durationS - 290);
    expect(sum.deltaS).toBeLessThan(0); // ~525 s driving vs 700 expected: faster
    const slow = buildNavSummary(input(s, { expectedS: 300 }));
    expect(slow.deltaS).toBeGreaterThan(0);
    expect(sum.distanceKm).toBeGreaterThan(7.8);
    expect(sum.topSpeedKph).toBe(54);
    expect(sum.avgSpeedKph).toBeGreaterThan(50);
    expect(sum.movingS).toBeLessThan(sum.durationS);
  });

  it('keeps traffic-light time in actual time', () => {
    const light = destination(A, 90, 3000);
    const r = route({ trafficControls: [{ lat: light.lat, lng: light.lng, kind: 'signal' }] });
    const s = drive(15, [{ atM: 3000, s: 120 }]);
    const sum = buildNavSummary(input(s, { routes: [r] }));
    expect(sum.stops.count).toBe(0);
    expect(sum.actualS).toBe(sum.durationS);
  });

  it('canAddPlace by the 250 m rule; canInform from crew', () => {
    const s = drive(15);
    const near = destination(B, 0, NAV_SUMMARY.placeNearM - 20);
    const far = destination(B, 0, NAV_SUMMARY.placeNearM + 20);
    expect(buildNavSummary(input(s, { places: [near] })).canAddPlace).toBe(false);
    expect(buildNavSummary(input(s, { places: [far] })).canAddPlace).toBe(true);
    expect(buildNavSummary(input(s, { hasCrew: false })).canInform).toBe(false);
  });

  it('events, counts and score cover the navigation window only', () => {
    const s = drive(15);
    const ev = (id: string, t: number): RiskyEvent => ({ id, kind: 'hardBrake', severity: 1, t, lat: A.lat, lng: A.lng, value: 4, speedKph: 50 });
    const sum = buildNavSummary(input(s, { events: [ev('a', T0 - 60_000), ev('b', T0 + 60_000), ev('c', T0 + 120_000)] }));
    expect(sum.events.map((e) => e.id)).toEqual(['b', 'c']);
    expect(sum.eventCounts.hardBrake).toBe(2);
    expect(sum.score).toBeLessThan(100);
  });

  it('chart has ≤ 120 points with a limit series when known', () => {
    const s = drive(15, [], 1);
    const sum = buildNavSummary(input(s));
    expect(sum.chart.t.length).toBeLessThanOrEqual(NAV_SUMMARY.maxChartPoints);
    expect(sum.chart.speedKph.length).toBe(sum.chart.t.length);
    expect(sum.chart.limitKph?.[0]).toBe(50);
    expect(navSpeedSeries(drive(15, [], 5, null)).limitKph).toBeNull();
  });

  it('calibration observation only when arrived', () => {
    const s = drive(15);
    expect(buildNavSummary(input(s)).calibration?.expectedS).toBe(600);
    expect(buildNavSummary(input(s, { arrived: false })).calibration).toBeNull();
  });

  it('summary only on arrival or after 100 m', () => {
    expect(shouldSummarize(50, false)).toBe(false);
    expect(shouldSummarize(150, false)).toBe(true);
    expect(shouldSummarize(0, true)).toBe(true);
  });
});

describe('ETA calibration', () => {
  const ctx: EtaContext = etaContextOf(route(), T0);
  const feed = (cal: EtaCalibration, ratio: number, n: number, c = ctx) => {
    for (let k = 0; k < n; k++) cal = updateEtaCalibration(cal, c, 1000, 1000 * ratio, T0);
    return cal;
  };

  it('needs minSamples before applying', () => {
    expect(etaFactor(ctx, feed({}, 1.2, ETA_CALIBRATION.minSamples - 1))).toBe(1);
    expect(etaFactor(ctx, feed({}, 1.2, ETA_CALIBRATION.minSamples))).toBeCloseTo(1.2, 5);
  });

  it('clamps to 0.8–1.3', () => {
    expect(etaFactor(ctx, feed({}, 1.9, 5))).toBe(1.3);
    expect(etaFactor(ctx, feed({}, 0.5, 5))).toBe(0.8);
    expect(calibrateEta(600, ctx, feed({}, 1.9, 5))).toBeCloseTo(780, 5);
  });

  it('clamps outliers once established', () => {
    const cal = feed({}, 1.0, 3);
    const after = updateEtaCalibration(cal, ctx, 1000, 5000, T0);
    expect(after[etaContextKey(ctx)]!.ratio).toBeCloseTo(1 + ETA_CALIBRATION.alpha * ETA_CALIBRATION.outlierFrac, 5);
  });

  it('keeps time-of-day buckets separate and ignores short drives', () => {
    const evening = etaContextOf(route(), new Date(2026, 5, 3, 17, 30).getTime());
    expect(etaContextKey(evening)).not.toBe(etaContextKey(ctx));
    const cal = feed({}, 1.25, 4, evening);
    expect(etaFactor(evening, cal)).toBeCloseTo(1.25, 5);
    expect(etaFactor(ctx, cal)).toBe(1);
    expect(updateEtaCalibration({}, ctx, 100, 200, T0)).toEqual({});
  });

  it('parses persisted state defensively', () => {
    expect(parseEtaCalibration({ a: { ratio: 1.1, n: 3, updatedAt: 1 }, b: { ratio: 'x' } })).toEqual({ a: { ratio: 1.1, n: 3, updatedAt: 1 } });
    expect(parseEtaCalibration(null)).toEqual({});
  });
});
