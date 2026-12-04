import { coarsen, haversineM } from '../geo';
import type { LatLng } from '../geo';

/** Crew road knowledge (D81): decayed per-cell event counters, one compact entry per (cell, kind, driver). */
export const ROAD_KNOWLEDGE = {
  cellM: 50,
  halfLifeDays: 14,
  /** LRU cap on entries per crew; at ~40 B each this is ~80 KB (budget: under 200 KB). */
  maxEntries: 2000,
  budgetBytes: 200_000,
  /** Decayed count needed to warn (two events, or two crewmates each with one). */
  warnCount: 2,
  /** Below this decayed count an entry is dropped on prune. */
  dropBelow: 0.2,
  longWaitS: 45,
  parkSlowS: 240,
  parkRadiusM: 300,
  warnRadiusM: 150,
} as const;

export type RoadKind = 'brake' | 'wait' | 'park';
const KIND_CODE: Record<RoadKind, string> = { brake: 'b', wait: 'w', park: 'p' };
const CODE_KIND: Record<string, RoadKind> = { b: 'brake', w: 'wait', p: 'park' };

/** key "iy:ix:k:tag" -> [count*100 (int), day (days since epoch)]. Each driver writes only its own keys (LWW-safe). */
export type RoadEntries = Record<string, [number, number]>;

const RAD = Math.PI / 180;
const EARTH = 6371008.8;

export function cellId(p: LatLng): string {
  const c = coarsen(p, ROAD_KNOWLEDGE.cellM);
  const dLat = ROAD_KNOWLEDGE.cellM / (EARTH * RAD);
  const dLng = ROAD_KNOWLEDGE.cellM / (EARTH * RAD * Math.cos(c.lat * RAD));
  return `${Math.floor(c.lat / dLat)}:${Math.floor(c.lng / dLng)}`;
}

function cellCentre(id: string): LatLng {
  const [iy, ix] = id.split(':').map(Number) as [number, number];
  const dLat = ROAD_KNOWLEDGE.cellM / (EARTH * RAD);
  const lat = iy * dLat + dLat / 2;
  const dLng = ROAD_KNOWLEDGE.cellM / (EARTH * RAD * Math.cos(lat * RAD));
  return { lat, lng: ix * dLng + dLng / 2 };
}

/** 16-bit tag of a driver id (collisions are acceptable: they only merge two crewmates' counts). */
export function driverTag(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return ((h >>> 0) & 0xffff).toString(36);
}

export const roadDay = (ms: number) => Math.floor(ms / 86_400_000);
const decay = (n: number, days: number) => n * Math.pow(0.5, Math.max(0, days) / ROAD_KNOWLEDGE.halfLifeDays);

/** Adds one event to the driver's own entry (decaying the old count first). Returns a new object. */
export function observe(e: RoadEntries, driver: string, kind: RoadKind, at: LatLng, nowMs: number): RoadEntries {
  const day = roadDay(nowMs);
  const key = `${cellId(at)}:${KIND_CODE[kind]}:${driverTag(driver)}`;
  const old = e[key];
  const n = (old ? decay(old[0] / 100, day - old[1]) : 0) + 1;
  return prune({ ...e, [key]: [Math.round(n * 100), day] }, nowMs);
}

/** Drops decayed-out entries, then keeps the `maxEntries` most recent (LRU). Run on load and after writes. */
export function prune(e: RoadEntries, nowMs: number): RoadEntries {
  const day = roadDay(nowMs);
  const live = Object.entries(e).filter(([, [n, d]]) => decay(n / 100, day - d) >= ROAD_KNOWLEDGE.dropBelow);
  if (live.length > ROAD_KNOWLEDGE.maxEntries) live.sort((a, b) => b[1][1] - a[1][1]);
  return Object.fromEntries(live.slice(0, ROAD_KNOWLEDGE.maxEntries));
}

/** Keys that `prune` would remove: delete them from the Yjs map, and re-encode the doc occasionally to drop history. */
export function prunedKeys(e: RoadEntries, nowMs: number): string[] {
  const kept = prune(e, nowMs);
  return Object.keys(e).filter((k) => !(k in kept));
}

/** Merge two replicas: per key the newer day wins (equal days keep the larger count). */
export function mergeEntries(a: RoadEntries, b: RoadEntries): RoadEntries {
  const out: RoadEntries = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const o = out[k];
    if (!o || v[1] > o[1] || (v[1] === o[1] && v[0] > o[0])) out[k] = v;
  }
  return out;
}

/** Serialized size in bytes (UTF-8 JSON), the number the budget is checked against. */
export function storageBytes(e: RoadEntries): number {
  return new TextEncoder().encode(JSON.stringify(e)).length;
}

export interface RoadSpot {
  id: string;
  kind: RoadKind;
  lat: number;
  lng: number;
  count: number;
  crewmates: number;
  lastDay: number;
  /** Tag of the crewmate whose entry is newest (see `driverTag`). */
  lastTag: string;
}

/** Aggregates entries into warn-worthy spots (decayed count >= 2). `selfTag` counts as a crewmate too. */
export function spots(e: RoadEntries, nowMs: number): RoadSpot[] {
  const day = roadDay(nowMs);
  const m = new Map<string, RoadSpot>();
  for (const [key, [n, d]] of Object.entries(e)) {
    const [iy, ix, k] = key.split(':') as [string, string, string];
    const kind = CODE_KIND[k];
    if (!kind) continue;
    const id = `${iy}:${ix}:${k}`;
    const s = m.get(id) ?? { id, kind, ...cellCentre(`${iy}:${ix}`), count: 0, crewmates: 0, lastDay: 0, lastTag: '' };
    s.count += decay(n / 100, day - d);
    s.crewmates++;
    if (d >= s.lastDay) {
      s.lastDay = d;
      s.lastTag = key.split(':')[3] ?? '';
    }
    m.set(id, s);
  }
  return [...m.values()].filter((s) => s.count >= ROAD_KNOWLEDGE.warnCount);
}

export interface RoadWarning {
  spot: RoadSpot;
  /** True when road weather says slippery, so a brake spot reads "icy, braked hard here". */
  slippery: boolean;
  daysAgo: number;
}

/** Spots ahead within range not yet announced; the caller adds `spot.id` to `announced` (once per trip). */
export function warningsNear(
  all: RoadSpot[],
  pos: LatLng,
  nowMs: number,
  announced: ReadonlySet<string>,
  slippery: boolean,
): RoadWarning[] {
  const day = roadDay(nowMs);
  return all
    .filter((s) => !announced.has(s.id) && haversineM(pos, s) <= ROAD_KNOWLEDGE.warnRadiusM)
    .map((spot) => ({ spot, slippery: slippery && spot.kind === 'brake', daysAgo: day - spot.lastDay }));
}

/** Event extraction from one finished trip. Positions are cells' inputs only; nothing else is stored. */
export function tripEvents(t: {
  hardBrakes: LatLng[];
  stops: { at: LatLng; durationS: number }[];
  /** Seconds from first fix within 300 m of the destination to the final stop, plus where the car stopped. */
  parking?: { at: LatLng; timeToParkS: number };
}): { kind: RoadKind; at: LatLng }[] {
  const out: { kind: RoadKind; at: LatLng }[] = [];
  for (const at of t.hardBrakes) out.push({ kind: 'brake', at });
  for (const s of t.stops) if (s.durationS >= ROAD_KNOWLEDGE.longWaitS && s.durationS <= 180) out.push({ kind: 'wait', at: s.at });
  if (t.parking && t.parking.timeToParkS >= ROAD_KNOWLEDGE.parkSlowS) out.push({ kind: 'park', at: t.parking.at });
  return out;
}
