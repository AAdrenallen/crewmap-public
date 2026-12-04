/**
 * Explore mode (PRODUCT-GAPS #25): the set of ~150 m grid cells the phone has been in. Pure, local only: no cell list
 * ever leaves the device. Cells are packed as a sorted number set and persisted as delta varints in base64.
 */

/** Cell edge in degrees (1/728 deg = ~153 m of latitude; narrower east-west away from the equator). */
export const CELL_DEG = 1 / 728;
/** Key = y * X_SPAN + x; x < 2^19 and y < 2^18, so keys stay below 2^37 (exact in a double). */
export const X_SPAN = 524288;
/** Fixes worse than this (m) are ignored: a wide error circle would mark cells never visited. */
export const MAX_FIX_ACCURACY_M = 60;
/** Interpolate between consecutive fixes only when they are close in space and time (no teleports, no tunnels). */
export const MAX_GAP_M = 2000;
export const MAX_GAP_S = 90;

export interface Cell {
  x: number;
  y: number;
}

export function cellOf(lat: number, lng: number): Cell {
  return { x: Math.floor((lng + 180) / CELL_DEG), y: Math.floor((lat + 90) / CELL_DEG) };
}
export const cellKey = (c: Cell): number => c.y * X_SPAN + c.x;
export function keyCell(k: number): Cell {
  const x = k % X_SPAN;
  return { x, y: (k - x) / X_SPAN };
}
export const cellLng = (x: number): number => x * CELL_DEG - 180;
export const cellLat = (y: number): number => y * CELL_DEG - 90;

function lowerBound(a: number[], v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (a[m]! < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export class ExploredSet {
  private keys: number[] = [];
  /** Bumps on every real change; the map rebuilds its mask when it moves. */
  version = 0;

  get size(): number {
    return this.keys.length;
  }
  has(k: number): boolean {
    const i = lowerBound(this.keys, k);
    return this.keys[i] === k;
  }
  add(k: number): boolean {
    const i = lowerBound(this.keys, k);
    if (this.keys[i] === k) return false;
    this.keys.splice(i, 0, k);
    this.version++;
    return true;
  }
  /** Keys in [from, to] inclusive, ascending. */
  range(from: number, to: number): number[] {
    const out: number[] = [];
    for (let i = lowerBound(this.keys, from); i < this.keys.length && this.keys[i]! <= to; i++) out.push(this.keys[i]!);
    return out;
  }
  toArray(): number[] {
    return this.keys.slice();
  }
}

const earthM = 111_320;
/** Cells touched by a fix, plus the straight run from the previous fix when it is plausible. */
export function cellsForFix(
  prev: { lat: number; lng: number; t: number } | null,
  f: { lat: number; lng: number; t: number; accuracy?: number | null },
): number[] {
  if (f.accuracy != null && f.accuracy > MAX_FIX_ACCURACY_M) return [];
  const out = [cellKey(cellOf(f.lat, f.lng))];
  if (!prev) return out;
  const dy = (f.lat - prev.lat) * earthM;
  const dx = (f.lng - prev.lng) * earthM * Math.cos((f.lat * Math.PI) / 180);
  const d = Math.hypot(dx, dy);
  const dt = (f.t - prev.t) / 1000;
  if (d < 60 || d > MAX_GAP_M || dt <= 0 || dt > MAX_GAP_S) return out;
  const n = Math.ceil(d / 70);
  for (let i = 0; i < n; i++) {
    const u = i / n;
    out.push(cellKey(cellOf(prev.lat + (f.lat - prev.lat) * u, prev.lng + (f.lng - prev.lng) * u)));
  }
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Sorted keys -> delta varints (7 bits per byte, arithmetic so deltas above 2^31 work) -> base64. */
export function encodeCells(keys: number[]): string {
  const bytes: number[] = [];
  let prev = 0;
  for (const k of keys) {
    let d = k - prev;
    prev = k;
    while (d >= 128) {
      bytes.push((d % 128) + 128);
      d = Math.floor(d / 128);
    }
    bytes.push(d);
  }
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    s += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    s += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    s += c === undefined ? '=' : B64[c & 63]!;
  }
  return s;
}

export function decodeCells(s: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i += 4) {
    const v = [0, 1, 2, 3].map((j) => (s[i + j] === '=' || s[i + j] === undefined ? -1 : B64.indexOf(s[i + j]!)));
    if (v.some((n, j) => n < 0 && j < 2)) return [];
    bytes.push((v[0]! << 2) | (v[1]! >> 4));
    if (v[2]! >= 0) bytes.push(((v[1]! & 15) << 4) | (v[2]! >> 2));
    if (v[3]! >= 0) bytes.push(((v[2]! & 3) << 6) | v[3]!);
  }
  const keys: number[] = [];
  let cur = 0;
  let mul = 1;
  let d = 0;
  let prev = 0;
  for (const b of bytes) {
    d += (b & 127) * mul;
    if (b & 128) {
      mul *= 128;
    } else {
      prev += d;
      keys.push(prev);
      d = 0;
      mul = 1;
      cur++;
    }
  }
  return cur === keys.length ? keys : [];
}

export function setFromEncoded(s: string | null | undefined): ExploredSet {
  const set = new ExploredSet();
  if (!s) return set;
  for (const k of decodeCells(s)) set.add(k);
  set.version = 0;
  return set;
}
