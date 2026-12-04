import { cellKey, cellOf, cellsForFix, encodeCells, setFromEncoded, ExploredSet } from '@crewmap/shared/explore';
import type { Fix } from '@crewmap/platform';
import { kvGet, kvSet } from './db';
import { recordError } from './errorLog';

/**
 * Explore mode data (PRODUCT-GAPS #25). Cells are appended from the location fixes the app already receives, whether
 * or not the map mode is on; nothing here costs GPS. Local kv only, never shared. Flushed at most once a minute.
 */
const KEY = 'explore.cells.v1';
const FLUSH_MS = 60_000;

let set = new ExploredSet();
let loaded: Promise<void> | null = null;
let prev: { lat: number; lng: number; t: number } | null = null;
let lastKey = -1;
let dirty = false;
let lastFlush = 0;

export const explored = (): ExploredSet => set;

function load(): Promise<void> {
  loaded ??= kvGet<string | null>(KEY, null)
    .then((s) => {
      const fresh = setFromEncoded(s);
      for (const k of set.toArray()) fresh.add(k);
      set = fresh;
    })
    .catch((e) => recordError('js', e));
  return loaded;
}

/** Call for every fix (cheap: one key compare when still in the same cell). */
export function exploreFix(f: Fix): void {
  const k = cellKey(cellOf(f.lat, f.lng));
  if (k === lastKey && prev && f.t - prev.t < 5000) return;
  lastKey = k;
  for (const c of cellsForFix(prev, f)) if (set.add(c)) dirty = true;
  prev = { lat: f.lat, lng: f.lng, t: f.t };
  void load().then(() => {
    if (dirty && Date.now() - lastFlush > FLUSH_MS) void flushExplore();
  });
}

export async function flushExplore(): Promise<void> {
  await load();
  if (!dirty) return;
  dirty = false;
  lastFlush = Date.now();
  try {
    await kvSet(KEY, encodeCells(set.toArray()));
  } catch (e) {
    dirty = true;
    recordError('js', e);
  }
}

/** The map needs the stored set before drawing. */
export const loadExplore = async (): Promise<ExploredSet> => {
  await load();
  return set;
};

/** Clear in-memory explore state on account deletion. */
export function resetExplore(): void {
  set = new ExploredSet();
  loaded = null;
  prev = null;
  lastKey = -1;
  dirty = false;
  lastFlush = 0;
}
