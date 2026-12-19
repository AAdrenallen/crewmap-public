import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { homeAt, LINK_BOOST as L, linkPlan, type LinkInput } from '../src/location/linkBoost';

// Public landmark (Montreal City Hall), never a real home.
const home = { lat: 45.50878, lng: -73.55409, type: 'home', radiusM: 80 };
const north = (m: number) => home.lat + m / 111_320;
const now = 1_800_000_000_000;

const base = (o: Partial<LinkInput> = {}): LinkInput => ({
  homeBoost: true,
  groupHub: true,
  wifi: true,
  me: { lat: home.lat, lng: home.lng, acc: 10 },
  friends: [
    { id: 'house', lat: north(30), lng: home.lng, acc: 15, freshAt: now - 10 * 60_000 },
    { id: 'away', lat: north(5000), lng: home.lng, acc: 15, freshAt: now - 60_000 },
  ],
  places: [home],
  now,
  lastBulkAt: 0,
  ...o,
});

describe('D135 link plan', () => {
  it('home on Wi-Fi: housemates warm, bulk catch-up due, strangers to the home left out', () => {
    const p = linkPlan(base());
    expect(p.homeWifi).toBe(true);
    expect(p.warm).toEqual(['house']);
    expect(p.bulk).toBe(true);
    expect(linkPlan(base({ lastBulkAt: now - L.bulkGapMs + 1 })).bulk).toBe(false);
  });

  it('only a place flagged home counts', () => {
    expect(homeAt({ lat: home.lat, lng: home.lng }, [{ ...home, type: 'work' }])).toBeNull();
    expect(linkPlan(base({ places: [{ ...home, type: 'gym' }] })).homeWifi).toBe(false);
  });

  it('property: off home Wi-Fi (cellular, away, or the setting off) there are never warm links or bulk syncs', () => {
    fc.assert(
      fc.property(
        fc.record({ wifi: fc.boolean(), boost: fc.boolean(), away: fc.integer({ min: 0, max: 20_000 }), fresh: fc.integer({ min: 0, max: 3_600_000 }), last: fc.nat() }),
        (r) => {
          const i = base({ wifi: r.wifi, homeBoost: r.boost, me: { lat: north(r.away), lng: home.lng, acc: 10 }, lastBulkAt: r.last });
          const p = linkPlan(i);
          if (!r.wifi || !r.boost || r.away > home.radiusM + 100) {
            expect(p.homeWifi).toBe(false);
            expect(p.warm).toEqual([]);
            expect(p.bulk).toBe(false);
          }
        },
      ),
    );
  });

  it('near: fresh precise crewmates within metres, only with the group hub on; works on cellular (a car)', () => {
    const car = base({
      wifi: false,
      places: [],
      me: { lat: 45.6, lng: -73.7, acc: 8 },
      friends: [
        { id: 'seat', lat: 45.6 + 20 / 111_320, lng: -73.7, acc: 10, freshAt: now - 5_000 },
        { id: 'stale', lat: 45.6, lng: -73.7, acc: 10, freshAt: now - L.nearFreshMs - 1 },
        { id: 'vague', lat: 45.6, lng: -73.7, acc: L.nearAccM + 1, freshAt: now },
        { id: 'far', lat: 45.7, lng: -73.7, acc: 5, freshAt: now },
      ],
    });
    expect(linkPlan(car).near).toEqual(['seat']);
    expect(linkPlan(car).warm).toEqual([]);
    expect(linkPlan({ ...car, groupHub: false }).near).toEqual([]);
    expect(linkPlan({ ...car, me: { lat: 45.6, lng: -73.7, acc: 200 } }).near).toEqual([]);
  });
});
