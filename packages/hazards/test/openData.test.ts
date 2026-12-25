import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  airAt,
  aqhiFeed,
  AQHI,
  aqhiUrl,
  bixiFresh,
  bixiStatusFeed,
  formatAqhi,
  mtm8ToLatLng,
  nearbyKind,
  nearestBixi,
  nearestSnowLots,
  newestSeason,
  parseAqhi,
  parseBixiInfo,
  parseBixiStatus,
  parseSnowLots,
  pastWinter,
  SNOW_LOTS_PACKAGE_URL,
  snowLotsFeed,
  snowLotsUrl,
  snowSeason,
  type HttpGet,
} from '../src/index';

// Recorded live answers (fixtures/README.md); points are public landmarks.
const fx = (n: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const OLD_PORT = { lat: 45.5076, lng: -73.5519 };
const QUEBEC_CITY = { lat: 46.8139, lng: -71.208 };
const T0 = Date.parse('2026-12-25T00:10:00Z');
const MIN = 60_000;

const http = (answer: (url: string) => { status?: number; body?: unknown }) => {
  const urls: string[] = [];
  const get: HttpGet = async (url) => {
    urls.push(url);
    const a = answer(url);
    return { status: a.status ?? 200, json: async () => a.body, text: async () => JSON.stringify(a.body) };
  };
  return { get, urls };
};

describe('Montréal snow-removal lots', () => {
  const answer = (url: string) => ({ body: fx(url === SNOW_LOTS_PACKAGE_URL ? 'mtl-snow-package.json' : 'mtl-snow-lots.json') });

  it('converts MTM zone 8 to the positions the city published itself in earlier winters', () => {
    for (const [x, y, lat, lng] of [
      [292122, 5032097.01861536, 45.42869228, -73.66202325],
      [299335, 5043043.01538533, 45.52728302, -73.56996486],
      [298302.08, 5051493.88, 45.603318, -73.583299],
    ] as const) {
      const p = mtm8ToLatLng(x, y);
      expect(p.lat).toBeCloseTo(lat, 5);
      expect(p.lng).toBeCloseTo(lng, 5);
    }
  });

  it('reads the recorded rows: decimal commas, both languages, free flag', () => {
    const lots = parseSnowLots(fx('mtl-snow-lots.json'))!;
    expect(lots).toHaveLength(4);
    expect(lots[0]).toMatchObject({ id: '174', spaces: 200, free: true, hoursFr: '19:00 à 07:00', hoursEn: '7:00 pm to 7:00 am', noteEn: 'Except reserved spaces Restriction from 7:00 pm to 7:00 am' });
    expect(lots[0]!.nameFr).toBe('Complexe sportif Claude-Robillard no. 341 1000, avenue Émile-Journault');
    expect(lots[0]!.nameEn).toBe('Complexe sportif Claude-Robillard no. 341 1000 Avenue Émile-Journault');
    expect(nearestSnowLots(lots, lots[1]!)[0]).toMatchObject({ lot: { id: '175' }, distanceM: 0 });
    expect(nearestSnowLots(lots, QUEBEC_CITY)).toEqual([]);
  });

  it('drops rows with no position or no free / paid flag instead of guessing', () => {
    const base = (fx('mtl-snow-lots.json') as { result: { records: Record<string, unknown>[] } }).result.records[0]!;
    const rows = [{ ...base, X: null }, { ...base, TYPE_PAY: null }, { ...base, TYPE_PAY: 1 }, 'junk'];
    expect(parseSnowLots({ result: { records: rows } })!.map((l) => l.free)).toEqual([false]);
    expect(parseSnowLots({ success: false })).toBeNull();
  });

  it('takes the newest queryable winter whatever the order', () => {
    const pkg = fx('mtl-snow-package.json') as { result: { resources: { name: string }[] } };
    expect(newestSeason(pkg)?.season).toBe('2025-2026');
    expect(newestSeason({ result: { resources: [...pkg.result.resources].reverse() } })?.season).toBe('2025-2026');
    expect(newestSeason({ result: { resources: [] } })).toBeNull();
  });

  it('says when the list is for a winter that is over', () => {
    expect(pastWinter('2025-2026', T0)).toBe(true);
    expect(pastWinter('2026-2027', T0)).toBe(false);
    expect(pastWinter('2026-2027', Date.parse('2027-03-01T12:00:00Z'))).toBe(false);
  });

  it('two requests a week, no position in either', async () => {
    const h = http(answer);
    const f = snowLotsFeed(h.get);
    expect(await f.refresh(T0)).toBe(true);
    expect(h.urls).toEqual([SNOW_LOTS_PACKAGE_URL, snowLotsUrl('e922fc9f-a2de-4712-bc51-bc1a220ce920')]);
    expect(await f.refresh(T0 + 6 * 86_400_000)).toBe(false);
    expect(h.urls).toHaveLength(2);
  });

  it('keeps the last list when the city answers with an error or another shape', async () => {
    let bad: { status?: number; body?: unknown } | null = null;
    const h = http((u) => bad ?? answer(u));
    const f = snowLotsFeed(h.get);
    await f.refresh(T0);
    const week = T0 + 8 * 86_400_000;
    bad = { status: 429 };
    expect(await f.refresh(week)).toBe(false);
    expect(f.health()).toMatchObject({ status: 'blocked', lastHttpStatus: 429 });
    expect(await f.refresh(week + MIN)).toBe(false);
    expect(h.urls).toHaveLength(3); // backing off
    bad = { body: { result: 'moved' } };
    await f.refresh(week + 6 * MIN);
    expect(f.health().status).toBe('shapeChanged');
    expect(f.snapshot()?.data.lots).toHaveLength(4);
  });
});

describe('air quality forecast', () => {
  it('asks for one hour in a box that is the same for everyone', () => {
    expect(aqhiUrl(T0)).toContain('bbox=-76.5,45,-70.8,47.2');
    expect(aqhiUrl(T0)).toContain('forecast_datetime=2026-12-25T00:00:00Z');
    expect(aqhiUrl(T0 + 25 * MIN)).toContain('forecast_datetime=2026-12-25T01:00:00Z');
  });

  it('keeps the newest forecast per city and picks the city the user is in', () => {
    const raw = fx('aqhi-forecast.json') as { features: { properties: Record<string, unknown> }[] };
    const r = parseAqhi(raw)!;
    expect(r).toHaveLength(5);
    expect(airAt(r, OLD_PORT, T0)).toMatchObject({ value: 2 });
    expect(airAt(r, { lat: 45.4, lng: -71.89 }, T0)).toBeNull(); // Sherbrooke: no index published
    expect(airAt(r, OLD_PORT, T0 + 3 * 3600_000)).toBeNull();
    const mtl = raw.features.filter((f) => f.properties.location_id === 'EHHUN');
    const older = { ...mtl[0]!, properties: { ...mtl[0]!.properties, publication_datetime: '2026-12-20T11:00:00Z', aqhi: 9 } };
    expect(parseAqhi({ type: 'FeatureCollection', features: [older, ...mtl, older] })![0]!.value).toBe(2);
  });

  it('skips records without an index and caps the top of the scale', () => {
    const f = (fx('aqhi-forecast.json') as { features: { properties: Record<string, unknown> }[] }).features[0]!;
    const with_ = (aqhi: unknown) => parseAqhi({ type: 'FeatureCollection', features: [{ ...f, properties: { ...f.properties, aqhi } }] })!;
    expect(with_(undefined)).toEqual([]);
    expect(formatAqhi(with_(14)[0]!.value)).toBe('10+');
    expect(formatAqhi(10)).toBe('10');
    expect(parseAqhi({ error: 'x' })).toBeNull();
  });

  it('one request an hour, and an offline phone does not throw', async () => {
    const h = http(() => ({ body: fx('aqhi-forecast.json') }));
    const f = aqhiFeed(h.get);
    await Promise.all([f.refresh(T0), f.refresh(T0)]);
    await f.refresh(T0 + 30 * MIN);
    expect(h.urls).toHaveLength(1);
    const off = aqhiFeed(async () => Promise.reject(new Error('offline')));
    expect(await off.refresh(T0)).toBe(false);
    expect(off.health()).toMatchObject({ status: 'degraded', lastError: 'offline' });
    expect(AQHI.refreshMs).toBeGreaterThanOrEqual(3600_000);
  });
});

describe('BIXI stations', () => {
  const info = () => parseBixiInfo(fx('bixi-station-information.json'))!;

  it('joins the recorded files by station and sorts by distance', () => {
    const berri = info().find((s) => s.id === '15')!;
    const hits = nearestBixi(info(), parseBixiStatus(fx('bixi-station-status.json'))!.stations, berri);
    expect(hits).toHaveLength(4);
    expect(hits[0]).toMatchObject({ station: { name: 'Métro Berri-UQAM (St-Denis / de Maisonneuve)' }, status: { bikes: 4, ebikes: 0, docks: 11 }, distanceM: 0 });
    expect(nearestBixi(info(), parseBixiStatus(fx('bixi-station-status.json'))!.stations, QUEBEC_CITY)).toEqual([]);
  });

  it('a closed station is not listed, one that does not rent offers no bikes', () => {
    const s = (fx('bixi-station-status.json') as { data: { stations: Record<string, unknown>[] } }).data.stations[0]!;
    const st = (o: object) => parseBixiStatus({ last_updated: 1, data: { stations: [{ ...s, ...o }] } })!.stations;
    expect(st({ is_installed: 0 })).toEqual({});
    expect(st({ is_renting: 0, is_returning: 0 })).toEqual({});
    expect(st({ is_renting: false })['15']).toMatchObject({ bikes: 0, docks: 11 });
    expect(parseBixiStatus({ data: {} })).toBeNull();
  });

  it('counts are asked at most once a minute; a feed that stopped updating is a failure', async () => {
    let updated = T0;
    const h = http(() => ({ body: { ...(fx('bixi-station-status.json') as object), last_updated: updated / 1000 } }));
    const f = bixiStatusFeed(h.get);
    expect(await f.refresh(T0)).toBe(true);
    await f.refresh(T0 + 59_000);
    expect(h.urls).toHaveLength(1);
    updated = T0 + MIN;
    expect(await f.refresh(T0 + MIN)).toBe(true);
    expect(await f.refresh(T0 + 10 * MIN)).toBe(false);
    expect(f.health()).toMatchObject({ status: 'degraded', lastError: 'counts are not being updated' });
    expect(bixiFresh(f.snapshot()!.data, T0 + 5 * MIN)).toBe(true);
    expect(bixiFresh(f.snapshot()!.data, T0 + 10 * MIN)).toBe(false);
  });

  it('a clock moved back does not freeze a feed, and an old snapshot shape is ignored', async () => {
    const h = http(() => ({ body: fx('aqhi-forecast.json') }));
    const f = aqhiFeed(h.get);
    await f.refresh(T0 + 86_400_000);
    expect(await f.refresh(T0)).toBe(true);
    const g = aqhiFeed(h.get);
    g.restore({ at: T0 - MIN, data: {} as never }, T0);
    g.restore({ at: T0 + MIN, data: [] }, T0);
    expect(g.snapshot()).toBeNull();
  });
});

describe('which search opens a list', () => {
  it('whole words in three languages, only around Montréal', () => {
    for (const q of ['BIXI', ' vélo ', 'bike', 'велосипед', 'бикси']) expect(nearbyKind(q, OLD_PORT)).toBe('bixi');
    for (const q of ['snow removal', 'Snow-removal parking', 'Déneigement', 'neige', 'уборка снега', 'снег']) expect(nearbyKind(q, OLD_PORT)).toBe('snowLots');
    for (const q of ['', 'Snowdon', 'parking', 'bixi bar', 'rue des Neiges']) expect(nearbyKind(q, OLD_PORT)).toBeNull();
    expect(nearbyKind('bixi', QUEBEC_CITY)).toBeNull();
    expect(nearbyKind('bixi', null)).toBeNull();
  });
  it('the snow shortcut shows from November to April', () => {
    expect([0, 3, 4, 9, 10, 11].map((m) => snowSeason(new Date(2026, m, 15).getTime()))).toEqual([true, true, false, false, true, true]);
  });
});
