import { describe, expect, it } from 'vitest';
import { ExploredSet, cellKey, cellOf, cellsForFix, decodeCells, encodeCells, setFromEncoded } from './cells';
import { boundsWithin, exploredRects, padBounds, unexploredPolygon } from './mask';

const P = { lat: 48.8584, lng: 2.2945 }; // public landmark
const K = (lat: number, lng: number) => cellKey(cellOf(lat, lng));

describe('cells', () => {
  it('adds once and keeps sorted', () => {
    const s = new ExploredSet();
    expect(s.add(5)).toBe(true);
    expect(s.add(3)).toBe(true);
    expect(s.add(5)).toBe(false);
    expect(s.toArray()).toEqual([3, 5]);
    expect(s.version).toBe(2);
  });
  it('round-trips the packed encoding', () => {
    const keys = [0, 1, 2, 300, 524289, 1_000_000_000_000, 1_000_000_000_001];
    expect(decodeCells(encodeCells(keys))).toEqual(keys);
    expect(decodeCells(encodeCells([]))).toEqual([]);
  });
  it('rejects corrupt input', () => {
    expect(setFromEncoded('!!!!').size).toBe(0);
  });
  it('stays compact: 20k clustered cells under 100 KB', () => {
    const keys: number[] = [];
    const base = K(P.lat, P.lng);
    for (let i = 0; i < 20000; i++) keys.push(base + Math.floor(i / 140) * 524288 + (i % 140));
    expect(encodeCells(keys).length).toBeLessThan(100_000);
  });
  it('fills cells between two close fixes, ignores teleports and poor accuracy', () => {
    const a = { ...P, t: 0 };
    const b = { lat: P.lat, lng: P.lng + 0.004, t: 10_000 };
    expect(cellsForFix(a, b).length).toBeGreaterThan(3);
    expect(cellsForFix(a, { ...b, t: 600_000 })).toHaveLength(1);
    expect(cellsForFix(a, { lat: P.lat + 1, lng: P.lng, t: 10_000 })).toHaveLength(1);
    expect(cellsForFix(a, { ...b, accuracy: 500 })).toEqual([]);
  });
});

describe('mask', () => {
  const s = new ExploredSet();
  const c = cellOf(P.lat, P.lng);
  for (let dx = 0; dx < 3; dx++) for (let dy = 0; dy < 2; dy++) s.add(cellKey({ x: c.x + dx, y: c.y + dy }));
  s.add(cellKey({ x: c.x + 10, y: c.y }));
  const view = { north: P.lat + 0.01, south: P.lat - 0.01, east: P.lng + 0.02, west: P.lng - 0.01 };
  it('merges a 3x2 block into one rectangle', () => {
    const { rects } = exploredRects(s, view);
    expect(rects).toHaveLength(2);
    expect(rects.find((r) => r.x1 - r.x0 === 2)).toMatchObject({ y0: c.y, y1: c.y + 1 });
  });
  it('builds an outer ring with one hole per rectangle, holes inside the outer', () => {
    const { polygon, bounds, holes } = unexploredPolygon(s, view);
    expect(holes).toBe(2);
    expect(polygon.coordinates).toHaveLength(3);
    expect(boundsWithin(view, bounds)).toBe(true);
    const lngs = polygon.coordinates[0]!.map((p: number[]) => p[0]!);
    const hole = polygon.coordinates[1]!;
    expect(hole.every((p: number[]) => p[0]! > Math.min(...lngs) && p[0]! < Math.max(...lngs))).toBe(true);
  });
  it('empty set gives no holes; far-away cells are excluded', () => {
    expect(unexploredPolygon(new ExploredSet(), view).holes).toBe(0);
    const far = new ExploredSet();
    far.add(K(P.lat + 1, P.lng));
    expect(unexploredPolygon(far, view).holes).toBe(0);
  });
  it('pads bounds', () => {
    const p = padBounds(view, 0.5);
    expect(boundsWithin(view, p)).toBe(true);
    expect(boundsWithin(p, view)).toBe(false);
  });
});
