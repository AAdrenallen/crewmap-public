import { describe, expect, it } from 'vitest';
import { splitCost, tripFuelCost } from '../src/trips/fuelCost';

describe('trip fuel cost', () => {
  it('50 km at 8 L/100 km and 165.9 ¢/L', () => {
    expect(tripFuelCost(50_000, 8, 1659)).toEqual({ litres: 4, dollars: 6.64 });
  });
  it('no cost when unset, unknown price or a tiny trip', () => {
    expect(tripFuelCost(50_000, 0, 1659)).toBeNull();
    expect(tripFuelCost(50_000, 8, null)).toBeNull();
    expect(tripFuelCost(50, 8, 1659)).toBeNull();
    expect(tripFuelCost(Number.NaN, 8, 1659)).toBeNull();
  });
  it('split rounds up to the cent and clamps people', () => {
    expect(splitCost(10, 3)).toBe(3.34);
    expect(splitCost(10, 0)).toBe(10);
    expect(splitCost(16, 99)).toBe(2);
  });
});
