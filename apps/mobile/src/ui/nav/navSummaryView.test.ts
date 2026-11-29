import { describe, expect, it } from 'vitest';
import { chartPaths, deltaLine, eventRows } from './navSummaryView';

describe('nav summary view helpers', () => {
  it('formats the delta with sign tone (positive = slower)', () => {
    expect(deltaLine(-180)).toEqual({ text: '3 min faster', tone: 'ok' });
    expect(deltaLine(240)).toEqual({ text: '4 min slower', tone: 'danger' });
    expect(deltaLine(30).tone).toBe('neutral');
    expect(deltaLine(Number.NaN).tone).toBe('neutral');
  });

  it('lists non-zero event counts, most frequent first', () => {
    expect(eventRows({ hardBrake: 1, speeding: 3, cornering: 0 })).toEqual([
      { kind: 'speeding', n: 3 },
      { kind: 'hardBrake', n: 1 },
    ]);
    expect(eventRows({})).toEqual([]);
  });

  it('builds speed and broken limit paths', () => {
    const p = chartPaths({ t: [0, 1000, 2000, 3000], speedKph: [0, 50, 70, 30], limitKph: [50, null, 50, 50] }, 104, 58);
    expect(p).not.toBeNull();
    expect(p!.maxKph).toBe(80);
    expect(p!.speed.startsWith('M4.0 54.0')).toBe(true);
    expect(p!.limit!.split('M')).toHaveLength(3);
    expect(chartPaths({ t: [0], speedKph: [10], limitKph: null }, 100, 50)).toBeNull();
    expect(chartPaths({ t: [0, 1000], speedKph: [10, 20], limitKph: null }, 100, 50)!.limit).toBeNull();
  });
});
