import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HEIGHT_M,
  RURAL_BUILDING_FILTER,
  ruralBuildingStyle,
  typeColorExpression,
  typeHeightExpression,
} from './ruralBuildings';

/** Tiny evaluator for the `match` expressions we build (literal or array labels). */
function evalMatch(expr: unknown[], type: string): unknown {
  const [, , ...rest] = expr;
  const fallback = rest[rest.length - 1];
  for (let i = 0; i < rest.length - 1; i += 2) {
    const label = rest[i];
    if (Array.isArray(label) ? label.includes(type) : label === type) return rest[i + 1];
  }
  return fallback;
}

describe('rural buildings', () => {
  it('maps OSM types to plausible heights', () => {
    const e = typeHeightExpression();
    expect(evalMatch(e, 'house')).toBe(7);
    expect(evalMatch(e, 'garage')).toBe(3);
    expect(evalMatch(e, 'barn')).toBe(8);
    expect(evalMatch(e, 'church')).toBeGreaterThan(10);
    expect(evalMatch(e, 'yes')).toBe(DEFAULT_HEIGHT_M);
  });

  it('has an even match arity (label/value pairs + fallback)', () => {
    for (const e of [typeHeightExpression(), typeColorExpression(false), typeColorExpression(true)]) {
      expect((e.length - 3) % 2).toBe(0);
    }
  });

  it('tints day and night differently and groups farm types', () => {
    expect(evalMatch(typeColorExpression(false), 'barn')).not.toBe(evalMatch(typeColorExpression(true), 'barn'));
    expect(evalMatch(typeColorExpression(false), 'barn')).toBe(evalMatch(typeColorExpression(false), 'cowshed'));
  });

  it('only targets extruded above-ground footprints with unknown height', () => {
    expect(JSON.stringify(RURAL_BUILDING_FILTER)).toContain('"extrude"');
    expect(JSON.stringify(RURAL_BUILDING_FILTER)).toContain('"underground"');
  });

  it('stacks on top of the existing slab', () => {
    const s = ruralBuildingStyle(false);
    expect(s.fillExtrusionBase).toEqual(['coalesce', ['get', 'height'], 0]);
    expect(ruralBuildingStyle(true).fillExtrusionEmissiveStrength).toBeGreaterThan(0);
  });
});
