import { describe, expect, it } from 'vitest';
import { cumulativeDistances as cumulative } from '../src/geo';
import { hereSample, hourIndexFor, openMeteoUrl, parseOpenMeteo, sampleRoute, worstAhead, wxKind, type WxSample } from '../src/weather/routeWeather';

const geometry = Array.from({ length: 101 }, (_, i) => ({ lat: 45 + i * 0.01, lng: -73 }));
const cum = cumulative(geometry);
const route = { geometry, cum, distanceM: cum[cum.length - 1]!, durationS: 3600 };

describe('route weather', () => {
  it('samples every ~30 km, start and end included, max 10', () => {
    const pts = sampleRoute(route, 0, 0);
    expect(pts[0]!.alongM).toBe(0);
    expect(pts[pts.length - 1]!.alongM).toBeCloseTo(route.distanceM, 0);
    expect(pts.length).toBeLessThanOrEqual(10);
    expect(pts.length).toBe(Math.round(route.distanceM / 30_000) + 1);
    const long = sampleRoute({ ...route, distanceM: 900_000 }, 0, 0, { spacingM: 30_000, maxPoints: 10 });
    expect(long.length).toBe(10);
  });
  it('gives ETAs proportional to distance from the driver', () => {
    const pts = sampleRoute(route, 0, 1_000_000);
    expect(pts[0]!.etaMs).toBe(1_000_000);
    expect(pts[pts.length - 1]!.etaMs).toBeCloseTo(1_000_000 + 3_600_000, -2);
    expect(sampleRoute(route, route.distanceM, 5).length).toBe(1);
  });
  it('matches the forecast hour nearest the ETA', () => {
    const times = [0, 3600, 7200, 10800];
    expect(hourIndexFor(times, 5_000_000)).toBe(1);
    expect(hourIndexFor(times, 6_000_000)).toBe(2);
    expect(hourIndexFor([], 1)).toBe(-1);
  });
  it('builds one batched request and parses multi-location answers', () => {
    const pts = sampleRoute(route, 0, 0);
    const url = openMeteoUrl(pts);
    expect(url.split('latitude=')[1]!.split('&')[0]!.split('%2C')).toHaveLength(pts.length);
    const hourly = (code: number) => ({ hourly: { time: [0, 3600, 7200, 10800], weather_code: [0, code, 0, 0], temperature_2m: [1, -4.4, 0, 0] } });
    const s = parseOpenMeteo(pts.map(() => hourly(75)), pts);
    expect(s).toHaveLength(pts.length);
    expect(s[0]!.kind).toBe('clear');
    expect(s[pts.length - 1]!.kind).toBe('heavySnow');
    expect(parseOpenMeteo(hourly(75), pts.slice(0, 1))[0]!.tempC).toBe(1);
    expect(parseOpenMeteo({ error: true }, pts)).toEqual([]);
  });
  it('classifies WMO codes', () => {
    expect([0, 3, 45, 53, 61, 65, 73, 75, 66, 96].map(wxKind)).toEqual(['clear', 'cloudy', 'fog', 'drizzle', 'rain', 'heavyRain', 'snow', 'heavySnow', 'freezing', 'storm']);
  });
  it('picks the worst condition ahead, nearest on ties, ignoring behind and clear', () => {
    const mk = (alongM: number, kind: WxSample['kind'], severity: number): WxSample => ({ alongM, etaMs: 0, kind, severity, tempC: null });
    const s = [mk(0, 'storm', 6), mk(30_000, 'rain', 2), mk(60_000, 'snow', 4), mk(90_000, 'snow', 4), mk(120_000, 'clear', 0)];
    const w = worstAhead(s, 10_000)!;
    expect(w.sample.alongM).toBe(60_000);
    expect(w.distanceM).toBe(50_000);
    expect(worstAhead(s, 100_000)).toBeNull();
    expect(hereSample(s, 40_000)!.alongM).toBe(30_000);
  });
});
