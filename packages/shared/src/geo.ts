export interface LatLng {
  lat: number;
  lng: number;
}

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;

export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(Math.max(0, s))));
}

/** Initial bearing a→b in degrees [0, 360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const Δλ = (b.lng - a.lng) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return normalizeDeg(Math.atan2(y, x) / RAD);
}

export function normalizeDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

/** Smallest signed difference b − a in degrees, in (−180, 180]. */
export function angleDiffDeg(a: number, b: number): number {
  let d = normalizeDeg(b) - normalizeDeg(a);
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

export function destination(from: LatLng, bearing: number, distanceM: number): LatLng {
  const δ = distanceM / EARTH_RADIUS_M;
  const θ = bearing * RAD;
  const φ1 = from.lat * RAD;
  const λ1 = from.lng * RAD;
  const sinPhi2 = Math.max(-1, Math.min(1, Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ)));
  const φ2 = Math.asin(sinPhi2);
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * sinPhi2);
  const degLng = ((((λ2 / RAD + 180) % 360) + 360) % 360) - 180;
  return { lat: φ2 / RAD, lng: degLng === 180 ? -180 : degLng };
}

/** Local equirectangular projection around `origin`, metres. Accurate to <0.1% for spans < 50 km. */
export function toLocalXY(origin: LatLng, p: LatLng): { x: number; y: number } {
  const x = (p.lng - origin.lng) * RAD * EARTH_RADIUS_M * Math.cos(origin.lat * RAD);
  const y = (p.lat - origin.lat) * RAD * EARTH_RADIUS_M;
  return { x, y };
}

export interface SegmentProjection {
  /** Closest point on the segment. */
  point: LatLng;
  /** 0..1 along the segment. */
  t: number;
  distanceM: number;
}

export function projectOnSegment(p: LatLng, a: LatLng, b: LatLng): SegmentProjection {
  const bx = toLocalXY(a, b);
  const px = toLocalXY(a, p);
  const len2 = bx.x * bx.x + bx.y * bx.y;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px.x * bx.x + px.y * bx.y) / len2));
  const point = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
  return { point, t, distanceM: haversineM(p, point) };
}

export interface PolylineProjection {
  point: LatLng;
  segmentIndex: number;
  t: number;
  distanceM: number;
  /** Distance from the polyline start to the projected point. */
  alongM: number;
}

/** Cumulative distances: cum[i] = distance from line[0] to line[i]. */
export function cumulativeDistances(line: LatLng[]): number[] {
  const cum = new Array<number>(line.length);
  let acc = 0;
  for (let i = 0; i < line.length; i++) {
    if (i > 0) acc += haversineM(line[i - 1]!, line[i]!);
    cum[i] = acc;
  }
  return cum;
}

/**
 * Project p onto the polyline. `fromIndex`/`toIndex` restrict the search window (used by route progress to
 * avoid snapping to a parallel part of the route further ahead).
 */
export function projectOnPolyline(
  p: LatLng,
  line: LatLng[],
  cum: number[] = cumulativeDistances(line),
  fromIndex = 0,
  toIndex = line.length - 1,
): PolylineProjection {
  if (line.length === 0) throw new Error('empty polyline');
  if (line.length === 1) {
    return { point: line[0]!, segmentIndex: 0, t: 0, distanceM: haversineM(p, line[0]!), alongM: 0 };
  }
  const lo = Math.max(0, Math.min(fromIndex, line.length - 2));
  const hi = Math.max(lo + 1, Math.min(toIndex, line.length - 1));
  const cosLat = Math.cos(p.lat * RAD);
  let bestDist2 = Infinity;
  let bestI = lo;
  let bestT = 0;
  for (let i = lo; i < hi; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const bx = (b.lng - a.lng) * cosLat;
    const by = b.lat - a.lat;
    const px = (p.lng - a.lng) * cosLat;
    const py = p.lat - a.lat;
    const len2 = bx * bx + by * by;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
    // Compute endpoint deltas directly at t=0/t=1 so shared vertices get bit-identical distances across adjacent segments.
    const dx = t === 0 ? px : t === 1 ? (p.lng - b.lng) * cosLat : px - bx * t;
    const dy = t === 0 ? py : t === 1 ? p.lat - b.lat : py - by * t;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestI = i;
      bestT = t;
    }
  }
  const a = line[bestI]!;
  const b = line[bestI + 1]!;
  const point = bestT === 0 ? a : bestT === 1 ? b : { lat: a.lat + (b.lat - a.lat) * bestT, lng: a.lng + (b.lng - a.lng) * bestT };
  const segLen = cum[bestI + 1]! - cum[bestI]!;
  return { point, segmentIndex: bestI, t: bestT, distanceM: haversineM(p, point), alongM: cum[bestI]! + segLen * bestT };
}

/** Point at a given distance along the polyline. */
export function pointAlong(line: LatLng[], cum: number[], alongM: number): LatLng {
  if (line.length === 0) throw new Error('empty polyline');
  if (alongM <= 0) return line[0]!;
  const total = cum[cum.length - 1]!;
  if (alongM >= total) return line[line.length - 1]!;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! <= alongM) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi]! - cum[lo]!;
  const t = seg === 0 ? 0 : (alongM - cum[lo]!) / seg;
  const a = line[lo]!;
  const b = line[hi]!;
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/** Sub-polyline between two along-distances. */
export function slicePolyline(line: LatLng[], cum: number[], startM: number, endM: number): LatLng[] {
  const out: LatLng[] = [pointAlong(line, cum, startM)];
  // Binary-search the first vertex past startM: called per fix on long routes, so no full scan.
  let lo = 0;
  let hi = cum.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! > startM) hi = mid;
    else lo = mid + 1;
  }
  for (let i = lo; i < line.length && cum[i]! < endM; i++) out.push(line[i]!);
  out.push(pointAlong(line, cum, endM));
  return out;
}

/** Spatial index over a polyline: consecutive segment runs with their bboxes padded by `padM`. */
export interface PolylineChunks {
  padM: number;
  chunks: { lo: number; hi: number; box: BBox }[];
}

/** Segments per chunk: small enough to prune most of a long route, large enough to keep the index tiny. */
const CHUNK_SEGMENTS = 32;

export function polylineChunks(line: LatLng[], padM: number): PolylineChunks {
  const chunks: PolylineChunks['chunks'] = [];
  const pad = Math.max(0, padM + 50);
  for (let lo = 0; lo < line.length - 1; lo += CHUNK_SEGMENTS) {
    const hi = Math.min(line.length - 1, lo + CHUNK_SEGMENTS);
    let south = Infinity;
    let west = Infinity;
    let north = -Infinity;
    let east = -Infinity;
    for (let i = lo; i <= hi; i++) {
      const p = line[i]!;
      if (p.lat < south) south = p.lat;
      if (p.lat > north) north = p.lat;
      if (p.lng < west) west = p.lng;
      if (p.lng > east) east = p.lng;
    }
    const dLat = pad / (EARTH_RADIUS_M * RAD);
    const cosMid = Math.max(1e-6, Math.cos(((south + north) / 2) * RAD));
    const dLng = pad / (EARTH_RADIUS_M * RAD * cosMid);
    chunks.push({ lo, hi, box: { south: south - dLat, west: west - dLng, north: north + dLat, east: east + dLng } });
  }
  return { padM, chunks };
}

/**
 * Same result as `projectOnPolyline` whenever the nearest point is within `idx.padM` (null otherwise), but only
 * projects onto the chunks whose padded bbox contains `p`.
 */
export function projectNearPolyline(p: LatLng, line: LatLng[], cum: number[], idx: PolylineChunks): PolylineProjection | null {
  let best: PolylineProjection | null = null;
  for (const c of idx.chunks) {
    if (!bboxContains(c.box, p)) continue;
    const pr = projectOnPolyline(p, line, cum, c.lo, c.hi);
    if (!best || pr.distanceM < best.distanceM) best = pr;
  }
  return best && best.distanceM <= idx.padM ? best : null;
}

export function bboxOf(points: LatLng[], padM = 0): BBox {
  if (points.length === 0) throw new Error('bboxOf: no points');
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const p of points) {
    south = Math.min(south, p.lat);
    north = Math.max(north, p.lat);
    west = Math.min(west, p.lng);
    east = Math.max(east, p.lng);
  }
  if (padM > 0) {
    const dLat = padM / (EARTH_RADIUS_M * RAD);
    const cosMid = Math.max(1e-6, Math.cos(((south + north) / 2) * RAD));
    const dLng = padM / (EARTH_RADIUS_M * RAD * cosMid);
    south -= dLat;
    north += dLat;
    west -= dLng;
    east += dLng;
  }
  return { south, west, north, east };
}

export function bboxContains(b: BBox, p: LatLng): boolean {
  return p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east;
}

/** Decode a Google/Mapbox encoded polyline (precision 5 or 6). */
export function decodePolyline(str: string, precision = 6): LatLng[] {
  const factor = 10 ** precision;
  const out: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < str.length) {
    let truncated = false;
    for (const which of [0, 1] as const) {
      let result = 0;
      let shift = 0;
      while (true) {
        if (index >= str.length) {
          truncated = true;
          break;
        }
        const byte = str.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
        if (byte < 0x20) break;
      }
      if (truncated) break;
      const delta = result & 1 ? ~(result >>> 1) : result >>> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    if (truncated) break;
    out.push({ lat: lat / factor, lng: lng / factor });
  }
  return out;
}

export function encodePolyline(points: LatLng[], precision = 6): string {
  const factor = 10 ** precision;
  let out = '';
  let pLat = 0;
  let pLng = 0;
  const enc = (v: number) => {
    let s = (v < 0 ? ~(v << 1) : v << 1) >>> 0;
    let r = '';
    while (s >= 0x20) {
      r += String.fromCharCode((0x20 | (s & 0x1f)) + 63);
      s >>>= 5;
    }
    return r + String.fromCharCode(s + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * factor);
    const lng = Math.round(p.lng * factor);
    out += enc(lat - pLat) + enc(lng - pLng);
    pLat = lat;
    pLng = lng;
  }
  return out;
}

/** Round a coordinate to a grid of `cellM` metres — used for "approximate" sharing. */
export function coarsen(p: LatLng, cellM: number): LatLng {
  const safeLat = Number.isFinite(p.lat) ? Math.max(-90, Math.min(90, p.lat)) : 0;
  const normLng = Number.isFinite(p.lng) ? ((((p.lng + 180) % 360) + 360) % 360) - 180 : 0;
  const safeLng = normLng === 180 ? -180 : normLng;
  if (!Number.isFinite(cellM) || cellM <= 0) return { lat: safeLat, lng: safeLng };
  const dLat = cellM / (EARTH_RADIUS_M * RAD);
  const rawLat = Math.floor(safeLat / dLat) * dLat + dLat / 2;
  const lat = Math.max(-90, Math.min(90, rawLat));
  // Size longitude cells from the cell's centre latitude, guarded against cos(±90°) -> 0 at the poles.
  const cosLat = Math.max(1e-6, Math.cos(lat * RAD));
  const dLng = cellM / (EARTH_RADIUS_M * RAD * cosLat);
  const rawLng = Math.floor(safeLng / dLng) * dLng + dLng / 2;
  const lng = ((((rawLng + 180) % 360) + 360) % 360) - 180;
  return { lat, lng: lng === 180 ? -180 : lng };
}

/** Drops search hits that repeat an earlier one (same accent/case-insensitive name within `radiusM`). Keeps order. */
export function dedupeNearby<T extends LatLng & { name: string }>(items: T[], radiusM = 150): T[] {
  const normKey = (s: string) =>
    (/[^\x20-\x7e]/.test(s) ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s).toLowerCase().trim();
  const maxDLat = radiusM / (EARTH_RADIUS_M * RAD);
  const byName = new Map<string, T[]>();
  const out: T[] = [];
  for (const it of items) {
    const k = normKey(it.name);
    let bucket = byName.get(k);
    if (!bucket) {
      bucket = [it];
      byName.set(k, bucket);
      out.push(it);
      continue;
    }
    let dup = false;
    for (let i = 0; i < bucket.length; i++) {
      const prev = bucket[i]!;
      if (Math.abs(prev.lat - it.lat) <= maxDLat && haversineM(prev, it) <= radiusM) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      bucket.push(it);
      out.push(it);
    }
  }
  return out;
}
