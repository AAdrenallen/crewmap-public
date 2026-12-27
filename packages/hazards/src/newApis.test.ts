import { describe, expect, it, vi } from 'vitest';
import {
  avalancheCanadaUrl,
  cleanVin,
  ecccHydrometricUrl,
  inferFuelGrade,
  lightningTileUrl,
  lookupVehicleDetails,
  mpgToL100,
  parseAvalancheCanada,
  parseAvalancheUs,
  parseEcccHydrometric,
  parseQcRestAreas,
  parseSpcOutlook,
  parseWpcWssi,
  qcRestAreasUrl,
  shouldFetchAvalanche,
  spcOutlookUrl,
  wpcWssiUrl,
} from './index';
import type { HttpGet } from './types';

const QC_BOX = { south: 45.4, west: -73.8, north: 45.6, east: -73.4 };
const US_BOX = { south: 44.0, west: -73.5, north: 45.0, east: -72.0 };
const NOW = Date.UTC(2026, 1, 15, 12, 0, 0); // Feb 15 (winter)

describe('API #1: Québec ms:parc_routier rest areas', () => {
  it('builds URL and parses rest areas / truck stops / viewpoints', () => {
    expect(qcRestAreasUrl(QC_BOX)).toContain('ms:parc_routier');
    const areas = parseQcRestAreas({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', id: '1', properties: { nom: 'Halte du Parc', type: 'Belvédère' }, geometry: { type: 'Point', coordinates: [-73.5, 45.5] } },
        { type: 'Feature', id: '2', properties: { nom: 'Relais Camionneurs', categorie: 'camion' }, geometry: { type: 'Point', coordinates: [-73.6, 45.55] } },
      ],
    });
    expect(areas).toHaveLength(2);
    expect(areas[0]!.kind).toBe('viewpoint');
    expect(areas[1]!.kind).toBe('truck_stop');
  });
});

describe('API #2: ECCC Lightning WMS + Hydrometric flood gauges', () => {
  it('gates lightning WMS to Canada and buckets timestamps', () => {
    expect(lightningTileUrl(45.5, -73.6, NOW)).toContain('Lightning_2.5km_Density');
    expect(lightningTileUrl(25.0, -80.0, NOW)).toBeNull();
  });

  it('parses elevated ECCC hydrometric stations and ignores normal ones', () => {
    expect(ecccHydrometricUrl(QC_BOX)).toContain('hydrometric-realtime/items');
    const got = parseEcccHydrometric(
      {
        features: [
          { id: 'A', geometry: { type: 'Point', coordinates: [-73.6, 45.5] }, properties: { STATION_NUMBER: '02OA016', STATION_NAME: 'Montréal', LEVEL: 6.2 } },
          { id: 'B', geometry: { type: 'Point', coordinates: [-73.5, 45.5] }, properties: { STATION_NUMBER: '02OA017', STATION_NAME: 'Calm Creek', LEVEL: 1.2 } },
        ],
      },
      NOW,
    );
    expect(got).toHaveLength(1);
    expect(got[0]!.id).toBe('eccchydro:02OA016');
  });
});

describe('API #4 & #7: Non-overlapping NOAA outlooks vs Avalanche', () => {
  it('parses significant WPC WSSI & SPC convective polygons', () => {
    expect(wpcWssiUrl(US_BOX)).toContain('wpc_wssi');
    expect(spcOutlookUrl(US_BOX)).toContain('SPC_wx_outlks');
    const wssi = parseWpcWssi(
      { features: [{ id: 1, properties: { impact: 'Major' }, geometry: { type: 'Polygon', coordinates: [[[-73, 44.5], [-72, 44.5]]] } }] },
      NOW,
      US_BOX,
    );
    const spc = parseSpcOutlook(
      {
        features: [
          { id: 2, properties: { LABEL: 'TSTM', LABEL2: 'Thunderstorm' }, geometry: { type: 'Polygon', coordinates: [[[-73, 44.5]]] } },
          { id: 3, properties: { LABEL: 'ENH', LABEL2: 'Enhanced Risk' }, geometry: { type: 'Polygon', coordinates: [[[-73, 44.5]]] } },
        ],
      },
      NOW,
      US_BOX,
    );
    expect(wssi).toHaveLength(1);
    expect(spc).toHaveLength(1);
    expect(spc[0]!.subtype).toBe('convective_enh');
  });

  it('gates avalanche forecasts to winter months and mountain corridors', () => {
    const rockies = { south: 49.0, north: 52.0, west: -117.0, east: -114.0 };
    const summer = Date.UTC(2026, 6, 15);
    expect(shouldFetchAvalanche(rockies, NOW)).toBe(true);
    expect(shouldFetchAvalanche(rockies, summer)).toBe(false);
    expect(shouldFetchAvalanche({ south: 25.0, north: 27.0, west: -81.0, east: -79.0 }, NOW)).toBe(false);
    expect(avalancheCanadaUrl('fr')).toContain('/fr/areas');
    expect(
      parseAvalancheUs({ features: [{ id: 'a1', properties: { name: 'Rogers Pass', danger_level: 4, danger: 'High' }, geometry: { coordinates: [[[-117.5, 51.3]]] } }] }, NOW),
    ).toHaveLength(1);
    expect(
      parseAvalancheCanada({ features: [{ id: 'c1', properties: { name: 'Chic-Chocs', dangerRating: 'Considerable' }, geometry: { coordinates: [[[-66.3, 48.9]]] } }] }, NOW),
    ).toHaveLength(1);
  });
});

describe('API #6: Vehicle VIN / FuelEconomy.gov / Recalls', () => {
  it('normalizes VIN, MPG->L/100km, and fuel grades', () => {
    expect(cleanVin('1hgcm82633a004352')).toBe('1HGCM82633A004352');
    expect(cleanVin('short')).toBeNull();
    expect(mpgToL100(30)).toBeCloseTo(7.8, 1);
    expect(inferFuelGrade('Regular Gasoline')).toEqual({ fuelGrade: 'regular' });
    expect(inferFuelGrade('Electricity')).toEqual({ isElectric: true });
  });

  it('fetches EPA efficiency and recalls together', async () => {
    const mockRes = (body: unknown) => ({
      status: 200,
      json: async () => body,
      text: async () => '',
      headers: { get: (): string | null => null },
    });
    const http = vi.fn<HttpGet>(async (url: string) => {
      if (url.includes('/menu/options')) return mockRes({ menuItem: { value: '12345', text: 'Auto' } });
      if (url.includes('/vehicle/12345')) return mockRes({ comb08: 33, city08: 29, highway08: 38, fuelType1: 'Regular Gasoline' });
      return mockRes({ ResultSet: [[{ Name: 'SYSTEM_TYPE_ETXT', Literal: 'Brakes' }]] });
    });
    const prof = await lookupVehicleDetails({ year: 2022, make: 'Honda', model: 'Civic' }, http, 'ca');
    expect(prof.combL100).toBeCloseTo(7.1, 1);
    expect(prof.fuelGrade).toBe('regular');
    expect(prof.recallCount).toBe(1);
  });
});
