import { describe, expect, it } from 'vitest';
import { POSTCARD, buildPostcard, samplePostcardAt, simplifyKeep, topSong, trailAt, type PostcardFix, type PostcardInput } from '../src/trips';

// Public landmarks only: a drive west along the Champs-Élysées axis towards La Défense.
const T0 = 1_700_000_000_000;
const line = (n: number, from: { lat: number; lng: number }, dLng: number, dtMs: number, wobble = 0): PostcardFix[] =>
  Array.from({ length: n }, (_, i) => ({ t: T0 + i * dtMs, lat: from.lat + (i % 2 ? wobble : 0), lng: from.lng + i * dLng }));

const me = { id: 'me', name: 'You', rideId: 'hatch', avatarId: 'a1' };
const base = (over: Partial<PostcardInput> = {}): PostcardInput => ({
  trip: { startedAt: T0, endedAt: T0 + 599 * 2000, distanceM: 4321.4, durationS: 1198.2, points: line(600, { lat: 48.8738, lng: 2.295 }, -0.0001, 2000, 0.00002) },
  me,
  crew: [],
  title: 'Arc → Défense',
  ...over,
});

describe('postcard scene', () => {
  it('simplifies the route to ≤ 120 points and keeps times', () => {
    const s = buildPostcard(base())!;
    expect(s.route.length).toBeLessThanOrEqual(POSTCARD.routePts);
    expect(s.tracks[0]!.samples.length).toBeLessThanOrEqual(POSTCARD.routePts);
    expect(s.tracks[0]!.samples[0]![0]).toBe(0);
    expect(s.tracks[0]!.samples.at(-1)![0]).toBe(1);
    expect(s.durationMs).toBe(10_000);
    expect(s.stats).toEqual({ distM: 4321, durS: 1198 });
    const kept = simplifyKeep(base().trip.points, 10);
    expect(kept.every((p) => typeof p.t === 'number')).toBe(true);
  });

  it('bounds hold every sample at any orbit heading (circle inside the square)', () => {
    const s = buildPostcard(base())!;
    const c = { lat: (s.bounds.north + s.bounds.south) / 2, lng: (s.bounds.east + s.bounds.west) / 2 };
    const halfM = ((s.bounds.north - s.bounds.south) / 2) * 111_320;
    const halfEW = ((s.bounds.east - s.bounds.west) / 2) * 111_320 * Math.cos((c.lat * Math.PI) / 180);
    expect(Math.abs(halfM - halfEW)).toBeLessThan(1);
    for (const tr of s.tracks)
      for (const x of tr.samples) {
        const dy = (x[1] - c.lat) * 111_320;
        const dx = (x[2] - c.lng) * 111_320 * Math.cos((c.lat * Math.PI) / 180);
        expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(halfM);
      }
  });

  it('is deterministic', () => {
    expect(JSON.stringify(buildPostcard(base()))).toBe(JSON.stringify(buildPostcard(base())));
  });

  it('includes only crewmates who were near me, me first then by id', () => {
    const along = line(600, { lat: 48.8741, lng: 2.295 }, -0.0001, 2000);
    const far = line(600, { lat: 48.85, lng: 2.35 }, -0.0001, 2000);
    const s = buildPostcard(
      base({
        crew: [
          { id: 'zed', name: 'Z', rideId: 'van', avatarId: 'a3', fixes: along },
          { id: 'far', name: 'F', rideId: 'van', avatarId: 'a4', fixes: far },
          { id: 'amy', name: 'A', rideId: 'moto', avatarId: 'a2', fixes: along },
          { id: 'me', name: 'dup', rideId: 'x', avatarId: 'x', fixes: along },
        ],
      }),
    )!;
    expect(s.tracks.map((t) => t.id)).toEqual(['me', 'amy', 'zed']);
    expect(s.tracks[1]!.samples.length).toBeLessThanOrEqual(POSTCARD.crewPts);
    // Positions are used as received (no snapping to my route).
    expect(s.tracks[1]!.samples[0]![1]).toBeCloseTo(48.8741, 6);
  });

  it('returns null without a drawable drive', () => {
    expect(buildPostcard(base({ trip: { startedAt: T0, endedAt: T0, distanceM: 0, durationS: 0, points: [{ t: T0, lat: 48.87, lng: 2.29 }] } }))).toBeNull();
  });

  it('samples cars, hides late joiners, parks finished ones and orbits the camera', () => {
    const late = line(300, { lat: 48.8738, lng: 2.295 - 300 * 0.0001 }, -0.0001, 2000).map((p) => ({ ...p, t: p.t + 300 * 2000 }));
    const s = buildPostcard(base({ crew: [{ id: 'b', name: 'B', rideId: 'van', avatarId: 'a', fixes: late }] }))!;
    const start = samplePostcardAt(s, 0);
    expect(start.cars.find((c) => c.id === 'me')!.visible).toBe(true);
    expect(start.cars.find((c) => c.id === 'b')!.visible).toBe(false);
    expect(start.cameraBearing).toBeCloseTo(s.orbitStart, 5);
    const mid = samplePostcardAt(s, 0.25);
    const mePose = mid.cars.find((c) => c.id === 'me')!;
    expect(mePose.lng).toBeLessThan(2.295);
    expect(mePose.lng).toBeGreaterThan(2.295 - 600 * 0.0001);
    // Heading west.
    expect(Math.abs(mePose.bearing - 270)).toBeLessThan(15);
    const end = samplePostcardAt(s, 2);
    expect(end.cars.every((c) => c.visible)).toBe(true);
    expect(end.cameraBearing).toBeCloseTo((s.orbitStart + POSTCARD.orbitDeg) % 360, 5);
    expect(samplePostcardAt(s, Number.NaN).cars[0]!.lat).toBe(start.cars[0]!.lat);
  });

  it('draws a short trail behind the car', () => {
    const s = buildPostcard(base())!;
    const tr = trailAt(s.tracks[0]!.samples, 0.5);
    expect(tr.length).toBeGreaterThanOrEqual(2);
    const pose = samplePostcardAt(s, 0.5).cars[0]!;
    expect(tr.at(-1)).toEqual([pose.lng, pose.lat]);
    expect(trailAt(s.tracks[0]!.samples, 0)).toEqual([]);
  });

  it('picks the most queued song in the drive window', () => {
    const songs = [
      { title: 'Song A', artist: 'X', at: T0 + 1000 },
      { title: 'song a ', artist: 'x', at: T0 + 5000 },
      { title: 'Song B', at: T0 + 500 },
      { title: 'Song C', at: T0 - 60 * 60_000 },
      { title: 'Song C', at: T0 - 60 * 60_000 },
      { title: 'Song C', at: T0 - 60 * 60_000 },
    ];
    expect(topSong(songs, T0, T0 + 10_000)).toBe('Song A · X');
    expect(topSong([{ title: 'B', at: T0 + 2 }, { title: 'A', at: T0 + 1 }], T0, T0 + 10)).toBe('A');
    expect(topSong([], T0, T0 + 10)).toBeUndefined();
    expect(buildPostcard(base({ songs }))!.stats.topTrack).toBe('Song A · X');
  });
});
