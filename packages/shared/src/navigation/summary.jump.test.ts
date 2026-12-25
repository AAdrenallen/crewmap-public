import { describe, expect, it } from 'vitest';
import { navPathLengthM } from './summary';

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
