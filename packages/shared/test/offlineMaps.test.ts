import { describe, expect, it } from 'vitest';
import type { BBox, LatLng } from '../src/geo';
import {
  boundsToBox,
  boxToBounds,
  calibrationRatio,
  checkAdd,
  corridorBoxes,
  DEFAULT_OFFLINE_POLICY,
  downloadAllowed,
  estimateRegion,
  indexZooms,
  nextDownload,
  OFFLINE_MAPS,
  packCells,
  packName,
  parsePackName,
  stalePacks,
  tileCount,
  temporaryToDrop,
  tileRange,
  tilesBox,
  type OfflineRegion,
} from '../src/offline';

// Public landmarks only.
const MOUNT_ROYAL: BBox = { south: 45.49, west: -73.61, north: 45.52, east: -73.57 };
const OLD_QUEBEC: BBox = { south: 46.80, west: -71.22, north: 46.82, east: -71.19 };
const MONTREAL_CITY_HALL: LatLng = { lat: 45.5089, lng: -73.5542 };
const QUEBEC_PARLIAMENT: LatLng = { lat: 46.8086, lng: -71.2138 };

const region = (id: string, boxes: BBox[], o: Partial<OfflineRegion> = {}): OfflineRegion => ({
  id,
  name: id,
  kind: 'area',
  boxes,
  createdAt: 0,
  completedAt: null,
  gen: 0,
  estBytes: 10e6,
  bytes: 0,
  ...o,
});

describe('tile math', () => {
  it('maps Mount Royal to the expected z11 tile', () => {
    const r = tileRange(MOUNT_ROYAL, 11);
    expect(r.x0).toBe(605);
    expect(r.y0).toBeGreaterThanOrEqual(732);
    expect(r.y1).toBeLessThanOrEqual(733);
  });

  it('a tile-aligned box pulls exactly its tiles, not the neighbours', () => {
    const b = tilesBox(11, 605, 606, 732, 732);
    expect(tileCount(b, 11)).toBe(2);
    expect(tileCount(b, 14)).toBe(2 * 8 * 8);
  });

  it('the 6–14 zoom range touches the 6 and 11 pack schemes only', () => {
    expect(indexZooms(6, 14)).toEqual([6, 11]);
    expect(indexZooms(0, 16)).toEqual([0, 6, 11, 12]);
  });

  it('round-trips Mapbox bounds', () => {
    const b = boundsToBox([-73.57, 45.52], [-73.61, 45.49]);
    expect(b).toEqual(MOUNT_ROYAL);
    expect(boxToBounds(b)).toEqual([
      [-73.57, 45.52],
      [-73.61, 45.49],
    ]);
  });
});

describe('size estimate and caps', () => {
  it('a city-park area is a few packs and a few tens of MB with the style', () => {
    const e = estimateRegion([MOUNT_ROYAL]);
    expect(packCells([MOUNT_ROYAL]).size).toBeLessThanOrEqual(4);
    expect(e.packs).toBe(packCells([MOUNT_ROYAL]).size * OFFLINE_MAPS.tilesetsPerCell);
    expect(e.bytes).toBeGreaterThan(OFFLINE_MAPS.styleBytes);
    expect(e.bytes).toBeLessThan(60e6);
  });

  it('cells another region already stores cost nothing', () => {
    const first = region('a', [MOUNT_ROYAL]);
    expect(estimateRegion([MOUNT_ROYAL], [first]).bytes).toBe(0);
  });

  it('calibration scales by the median measured/estimated ratio, clamped', () => {
    expect(calibrationRatio([])).toBe(1);
    expect(calibrationRatio([region('a', [], { completedAt: 1, estBytes: 100, bytes: 50 }), region('b', [], { completedAt: 1, estBytes: 100, bytes: 70 })])).toBeCloseTo(0.6);
    expect(calibrationRatio([region('a', [], { completedAt: 1, estBytes: 100, bytes: 10_000 })])).toBe(OFFLINE_MAPS.calibrationRange[1]);
  });

  it('refuses past the region count', () => {
    const many = Array.from({ length: OFFLINE_MAPS.maxRegions }, (_, i) => region(`r${i}`, [MOUNT_ROYAL], { completedAt: 1, bytes: 1 }));
    expect(checkAdd(many, [OLD_QUEBEC], DEFAULT_OFFLINE_POLICY)).toMatchObject({ ok: false, reason: 'count' });
  });

  it('refuses a box over the Mapbox pack budget (whole province)', () => {
    const quebec: BBox = { south: 45, west: -79.5, north: 52, east: -64 };
    expect(checkAdd([], [quebec], { ...DEFAULT_OFFLINE_POLICY, storageMB: 1e9 })).toMatchObject({ ok: false, reason: 'packs' });
  });

  it('refuses past the storage cap, counting measured sizes of finished regions', () => {
    const big = region('a', [OLD_QUEBEC], { completedAt: 1, bytes: 995e6 });
    expect(checkAdd([big], [MOUNT_ROYAL], DEFAULT_OFFLINE_POLICY)).toMatchObject({ ok: false, reason: 'storage' });
    expect(checkAdd([big], [MOUNT_ROYAL], { ...DEFAULT_OFFLINE_POLICY, storageMB: 2000 }).ok).toBe(true);
  });

  it('refuses an empty region', () => {
    expect(checkAdd([], [], DEFAULT_OFFLINE_POLICY)).toMatchObject({ ok: false, reason: 'empty' });
  });
});

describe('route corridor', () => {
  const line = [MONTREAL_CITY_HALL, { lat: 46.0, lng: -72.9 }, QUEBEC_PARLIAMENT];

  it('covers every point of the route within a few boxes', () => {
    const boxes = corridorBoxes(line);
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.length).toBeLessThanOrEqual(OFFLINE_MAPS.maxCorridorBoxes);
    for (let i = 0; i < 50; i++) {
      const f = i / 49;
      const seg = f < 0.5 ? 0 : 1;
      const g = f < 0.5 ? f * 2 : (f - 0.5) * 2;
      const p = { lat: line[seg]!.lat + (line[seg + 1]!.lat - line[seg]!.lat) * g, lng: line[seg]!.lng + (line[seg + 1]!.lng - line[seg]!.lng) * g };
      expect(boxes.some((b) => p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east)).toBe(true);
    }
  });

  it('is far cheaper than the bounding box of the route and fits the pack budget', () => {
    const boxes = corridorBoxes(line);
    const bbox: BBox = { south: 45.5, west: -73.56, north: 46.81, east: -71.21 };
    expect(packCells(boxes).size).toBeLessThan(packCells([bbox]).size);
    expect(checkAdd([], boxes, DEFAULT_OFFLINE_POLICY).ok).toBe(true);
  });

  it('coarsens instead of exceeding the box limit', () => {
    expect(corridorBoxes(line, 3000, 2).length).toBeLessThanOrEqual(2);
  });

  it('is empty for no line', () => {
    expect(corridorBoxes([])).toEqual([]);
  });
});

describe('download policy', () => {
  const home = { online: true, wifi: true, charging: true };

  it('needs Wi-Fi always, and the charger by default', () => {
    expect(downloadAllowed(home, DEFAULT_OFFLINE_POLICY)).toBe(true);
    expect(downloadAllowed({ ...home, wifi: false }, DEFAULT_OFFLINE_POLICY, true)).toBe(false);
    expect(downloadAllowed({ ...home, charging: false }, DEFAULT_OFFLINE_POLICY)).toBe(false);
    expect(downloadAllowed({ ...home, charging: false }, DEFAULT_OFFLINE_POLICY, true)).toBe(true);
    expect(downloadAllowed({ ...home, charging: false }, { chargingOnly: false })).toBe(true);
    expect(downloadAllowed({ ...home, online: false }, DEFAULT_OFFLINE_POLICY)).toBe(false);
  });

  it('downloads new regions first, then refreshes stale ones after 30 days', () => {
    const now = 100 * 86_400_000;
    const fresh = region('fresh', [], { completedAt: now - 86_400_000 });
    const stale = region('stale', [], { completedAt: now - 40 * 86_400_000 });
    const added = region('new', [], { createdAt: now - 1 });
    expect(nextDownload([fresh, stale, added], home, DEFAULT_OFFLINE_POLICY, now)?.id).toBe('new');
    expect(nextDownload([fresh, stale], home, DEFAULT_OFFLINE_POLICY, now)?.id).toBe('stale');
    expect(nextDownload([fresh], home, DEFAULT_OFFLINE_POLICY, now)).toBeNull();
    expect(nextDownload([added], { ...home, charging: false }, DEFAULT_OFFLINE_POLICY, now)).toBeNull();
    expect(nextDownload([{ ...added, now: true }], { ...home, charging: false }, DEFAULT_OFFLINE_POLICY, now)?.id).toBe('new');
    // "Download now" on a fresh region refreshes it without waiting for the charger.
    expect(nextDownload([{ ...fresh, now: true }], { ...home, charging: false }, DEFAULT_OFFLINE_POLICY, now)?.id).toBe('fresh');
  });
});

describe('pack names', () => {
  it('round-trips and finds stale generations', () => {
    expect(parsePackName(packName('r-ab.c', 3, 1))).toEqual({ id: 'r-ab.c', gen: 3, box: 1 });
    expect(parsePackName('someone-elses')).toBeNull();
    const regions = [region('a', [], { gen: 2, completedAt: 1 }), region('b', [], { gen: 0 })];
    const names = ['a.1.0', 'a.2.0', 'a.3.0', 'b.0.0', 'b.1.0', 'gone.1.0', 'foreign'];
    expect(stalePacks(names, regions, { id: 'a', gen: 3 })).toEqual(['a.1.0', 'b.0.0', 'b.1.0', 'gone.1.0']);
  });
});

describe('temporaryToDrop', () => {
  const box = (south: number, west: number) => ({ south, west, north: south + 0.1, east: west + 0.1 });
  const region = (id: string, b: ReturnType<typeof box>, extra: Partial<OfflineRegion> = {}): OfflineRegion =>
    ({ id, name: id, kind: 'route', boxes: [b], createdAt: 1_000, completedAt: null, gen: 0, estBytes: 0, bytes: 0, now: false, temporary: true, ...extra }) as OfflineRegion;
  it('drops only the temporary corridors the drive went through, plus stale ones', () => {
    const regions = [
      region('driven', box(45.5, -73.6)),
      region('laterTrip', box(46.8, -71.3)),
      region('kept', box(45.5, -73.6), { temporary: undefined }),
      region('stale', box(40, -80), { createdAt: 0 }),
    ];
    const driven = [{ lat: 45.55, lng: -73.55 }];
    expect(temporaryToDrop(regions, driven, 1_000 + 3600_000)).toEqual(['driven']);
    expect(temporaryToDrop(regions, driven, 8 * 24 * 3600_000).sort()).toEqual(['driven', 'laterTrip', 'stale']);
  });
});
