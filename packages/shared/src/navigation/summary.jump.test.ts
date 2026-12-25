import { describe, expect, it } from 'vitest';
import { buildNavSummary, navPathLengthM } from './summary';

describe('navPathLengthM with a GPS jump', () => {
  it('adds no distance for a leg no car can drive', () => {
    // Two 2 s legs of about 22 m each, with a jump across the continent between them.
    const samples = [
      { t: 0, lat: 45.5, lng: -73.57 },
      { t: 2000, lat: 45.5002, lng: -73.57 },
      { t: 4000, lat: 37.42, lng: -122.08 },
      { t: 6000, lat: 37.4202, lng: -122.08 },
    ];
    expect(navPathLengthM(samples)).toBeGreaterThan(40);
    expect(navPathLengthM(samples)).toBeLessThan(50);
  });
});

describe('buildNavSummary with a teleport and a normal reported speed', () => {
  it('keeps the average near the driven speed', () => {
    const fix = (t: number, lat: number, lng: number) => ({ t, lat, lng, speed: 11, limitKph: null });
    const samples = [fix(0, 45.5, -73.57), fix(2000, 45.5002, -73.57), fix(3000, 37.42, -122.08), fix(5000, 37.4202, -122.08)];
    const s = buildNavSummary({ startedAt: 0, endedAt: 5000, samples, events: [], routes: [], expectedS: 5, destination: { name: 'x', lat: 37.4202, lng: -122.08 }, places: [], hasCrew: false, arrived: true });
    expect(s.avgSpeedKph).toBeGreaterThan(30);
    expect(s.avgSpeedKph).toBeLessThan(50);
  });
});

describe('buildNavSummary with batched fixes and a jump without reported speed', () => {
  const build = (samples: { t: number; lat: number; lng: number; speed: number | null; limitKph: null }[]) =>
    buildNavSummary({ startedAt: 0, endedAt: samples.at(-1)!.t, samples, events: [], routes: [], expectedS: 5, destination: { name: 'x', lat: 45.5, lng: -73.57 }, places: [], hasCrew: false, arrived: true });

  it('does not multiply speed by fixes 50 ms apart', () => {
    const s = build(Array.from({ length: 21 }, (_, i) => ({ t: i * 50, lat: 45.5 + i * 0.0001, lng: -73.57, speed: null, limitKph: null })));
    expect(s.avgSpeedKph).toBeLessThanOrEqual(300);
    expect(s.topSpeedKph).toBeLessThanOrEqual(300);
  });

  it('keeps the jump out of the speed chart', () => {
    const fix = (t: number, lat: number) => ({ t, lat, lng: -73.57, speed: null, limitKph: null });
    const s = build([fix(0, 45.5), fix(2000, 45.5002), fix(4000, 37.42), fix(6000, 37.4202)]);
    expect(Math.max(...s.chart.speedKph)).toBeLessThanOrEqual(300);
  });
});
