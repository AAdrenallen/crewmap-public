import { describe, expect, it, vi } from 'vitest';
import {
  DriveBcSource,
  NwsAlertSource,
  driveBcUrl,
  inBcBox,
  inUsBox,
  nwsPointUrl,
  osmMaxspeedQuery,
  parseAwcMetars,
  parseCwfisWildfires,
  parseDriveBcEvents,
  parseNifcWildfires,
  parseNoaaFloodGauges,
  parseNwsAlerts,
  parseOsmMaxspeed,
  parseOsmMaxspeedResponse,
  parsePhotonCity,
  photonReverseUrl,
  radarTileUrl,
} from './index';
import type { HttpGet } from './types';

const MTL = { south: 45.4, north: 45.6, west: -73.7, east: -73.5 };
const TOR = { south: 43.6, north: 43.7, west: -79.45, east: -79.3 };
const CALGARY = { south: 50.95, north: 51.15, west: -114.2, east: -113.95 };
const BELLINGHAM = { south: 48.7, north: 48.8, west: -122.55, east: -122.4 };
const NYC = { south: 40.6, north: 40.8, west: -74.1, east: -73.9 };
const VAN = { south: 49.1, north: 49.35, west: -123.3, east: -122.9 };
const PARIS = { south: 48.8, north: 48.9, west: 2.2, east: 2.5 };

describe('geo-gated free APIs', () => {
  describe('NWS active alerts (#1)', () => {
    it('strictly geo-gates to US bounds and excludes Canadian border cities', () => {
      expect(inUsBox(NYC)).toBe(true);
      expect(inUsBox(MTL)).toBe(false);
      expect(inUsBox(TOR)).toBe(false);
      expect(inUsBox(VAN)).toBe(false);
      expect(inUsBox(PARIS)).toBe(false);
    });

    it('never calls HTTP outside US bounds and backs off on failures', async () => {
      const http = vi.fn<HttpGet>(async () => ({ status: 500, headers: new Headers(), json: async () => ({}), text: async () => '' }));
      const src = new NwsAlertSource(http);
      expect(await src.refresh(MTL, 1_000_000)).toBe(false);
      expect(http).not.toHaveBeenCalled();
      expect(await src.refresh(NYC, 1_000_000)).toBe(false);
      expect(http).toHaveBeenCalledTimes(1);
      // 30 s later: suppressed by 2-min failure cooldown
      expect(await src.refresh(NYC, 1_030_000)).toBe(false);
      expect(http).toHaveBeenCalledTimes(1);
    });

    it('ignores malformed GeoJSON polygons and NaN coords without throwing', () => {
      const now = Date.parse('2026-12-13T18:00:00Z');
      const alerts = parseNwsAlerts(
        {
          features: [
            { properties: { event: 'Winter Storm Warning' }, geometry: { type: 'Polygon', coordinates: [[]] } },
            { properties: { event: 'Winter Storm Warning' }, geometry: { type: 'Polygon', coordinates: [[null, [NaN, 40]]] } },
          ],
        },
        now,
      );
      expect(alerts).toEqual([]);
    });

    it('parses GeoJSON polygon alerts and filters expired/non-road events', () => {
      const now = Date.parse('2026-12-13T18:00:00Z');
      const body = {
        features: [
          {
            id: 'nws-1',
            properties: {
              id: 'urn:oid:2.49.0.1.840.0.1',
              event: 'Winter Storm Warning',
              sent: '2026-12-13T17:00:00Z',
              expires: '2026-12-13T22:00:00Z',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [[[-74.1, 40.6], [-73.9, 40.6], [-73.9, 40.8], [-74.1, 40.8], [-74.1, 40.6]]],
            },
          },
          {
            id: 'nws-expired',
            properties: {
              event: 'Dense Fog Advisory',
              expires: '2026-12-13T17:00:00Z',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [[[-74.1, 40.6], [-73.9, 40.6], [-73.9, 40.8], [-74.1, 40.6]]],
            },
          },
          {
            id: 'nws-irrelevant',
            properties: {
              event: 'Small Craft Advisory',
              expires: '2026-12-13T22:00:00Z',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [[[-74.1, 40.6], [-73.9, 40.6], [-73.9, 40.8], [-74.1, 40.6]]],
            },
          },
        ],
      };
      const alerts = parseNwsAlerts(body, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.key).toBe('nws:urn:oid:2.49.0.1.840.0.1');
      expect(alerts[0]!.category).toBe('snow');
      expect(nwsPointUrl(40.7128, -74.006)).toContain('point=40.7128,-74.0060');
    });
  });

  describe('DriveBC Open511 (#2)', () => {
    it('strictly geo-gates to British Columbia (excludes Calgary AB and Bellingham WA)', () => {
      expect(inBcBox(VAN)).toBe(true);
      expect(inBcBox(MTL)).toBe(false);
      expect(inBcBox(CALGARY)).toBe(false);
      expect(inBcBox(BELLINGHAM)).toBe(false);
      expect(inBcBox(NYC)).toBe(false);
      expect(inBcBox(PARIS)).toBe(false);
    });

    it('never calls HTTP outside BC', async () => {
      const http = vi.fn<HttpGet>();
      const src = new DriveBcSource(http);
      const got = await src.fetch({ bbox: MTL, now: 1_000_000, reason: 'driving' });
      expect(got).toEqual([]);
      expect(http).not.toHaveBeenCalled();
    });

    it('parses Point and LineString Open511 events', () => {
      const now = Date.parse('2026-12-13T18:00:00Z');
      const body = {
        events: [
          {
            id: 'drivebc.ca/DBC-1234',
            event_type: 'INCIDENT',
            event_subtypes: ['ACCIDENT'],
            description: 'Highway 1 closed westbound due to collision',
            updated: '2026-12-13T17:55:00Z',
            roads: [{ name: 'Highway 1' }],
            geography: { type: 'Point', coordinates: [-123.1, 49.28] },
          },
          {
            id: 'drivebc.ca/DBC-5678',
            event_type: 'CONSTRUCTION',
            event_subtypes: ['ROAD_MAINTENANCE'],
            headline: 'Paving work',
            roads: [{ name: 'Highway 99' }],
            geography: {
              type: 'LineString',
              coordinates: [[-123.15, 49.2], [-123.12, 49.22], [-123.1, 49.24]],
            },
          },
        ],
      };
      const hs = parseDriveBcEvents(body, now);
      expect(hs).toHaveLength(2);
      expect(hs[0]!.id).toBe('drivebc:drivebc.ca/DBC-1234');
      expect(hs[0]!.type).toBe('closure');
      expect(hs[0]!.street).toBe('Highway 1');
      expect(hs[1]!.type).toBe('construction');
      expect(hs[1]!.line).toHaveLength(3);
      expect(driveBcUrl(VAN)).toContain('status=ACTIVE');
    });
  });

  describe('OSM Overpass maxspeed fallback (#3)', () => {
    it('parses numeric, mph, km/h, and named country limits', () => {
      expect(parseOsmMaxspeed('50')).toBe(50);
      expect(parseOsmMaxspeed('80 km/h')).toBe(80);
      expect(parseOsmMaxspeed('55 mph')).toBe(89);
      expect(parseOsmMaxspeed('CA:urban')).toBe(50);
      expect(parseOsmMaxspeed('US:interstate')).toBe(110);
      expect(parseOsmMaxspeed('none')).toBeNull();
      expect(parseOsmMaxspeed('constructor')).toBeNull();
      expect(parseOsmMaxspeed('999')).toBeNull();
    });

    it('extracts first valid limit from Overpass JSON', () => {
      const kph = parseOsmMaxspeedResponse({
        elements: [{ tags: { maxspeed: 'invalid' } }, { tags: { maxspeed: '65 mph' } }],
      });
      expect(kph).toBe(105);
      expect(osmMaxspeedQuery({ lat: 45.5, lng: -73.6 })).toContain('["highway"]["maxspeed"]');
    });
  });

  describe('OSM Photon reverse-geocode fallback (#4)', () => {
    it('extracts city/town/village/municipality', () => {
      expect(parsePhotonCity({ features: [{ properties: { city: 'Montréal' } }] })).toBe('Montréal');
      expect(parsePhotonCity({ features: [{ properties: { town: 'Banff' } }] })).toBe('Banff');
      expect(parsePhotonCity({ features: [] })).toBeNull();
      expect(photonReverseUrl({ lat: 45.5, lng: -73.6 })).toContain('lon=-73.60000&lat=45.50000');
    });
  });

  describe('1 km Rain Radar WMS (#1/#2)', () => {
    it('picks ECCC 1 km in Canada, NOAA MRMS in CONUS, and null outside NA', () => {
      const ca = radarTileUrl(45.5, -73.6, 1_700_000_000_000);
      const us = radarTileUrl(34.05, -118.24, 1_700_000_000_000);
      const eu = radarTileUrl(48.85, 2.35, 1_700_000_000_000);
      expect(ca).toContain('RADAR_1KM_RRAI');
      expect(us).toContain('conus_cref_qcd');
      expect(eu).toBeNull();
    });
  });

  describe('North America AWC METAR, Wildfires (NIFC/CWFIS) & NOAA Flood', () => {
    it('parses severe METAR hazards (fog, freezing rain, high winds) and ignores calm weather', () => {
      const now = Date.parse('2026-12-13T18:00:00Z');
      const hs = parseAwcMetars(
        [
          { icaoId: 'CYUL', lat: 45.47, lon: -73.74, name: 'Montreal Trudeau', visib: 10, wgst: 15, wxString: '' },
          { icaoId: 'CYYZ', lat: 43.68, lon: -79.63, name: 'Toronto Pearson', visib: 0.5, wxString: 'FG' },
          { icaoId: 'KJFK', lat: 40.64, lon: -73.78, name: 'JFK', visib: 5, wxString: 'FZRA' },
        ],
        now,
      );
      expect(hs).toHaveLength(2);
      expect(hs[0]!.subtype).toBe('dense_fog');
      expect(hs[1]!.subtype).toBe('freezing_rain');
    });

    it('parses NIFC US & CWFIS Canada wildfires and NOAA active flood gauges', () => {
      const now = Date.parse('2026-12-13T18:00:00Z');
      const nifc = parseNifcWildfires(
        { features: [{ attributes: { OBJECTID: 7, poly_IncidentName: 'Pine Ridge', poly_PercentContained: 40 }, centroid: { x: -120.5, y: 38.9 } }] },
        now,
      );
      const cwfis = parseCwfisWildfires(
        { features: [{ id: 'f1', properties: { firename: 'QC-12', stage_of_control: 'OC' }, geometry: { type: 'Point', coordinates: [-74.1, 48.2] } }] },
        now,
      );
      const flood = parseNoaaFloodGauges(
        {
          gauges: [
            { lid: 'G1', name: 'Calm Creek', latitude: 40.1, longitude: -74.5, status: { observed: { floodCategory: 'no_flooding' } } },
            { lid: 'G2', name: 'High River', latitude: 40.2, longitude: -74.6, status: { observed: { floodCategory: 'moderate' } } },
          ],
        },
        now,
      );
      expect(nifc).toHaveLength(1);
      expect(nifc[0]!.street).toBe('Pine Ridge');
      expect(cwfis).toHaveLength(1);
      expect(cwfis[0]!.street).toBe('QC-12');
      expect(flood).toHaveLength(1);
      expect(flood[0]!.subtype).toBe('flood_moderate');
    });
  });
});
