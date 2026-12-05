import { describe, expect, it } from 'vitest';
import { areaMedians, cellKey, fuelAdvice, PRICE_HISTORY, recordDay, type DayPrices, type PriceHistory } from '../src/pois/priceHistory';
import type { Poi } from '../src/pois';

// Public landmark: Montréal city hall.
const HERE = { lat: 45.5088, lng: -73.5542 };
const DAY = 86_400_000;
// A Wednesday at noon local.
const WED = new Date(2026, 10, 25, 12).getTime();

const st = (i: number, c10: number, dLat = 0): Poi =>
  ({ id: `s${i}`, kind: 'fuel', source: 'regie', lat: HERE.lat + dLat + i * 1e-4, lng: HERE.lng, at: 0, name: `S${i}`, prices: { regular: { c10, at: 0, source: 'regie' } } }) as unknown as Poi;

/** n days of history ending yesterday; price(dayIndex, weekday). */
function hist(n: number, price: (i: number, w: number) => number, end = WED): DayPrices[] {
  const out: DayPrices[] = [];
  for (let i = n; i >= 1; i--) {
    const d = new Date(end - i * DAY);
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push({ d: ds, w: d.getDay(), g: { regular: price(i, d.getDay()) } });
  }
  return out;
}

describe('area medians', () => {
  it('needs enough nearby stations, ignores far ones', () => {
    expect(areaMedians([st(1, 1600), st(2, 1620), st(3, 1640)], HERE)).toBeNull();
    const m = areaMedians([st(1, 1600), st(2, 1620), st(3, 1640), st(4, 1660), st(5, 9990, 1)], HERE);
    expect(m).toEqual({ regular: 1630 });
  });
});

describe('record', () => {
  it('one entry per day (latest wins), capped cells', () => {
    let h: PriceHistory = {};
    h = recordDay(h, HERE, { regular: 1600 }, WED);
    h = recordDay(h, HERE, { regular: 1590 }, WED + 3600_000);
    expect(h[cellKey(HERE)]).toHaveLength(1);
    expect(h[cellKey(HERE)]![0]!.g.regular).toBe(1590);
    for (let k = 1; k <= 6; k++) h = recordDay(h, { lat: HERE.lat + k, lng: HERE.lng }, { regular: 1600 }, WED + k * DAY);
    expect(Object.keys(h)).toHaveLength(PRICE_HISTORY.maxCells);
  });
});

describe('advice', () => {
  it('says nothing before 3 weeks of data', () => {
    expect(fuelAdvice(hist(20, () => 1600), 'regular', 1500, WED)).toBeNull();
  });
  it('a typical Thursday dip → wait for Thursday', () => {
    const h = hist(42, (_i, w) => (w === 4 ? 1560 : 1600));
    expect(fuelAdvice(h, 'regular', 1600, WED)).toMatchObject({ kind: 'wait', weekday: 4 });
  });
  it('a steady downward trend is not a weekday pattern', () => {
    const h = hist(42, (i) => 1500 + i * 3);
    const a = fuelAdvice(h, 'regular', 1500, WED);
    expect(a?.kind).not.toBe('wait');
  });
  it('flat history: low today is good, high today is high, middle is silent', () => {
    const h = hist(30, (i) => 1580 + (i % 5) * 10);
    expect(fuelAdvice(h, 'regular', 1570, WED)).toEqual({ kind: 'good' });
    expect(fuelAdvice(h, 'regular', 1640, WED)).toEqual({ kind: 'high' });
    expect(fuelAdvice(h, 'regular', 1600, WED)).toBeNull();
  });
  it('other grades without data are silent', () => {
    expect(fuelAdvice(hist(30, () => 1600), 'diesel', 1500, WED)).toBeNull();
  });
});
