import { describe, expect, it } from 'vitest';
import { cumulativeDistances, destination, type LatLng } from '../src/geo';
import { RoadWarnAnnouncer, featureWarnings, parseRoadFeatures } from '../src/navigation/roadWarnings';
import { SCHOOL_ZONE_DEFAULT, activeConditionalMaxspeed, isConditionalActive } from '../src/navigation/timeWindow';

const utc = (y: number, mo: number, d: number, h: number, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
const SUN_23 = utc(2026, 10, 4, 23); // Sunday
const MON_0815 = utc(2026, 10, 5, 8, 15);
const JUL_MON = utc(2026, 7, 6, 8, 15);

describe('isConditionalActive', () => {
  it('school zone default: Sunday night off, Monday morning on, July/August off', () => {
    expect(isConditionalActive(SCHOOL_ZONE_DEFAULT, SUN_23, 0)).toBe(false);
    expect(isConditionalActive(SCHOOL_ZONE_DEFAULT, MON_0815, 0)).toBe(true);
    expect(isConditionalActive(SCHOOL_ZONE_DEFAULT, JUL_MON, 0)).toBe(false);
    expect(isConditionalActive(SCHOOL_ZONE_DEFAULT, utc(2026, 8, 12, 9), 0)).toBe(false);
  });
  it('honours the timezone offset', () => {
    // Mon 02:15 UTC is still Sunday evening in Montréal (UTC-4 → Sun 22:15 is off) and Monday 08:15 in UTC+6.
    expect(isConditionalActive('Mo-Fr 07:00-17:00', utc(2026, 10, 5, 12, 15), -240)).toBe(true);
    expect(isConditionalActive('Mo-Fr 07:00-17:00', utc(2026, 10, 5, 2, 15), -240)).toBe(false);
  });
  it('off rules, @ (...) wrappers and month wrap', () => {
    expect(isConditionalActive('Sa,Su off', SUN_23, 0)).toBe(false);
    expect(isConditionalActive('Sa,Su off', MON_0815, 0)).toBe(true);
    expect(isConditionalActive('@ (Mo-Fr 07:00-17:00)', MON_0815, 0)).toBe(true);
    expect(isConditionalActive('Sep-Jun', JUL_MON, 0)).toBe(false);
    expect(isConditionalActive('Sep-Jun', MON_0815, 0)).toBe(true);
    expect(isConditionalActive('Mo-Fr 07:00-09:00,15:00-17:00', utc(2026, 10, 5, 12), 0)).toBe(false);
  });
  it('fails open on undefined and malformed input', () => {
    for (const c of [undefined, '', '   ', 'sunrise-sunset', 'PH off', 'Mo-Xx 07:00-17:00', 'Mo 25:99-1:2', 'wet', '@ ()']) {
      expect(isConditionalActive(c, SUN_23, 0)).toBe(true);
    }
  });
});

describe('conditional maxspeed', () => {
  it('applies the limit whose window is in force', () => {
    const v = '30 @ (Mo-Fr 07:00-17:00); 50 @ (Sa,Su off)';
    expect(activeConditionalMaxspeed('30 @ (Mo-Fr 07:00-17:00)', MON_0815, 0)).toBe(30);
    expect(activeConditionalMaxspeed('30 @ (Mo-Fr 07:00-17:00)', SUN_23, 0)).toBeUndefined();
    expect(activeConditionalMaxspeed(v, MON_0815, 0)).toBe(30);
    expect(activeConditionalMaxspeed('20 mph @ (Mo-Fr 07:00-17:00)', MON_0815, 0)).toBe(32);
  });
});

describe('road warnings gated by time window', () => {
  const START: LatLng = { lat: 45.5017, lng: -73.5673 };
  const geometry = [START];
  for (let s = 10; s <= 1000; s += 10) geometry.push(destination(geometry[geometry.length - 1]!, 0, 10));
  const route = { geometry, cum: cumulativeDistances(geometry) };
  const node = geometry[50]!;
  const json = {
    elements: [
      { type: 'node', id: 1, lat: node.lat, lon: node.lng, tags: { 'maxspeed:conditional': '30 @ (Sep-Jun Mo-Fr 07:00-17:00)' } },
      { type: 'node', id: 2, lat: geometry[80]!.lat, lon: geometry[80]!.lng, tags: { hazard: 'school_zone', maxspeed: '30' } },
      { type: 'node', id: 3, lat: geometry[20]!.lat, lon: geometry[20]!.lng, tags: { barrier: 'toll_booth', opening_hours: 'Mo-Fr 07:00-17:00' } },
    ],
  };
  const warnings = featureWarnings(route, parseRoadFeatures(json)!);

  it('keeps conditional tags and defaults the school window', () => {
    expect(warnings.map((w) => w.kind)).toEqual(['toll', 'limitDrop', 'limitDrop']);
    expect(warnings[1]!.speedKph).toBe(30);
    expect(warnings[2]!.maxspeedCond).toContain(SCHOOL_ZONE_DEFAULT);
  });
  const run = (now: number) => {
    const a = new RoadWarnAnnouncer();
    const seen: string[] = [];
    for (let along = 0; along < 900; along += 10) {
      const n = a.update(warnings, along, 14, {}, now + along * 1000, 0);
      if (n) seen.push(`${n.kind}:${n.speedKph ?? ''}`);
    }
    return seen;
  };
  it('speaks all three on a school morning with the conditional limit', () => {
    expect(run(MON_0815)).toEqual(['toll:', 'limitDrop:30', 'limitDrop:30']);
  });
  it('is silent on Sunday night and in July', () => {
    expect(run(SUN_23)).toEqual([]);
    expect(run(JUL_MON).filter((s) => s.startsWith('limitDrop'))).toEqual([]);
  });
});
