/**
 * Trip fuel cost + split (D119): litres from the distance and the car's consumption (owner's setting, unset = no cost
 * shown), priced at the area's median pump price for the chosen grade. Always an estimate ("~").
 */
export const FUEL_COST = {
  /** Consumption presets, L/100 km (0 = off). */
  presets: [0, 6, 8, 10, 12, 15] as const,
  maxSplit: 8,
} as const;

export interface TripCost {
  litres: number;
  /** Dollars, rounded to the cent. */
  dollars: number;
}

/** Null when consumption is unset, the price unknown, or the trip too short to matter (< 100 m). */
export function tripFuelCost(distanceM: number, l100: number, c10: number | null): TripCost | null {
  if (!(l100 > 0) || c10 === null || !(c10 > 0) || !(distanceM >= 100)) return null;
  const litres = (distanceM / 1000) * (l100 / 100);
  return { litres: Math.round(litres * 10) / 10, dollars: Math.round((litres * c10) / 10) / 100 };
}

/** Each person's share in cents-rounded dollars (rounded up so the driver is never short). */
export function splitCost(dollars: number, people: number): number {
  const n = Math.min(FUEL_COST.maxSplit, Math.max(1, Math.floor(people)));
  const cents = Math.round(dollars * 100);
  return Math.ceil(cents / n) / 100;
}
