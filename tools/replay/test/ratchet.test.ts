import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compare, judge, pool, ROWS, settle, slackOf, TOLERANCE, type Baseline } from '../src/cli/ratchet';

describe('D136 simulator ratchet', () => {
  it('judges each metric in its own direction, inside the noise tolerance', () => {
    expect(judge('totalKBPerH', 1000, 1015)).toBe('same'); // 2 % + 0.5 slack
    expect(judge('totalKBPerH', 1000, 1030)).toBe('worse');
    expect(judge('totalKBPerH', 1000, 600)).toBe('better');
    expect(judge('staleP95S', 5, 6)).toBe('worse');
    expect(judge('staleP95S', 5, 5.4)).toBe('same');
  });

  it('a rate is judged against its sample count: one lost sample out of n at p = 1 is the limit', () => {
    expect(slackOf('emotes30', 1, 100)).toBeCloseTo(0.01, 9);
    expect(judge('emotes30', 1, 0.99, 100)).toBe('same');
    expect(judge('emotes30', 1, 0.98, 100)).toBe('worse');
    // Binomial noise widens it below p = 1: 1/400 + 2.8 * sqrt(0.96 * 0.04 / 400) ~= 0.03.
    expect(slackOf('emotes5', 0.96, 400)).toBeCloseTo(1 / 400 + 2.8 * Math.sqrt((0.96 * 0.04) / 400), 9);
    expect(judge('emotes5', 0.96, 0.94, 400)).toBe('same');
    expect(judge('emotes5', 0.96, 0.92, 400)).toBe('worse');
    // Without a count a rate has no slack at all.
    expect(judge('emotes30', 1, 0.999)).toBe('worse');
  });

  it('a metric that lost its samples is worse; one that gained them is new', () => {
    expect(judge('emoteP95S', 3, null)).toBe('worse');
    expect(judge('emoteP95S', null, 3)).toBe('new');
    expect(judge('emoteP95S', null, null)).toBe('same');
  });

  it('compare flags a dropped metric, ignores rows that were not run and never judges the counts', () => {
    const base = { a: { totalKBPerH: 10, emotes30: 1, 'emotes30#n': 50 }, b: { totalKBPerH: 5 } };
    const f = compare(base, { a: { totalKBPerH: 10, 'emotes30#n': 3 } });
    expect(f.find((x) => x.metric === 'emotes30')?.verdict).toBe('missing');
    expect(f.some((x) => x.row === 'b')).toBe(false);
    expect(f.some((x) => x.metric.endsWith('#n'))).toBe(false);
  });

  it('pools seeds: rates weighted by their samples, counts summed, other metrics averaged, null if any seed had none', () => {
    const p = pool([
      { emotes30: 1, 'emotes30#n': 30, totalKBPerH: 100, fallbackS: 20 },
      { emotes30: 0.9, 'emotes30#n': 10, totalKBPerH: 200, fallbackS: null },
    ]);
    expect(p.emotes30).toBeCloseTo((30 + 9) / 40, 4);
    expect(p['emotes30#n']).toBe(40);
    expect(p.totalKBPerH).toBe(150);
    expect(p.fallbackS).toBeNull();
  });

  it('the committed baseline covers every standard row, and every metric has a direction', () => {
    const b = JSON.parse(readFileSync(new URL('../baseline.json', import.meta.url), 'utf8')) as Baseline;
    expect(Object.keys(b.rows).sort()).toEqual([...ROWS].sort());
    expect(b.note).toMatch(/MODELLED/);
    expect(b.seeds).toBeGreaterThanOrEqual(1);
    for (const row of Object.values(b.rows))
      for (const m of Object.keys(row)) {
        if (m.endsWith('#n')) expect(TOLERANCE[m.slice(0, -2)]?.rate, m).toBe(true);
        else expect(TOLERANCE[m], m).toBeDefined();
      }
  });
});

describe('D136 ratchet update', () => {
  it('only metrics better beyond their noise move; drift inside the tolerance keeps the old value (no slow slide)', () => {
    const base = { a: { totalKBPerH: 1000, emotes5: 0.99, 'emotes5#n': 100 } };
    const cur = { a: { totalKBPerH: 800, emotes5: 0.985, 'emotes5#n': 101 } };
    const s = settle(base, cur, compare(base, cur));
    expect(s.a).toEqual({ totalKBPerH: 800, emotes5: 0.99, 'emotes5#n': 100 });
  });
});
