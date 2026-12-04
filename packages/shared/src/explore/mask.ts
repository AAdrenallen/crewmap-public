import { CELL_DEG, ExploredSet, X_SPAN, cellLat, cellLng, cellOf, type Cell } from './cells';

/** GeoJSON Polygon (shared has no DOM/geojson lib types). */
export interface PolygonGeometry {
  type: 'Polygon';
  coordinates: number[][][];
}
export interface Bounds {
  north: number;
  south: number;
  east: number;
  west: number;
}
export interface CellRect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Hole cap per viewport: keeps the polygon and the `within` filter cheap. Nearest to the centre win. */
export const MAX_RECTS = 400;

/** Grow bounds by a fraction of their size on each side. */
export function padBounds(b: Bounds, f: number): Bounds {
  const h = (b.north - b.south) * f;
  const w = (b.east - b.west) * f;
  return { north: b.north + h, south: b.south - h, east: b.east + w, west: b.west - w };
}
export const boundsWithin = (inner: Bounds, outer: Bounds): boolean =>
  inner.north <= outer.north && inner.south >= outer.south && inner.east <= outer.east && inner.west >= outer.west;

/** Explored cells inside the bounds, merged into rectangles: row runs, then equal runs of adjacent rows stacked. */
export function exploredRects(set: ExploredSet, b: Bounds): { rects: CellRect[]; area: Required<CellRect> } {
  const lo: Cell = cellOf(b.south, b.west);
  const hi: Cell = cellOf(b.north, b.east);
  const rects: CellRect[] = [];
  let open = new Map<string, CellRect>();
  for (let y = lo.y; y <= hi.y; y++) {
    const keys = set.range(y * X_SPAN + lo.x, y * X_SPAN + hi.x);
    const next = new Map<string, CellRect>();
    let i = 0;
    while (i < keys.length) {
      let j = i;
      while (j + 1 < keys.length && keys[j + 1] === keys[j]! + 1) j++;
      const x0 = keys[i]! - y * X_SPAN;
      const x1 = keys[j]! - y * X_SPAN;
      const id = `${x0}:${x1}`;
      const r = open.get(id);
      if (r) {
        r.y1 = y;
        next.set(id, r);
      } else {
        const nr = { x0, x1, y0: y, y1: y };
        rects.push(nr);
        next.set(id, nr);
      }
      i = j + 1;
    }
    open = next;
  }
  return { rects, area: { x0: lo.x, x1: hi.x, y0: lo.y, y1: hi.y } };
}

const ring = (x0: number, y0: number, x1: number, y1: number, cw: boolean): number[][] => {
  const w = cellLng(x0);
  const e = cellLng(x1 + 1);
  const s = cellLat(y0);
  const n = cellLat(y1 + 1);
  // Clockwise (holes): SW, NW, NE, SE. Counter-clockwise (outer): SW, SE, NE, NW.
  const pts = cw
    ? [[w, s], [w, n], [e, n], [e, s]]
    : [[w, s], [e, s], [e, n], [w, n]];
  return [...pts, pts[0]!];
};

/** "World minus explored": cell-aligned outer ring around the (padded) viewport, explored rectangles as holes. */
export function unexploredPolygon(set: ExploredSet, b: Bounds): { polygon: PolygonGeometry; bounds: Bounds; holes: number } {
  const { rects, area } = exploredRects(set, b);
  let use = rects;
  if (use.length > MAX_RECTS) {
    const cx = (area.x0 + area.x1) / 2;
    const cy = (area.y0 + area.y1) / 2;
    const d = (r: CellRect) => Math.hypot((r.x0 + r.x1) / 2 - cx, (r.y0 + r.y1) / 2 - cy);
    use = use.slice().sort((p, q) => d(p) - d(q)).slice(0, MAX_RECTS);
  }
  // Outer ring one cell past the area so holes never touch it.
  const outer = ring(area.x0 - 1, area.y0 - 1, area.x1 + 1, area.y1 + 1, false);
  const polygon: PolygonGeometry = {
    type: 'Polygon',
    coordinates: [outer, ...use.map((r) => ring(r.x0, r.y0, r.x1, r.y1, true))],
  };
  return {
    polygon,
    bounds: {
      south: cellLat(area.y0 - 1) + 0,
      north: cellLat(area.y1 + 2),
      west: cellLng(area.x0 - 1),
      east: cellLng(area.x1 + 2),
    },
    holes: use.length,
  };
}

export { CELL_DEG };
