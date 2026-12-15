import type { BBox, LatLng } from '../geo';
import { OFFLINE_MAPS } from './thresholds';

/** Offline map regions (D79): pure tile/pack math, caps and the download policy. The app owns the Mapbox calls. */

export type OfflineRegionKind = 'area' | 'route';

export interface OfflineRegion {
  /** Immutable id; Mapbox pack names are `${id}.${gen}.${box}`. */
  id: string;
  name: string;
  kind: OfflineRegionKind;
  boxes: BBox[];
  createdAt: number;
  /** Last complete download (null = never). */
  completedAt: number | null;
  /** Generation of the packs currently on disk; a download writes gen + 1 and drops the old gen when it completes. */
  gen: number;
  /** Estimate at save time, and the measured size of the last complete download. */
  estBytes: number;
  bytes: number;
  /** The user tapped "download now": skip the charging rule (never the Wi-Fi rule) until it completes. */
  now?: boolean;
  /** Temporary route download: automatically deleted when navigation ends unless keepRouteMaps is enabled. */
  temporary?: boolean;
}

export interface OfflinePolicy {
  /** Default true: downloads and refreshes wait for the charger (and Wi-Fi). */
  chargingOnly: boolean;
  storageMB: number;
}

export const DEFAULT_OFFLINE_POLICY: OfflinePolicy = { chargingOnly: true, storageMB: OFFLINE_MAPS.defaultStorageMB };

const MAX_LAT = 85.05112878;
const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));

export function tileX(lng: number, z: number): number {
  return ((lng + 180) / 360) * 2 ** z;
}

export function tileY(lat: number, z: number): number {
  const r = (clampLat(lat) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}

function tileLng(x: number, z: number): number {
  return (x / 2 ** z) * 360 - 180;
}

function tileLat(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
}

export interface TileRange {
  z: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Tiles at zoom `z` a box touches (an edge exactly on a tile border does not pull the next tile). */
export function tileRange(b: BBox, z: number): TileRange {
  const max = 2 ** z - 1;
  const eps = 1e-9;
  const c = (v: number) => Math.max(0, Math.min(max, Math.floor(v)));
  return { z, x0: c(tileX(b.west, z)), x1: c(tileX(b.east, z) - eps), y0: c(tileY(b.north, z)), y1: c(tileY(b.south, z) - eps) };
}

export function tileCount(b: BBox, z: number): number {
  const r = tileRange(b, z);
  return (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
}

/** Box covering tiles x0..x1 × y0..y1 at zoom z, inset a hair so Mapbox does not count the neighbour tiles. */
export function tilesBox(z: number, x0: number, x1: number, y0: number, y1: number): BBox {
  const e = 1e-6;
  return { west: tileLng(x0, z) + e, east: tileLng(x1 + 1, z) - e, north: tileLat(y0, z) - e, south: tileLat(y1 + 1, z) + e };
}

/** Pack index zooms the saved zoom range touches. */
export function indexZooms(minZoom = OFFLINE_MAPS.minZoom, maxZoom = OFFLINE_MAPS.maxZoom): number[] {
  return OFFLINE_MAPS.packScheme.filter(([, lo, hi]) => hi >= minZoom && lo <= maxZoom).map(([iz]) => iz);
}

/** Unique pack cells (`iz/x/y`) a set of boxes pulls. Shared cells between regions are stored once. */
export function packCells(boxes: readonly BBox[], minZoom = OFFLINE_MAPS.minZoom, maxZoom = OFFLINE_MAPS.maxZoom): Set<string> {
  const out = new Set<string>();
  for (const iz of indexZooms(minZoom, maxZoom)) {
    for (const b of boxes) {
      const r = tileRange(b, iz);
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) out.add(`${iz}/${x}/${y}`);
    }
  }
  return out;
}

export function cellsBytes(cells: Iterable<string>): number {
  let n = 0;
  for (const c of cells) n += OFFLINE_MAPS.cellBytes[Number(c.split('/')[0])] ?? 0;
  return n;
}

export interface OfflineEstimate {
  /** Mapbox packs (cells × tilesets). */
  packs: number;
  bytes: number;
}

/** Size of a new region on top of `existing` ones: cells already stored by another region cost nothing. */
export function estimateRegion(boxes: readonly BBox[], existing: readonly Pick<OfflineRegion, 'boxes'>[] = [], ratio = 1): OfflineEstimate {
  const have = packCells(existing.flatMap((r) => r.boxes));
  const mine = [...packCells(boxes)].filter((c) => !have.has(c));
  const style = existing.length === 0 ? OFFLINE_MAPS.styleBytes : 0;
  return { packs: mine.length * OFFLINE_MAPS.tilesetsPerCell, bytes: Math.round(cellsBytes(mine) * ratio + style) };
}

/** Measured / estimated size of finished downloads (median), clamped; 1 with no history. */
export function calibrationRatio(done: readonly Pick<OfflineRegion, 'estBytes' | 'bytes' | 'completedAt'>[]): number {
  const r = done.filter((d) => d.completedAt != null && d.estBytes > 0 && d.bytes > 0).map((d) => d.bytes / d.estBytes).sort((a, b) => a - b);
  if (r.length === 0) return 1;
  const m = r.length % 2 ? r[(r.length - 1) / 2]! : (r[r.length / 2 - 1]! + r[r.length / 2]!) / 2;
  const [lo, hi] = OFFLINE_MAPS.calibrationRange;
  return Math.max(lo, Math.min(hi, m));
}

export type OfflineAddCheck = { ok: true; estimate: OfflineEstimate } | { ok: false; reason: 'count' | 'packs' | 'storage' | 'empty'; estimate: OfflineEstimate };

/** Caps: region count, total Mapbox packs (< 750 hard limit), storage cap (measured sizes + estimates). */
export function checkAdd(existing: readonly OfflineRegion[], boxes: readonly BBox[], policy: OfflinePolicy, ratio = 1): OfflineAddCheck {
  const estimate = estimateRegion(boxes, existing, ratio);
  if (boxes.length === 0) return { ok: false, reason: 'empty', estimate };
  if (existing.length >= OFFLINE_MAPS.maxRegions) return { ok: false, reason: 'count', estimate };
  const totalPacks = packCells([...existing.flatMap((r) => r.boxes), ...boxes]).size * OFFLINE_MAPS.tilesetsPerCell;
  if (totalPacks > OFFLINE_MAPS.maxPacks) return { ok: false, reason: 'packs', estimate };
  if (usedBytes(existing) + estimate.bytes > policy.storageMB * 1e6) return { ok: false, reason: 'storage', estimate };
  return { ok: true, estimate };
}

export function usedBytes(regions: readonly Pick<OfflineRegion, 'bytes' | 'estBytes' | 'completedAt'>[]): number {
  return regions.reduce((s, r) => s + (r.completedAt != null ? r.bytes : r.estBytes), 0);
}

export interface OfflineConditions {
  online: boolean;
  wifi: boolean;
  charging: boolean;
}

/** Never on mobile data. Charging too unless the policy allows otherwise or the user asked for this region now. */
export function downloadAllowed(c: OfflineConditions, policy: Pick<OfflinePolicy, 'chargingOnly'>, now = false): boolean {
  if (!c.online || !c.wifi) return false;
  return c.charging || !policy.chargingOnly || now;
}

/** Never downloaded, asked for now, or older than the refresh period. */
export function needsDownload(r: OfflineRegion, at: number): boolean {
  return r.now === true || r.completedAt == null || at - r.completedAt >= OFFLINE_MAPS.refreshAfterMs;
}

/** Next region to download or refresh under the current conditions; never-downloaded first, then the stalest. */
export function nextDownload(regions: readonly OfflineRegion[], c: OfflineConditions, policy: OfflinePolicy, at: number): OfflineRegion | null {
  const due = regions.filter((r) => needsDownload(r, at) && downloadAllowed(c, policy, r.now));
  due.sort((a, b) => (a.completedAt ?? -Infinity) - (b.completedAt ?? -Infinity) || a.createdAt - b.createdAt);
  return due[0] ?? null;
}

/** Mapbox pack name of one box of a region generation, and the parse back (stale packs are found by name). */
export function packName(id: string, gen: number, box: number): string {
  return `${id}.${gen}.${box}`;
}

export function parsePackName(name: string): { id: string; gen: number; box: number } | null {
  const m = /^(.+)\.(\d+)\.(\d+)$/.exec(name);
  return m ? { id: m[1]!, gen: Number(m[2]), box: Number(m[3]) } : null;
}

/** Packs on disk that no current region generation (or the running download) owns. */
export function stalePacks(names: readonly string[], regions: readonly OfflineRegion[], running?: { id: string; gen: number }): string[] {
  const keep = new Map(regions.map((r) => [r.id, r.completedAt != null ? r.gen : -1]));
  return names.filter((n) => {
    const p = parsePackName(n);
    if (!p) return false; // not ours
    if (running && p.id === running.id && p.gen === running.gen) return false;
    return keep.get(p.id) !== p.gen;
  });
}

/** Viewport (Mapbox `getVisibleBounds`: [[east, north], [west, south]]) to a box. */
export function boundsToBox(ne: readonly number[], sw: readonly number[]): BBox {
  return { east: ne[0]!, north: ne[1]!, west: sw[0]!, south: sw[1]! };
}

/** Box to Mapbox `createPack` bounds ([[neLng, neLat], [swLng, swLat]]). */
export function boxToBounds(b: BBox): [[number, number], [number, number]] {
  return [
    [b.east, b.north],
    [b.west, b.south],
  ];
}

const M_PER_DEG = 111_195;

/**
 * "Along this route": the tiles (corridor zoom) within `bufferM` of the line, merged into few boxes (row runs, then
 * equal runs stacked). Each box is aligned to pack cells, so it pulls no pack the corridor does not touch. If there
 * are more than `maxBoxes`, the grid is coarsened one zoom at a time (bigger boxes, a few more packs).
 */
export function corridorBoxes(line: readonly LatLng[], bufferM = OFFLINE_MAPS.corridorBufferM, maxBoxes = OFFLINE_MAPS.maxCorridorBoxes): BBox[] {
  if (line.length === 0) return [];
  for (let z = OFFLINE_MAPS.corridorZoom; z >= 0; z--) {
    const boxes = mergeCells(corridorCells(line, bufferM, z), z);
    if (boxes.length <= maxBoxes) return boxes;
  }
  return [];
}

function corridorCells(line: readonly LatLng[], bufferM: number, z: number): Map<number, Set<number>> {
  const rows = new Map<number, Set<number>>();
  const add = (p: LatLng) => {
    const dLat = bufferM / M_PER_DEG;
    const dLng = bufferM / (M_PER_DEG * Math.max(0.05, Math.cos((p.lat * Math.PI) / 180)));
    const r = tileRange({ south: p.lat - dLat, north: p.lat + dLat, west: p.lng - dLng, east: p.lng + dLng }, z);
    for (let y = r.y0; y <= r.y1; y++) {
      let row = rows.get(y);
      if (!row) rows.set(y, (row = new Set()));
      for (let x = r.x0; x <= r.x1; x++) row.add(x);
    }
  };
  // Sample the line at most half a buffer apart so no tile the buffered line crosses is skipped.
  const stepM = Math.max(50, bufferM / 2);
  for (let i = 0; i < line.length; i++) {
    const a = line[i]!;
    add(a);
    const b = line[i + 1];
    if (!b) break;
    const dy = (b.lat - a.lat) * M_PER_DEG;
    const dx = (b.lng - a.lng) * M_PER_DEG * Math.cos((a.lat * Math.PI) / 180);
    const n = Math.ceil(Math.hypot(dx, dy) / stepM);
    for (let k = 1; k < n; k++) add({ lat: a.lat + ((b.lat - a.lat) * k) / n, lng: a.lng + ((b.lng - a.lng) * k) / n });
  }
  return rows;
}

function mergeCells(rows: Map<number, Set<number>>, z: number): BBox[] {
  // Runs of consecutive x per row.
  const runs: { y: number; x0: number; x1: number }[] = [];
  for (const y of [...rows.keys()].sort((a, b) => a - b)) {
    const xs = [...rows.get(y)!].sort((a, b) => a - b);
    let s = xs[0]!;
    for (let i = 1; i <= xs.length; i++) {
      if (i < xs.length && xs[i] === xs[i - 1]! + 1) continue;
      runs.push({ y, x0: s, x1: xs[i - 1]! });
      s = xs[i]!;
    }
  }
  // Stack equal runs on consecutive rows.
  const open = new Map<string, { x0: number; x1: number; y0: number; y1: number }>();
  const done: { x0: number; x1: number; y0: number; y1: number }[] = [];
  for (const r of runs) {
    const k = `${r.x0}:${r.x1}`;
    const o = open.get(k);
    if (o && o.y1 === r.y - 1) o.y1 = r.y;
    else {
      if (o) done.push(o);
      open.set(k, { x0: r.x0, x1: r.x1, y0: r.y, y1: r.y });
    }
  }
  done.push(...open.values());
  done.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  return done.map((c) => tilesBox(z, c.x0, c.x1, c.y0, c.y1));
}

/**
 * Temporary route-corridor packs to delete when a navigation ends: the ones the drive went through, and any older
 * than a week. A corridor saved for a later trip elsewhere is kept.
 */
export function temporaryToDrop(regions: readonly OfflineRegion[], driven: readonly LatLng[], now: number): string[] {
  const inBox = (p: LatLng, b: BBox) => p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east;
  return regions
    .filter((r) => r.temporary && (now - r.createdAt > OFFLINE_MAPS.tempMaxAgeMs || driven.some((p) => r.boxes.some((b) => inBox(p, b)))))
    .map((r) => r.id);
}
