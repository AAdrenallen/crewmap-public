import { describe, expect, it } from 'vitest';
import { HYDRO, HydroOutages, outageRadiusM, parseOutages } from '../src/sources/hydro';

const SAMPLE = {
  messages: {},
  pannes: [
    [88, '2026-12-05 09:44:05', '2026-12-05 20:15:00', 'I', '[-73.65028497789744, 45.579510952232354]', 'L', '6', '62', '1000', ''],
    [1, '2026-12-05 16:19:51', '2026-12-05 20:15:00', 'P', '[-74.16, 45.46]', 'L', '5', '54', '2636', ''],
    [2636, '2026-12-05 16:19:51', '', 'P', 'not json', 'L', '5', '54', '2636', ''],
    'junk',
  ],
};

describe('Hydro-Québec outages', () => {
  it('parses the markers file (lng,lat order; restore time; drops single homes and junk)', () => {
    const o = parseOutages(SAMPLE)!;
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ lat: 45.579510952232354, lng: -73.65028497789744, customers: 88 });
    expect(o[0]!.restoreAt).toBe(new Date(2026, 11, 5, 20, 15, 0).getTime());
    expect(parseOutages({})).toBeNull();
  });
  it('radius grows with customers, clamped', () => {
    expect(outageRadiusM(2)).toBe(HYDRO.radiusMinM);
    expect(outageRadiusM(1000)).toBeCloseTo(100 + 15 * Math.sqrt(1000));
    expect(outageRadiusM(1e7)).toBe(HYDRO.radiusMaxM);
  });
  it('two GETs (version, markers), skips an unchanged version, never throws', async () => {
    const urls: string[] = [];
    let ver = '20261205182001';
    const http = async (url: string) => {
      urls.push(url);
      if (url.endsWith('bisversion.json')) return { status: 200, json: async () => ver, text: async () => ver };
      return { status: 200, json: async () => SAMPLE, text: async () => '' };
    };
    const h = new HydroOutages(http as never);
    expect(await h.refresh(0)).toBe(true);
    expect(urls[1]).toContain('bismarkers20261205182001.json');
    expect(h.current(0)).toHaveLength(1);
    expect(await h.refresh(1000)).toBe(false);
    expect(await h.refresh(HYDRO.refreshMs)).toBe(false);
    expect(urls).toHaveLength(3);
    ver = 'x';
    const bad = new HydroOutages((async () => {
      throw new Error('net');
    }) as never);
    expect(await bad.refresh(0)).toBe(false);
  });
});
