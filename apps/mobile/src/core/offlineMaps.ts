import { AppState, NativeModules } from 'react-native';
import { offlineManager } from '@rnmapbox/maps';
import { create } from 'zustand';
import { platform } from '@crewmap/platform';
import type { BBox, LatLng } from '@crewmap/shared/geo';
import { t } from '@crewmap/shared/i18n';
import {
  boxToBounds,
  calibrationRatio,
  checkAdd,
  DEFAULT_OFFLINE_POLICY,
  downloadAllowed,
  nextDownload,
  OFFLINE_MAPS,
  packName,
  stalePacks,
  type OfflineAddCheck,
  type OfflineConditions,
  type OfflinePolicy,
  type OfflineRegion,
  type OfflineRegionKind,
  temporaryToDrop,
} from '@crewmap/shared/offline';
import { kvGet, kvSet } from './db';
import { recordError } from './errorLog';
import { useApp } from './store';

/**
 * Offline map regions (D79), app side, over @rnmapbox/maps `offlineManager` (Mapbox v11 TileStore tile regions).
 * Region definitions live in the local kv table (the native pack keeps no bounds across restarts, so a resume after a
 * restart is a fresh download of a new generation). The Mapbox module downloads on any network, so the Wi-Fi + charging
 * rule is enforced here: a download starts only when allowed and is cancelled as soon as it no longer is.
 * Pure decisions (estimate, caps, corridor boxes, policy) are in packages/shared/src/offline.
 */

const KEY = 'offlineMaps.v1';
/** After a failed download, wait this long before the next automatic try. */
const RETRY_AFTER_MS = 15 * 60_000;
/** Completion can be reported before the JS listener is attached: a slow region-list poll during a download only. */
const STATUS_POLL_MS = 15_000;
/** ...that reads the list only after this long without a progress event. */
const QUIET_MS = 30_000;
/** During a download, re-check Wi-Fi / charger from the progress events at most this often (Wi-Fi → mobile data keeps `online`). */
const RECHECK_MS = 20_000;

export interface OfflineRunning {
  id: string;
  /** 0–100 over all boxes of the region. */
  pct: number;
}

interface OfflineStore {
  loaded: boolean;
  regions: OfflineRegion[];
  policy: OfflinePolicy;
  running: OfflineRunning | null;
  /** Last conditions seen (null until the first check). */
  conditions: OfflineConditions | null;
  failedAt: Record<string, number>;
}

export const useOffline = create<OfflineStore>(() => ({
  loaded: false,
  regions: [],
  policy: DEFAULT_OFFLINE_POLICY,
  running: null,
  conditions: null,
  failedAt: {},
}));

let loading: Promise<void> | null = null;

export function loadOffline(): Promise<void> {
  loading ??= kvGet<{ regions?: OfflineRegion[]; policy?: Partial<OfflinePolicy> } | null>(KEY, null)
    .catch(() => null)
    .then((v) => {
      useOffline.setState({ loaded: true, regions: Array.isArray(v?.regions) ? v.regions : [], policy: { ...DEFAULT_OFFLINE_POLICY, ...v?.policy } });
    });
  return loading;
}

function persist(): Promise<void> {
  const { regions, policy } = useOffline.getState();
  return kvSet(KEY, { regions, policy });
}

function patchRegion(id: string, p: Partial<OfflineRegion>): void {
  useOffline.setState((s) => ({ regions: s.regions.map((r) => (r.id === id ? { ...r, ...p } : r)) }));
}

/** Estimate + caps for a candidate region (calibrated by downloads already done). */
export function checkRegion(boxes: BBox[]): OfflineAddCheck {
  const { regions, policy } = useOffline.getState();
  return checkAdd(regions, boxes, policy, calibrationRatio(regions));
}

/** Why a region cannot be saved, as UI text. */
export function offlineRefusal(c: OfflineAddCheck): string {
  if (c.ok) return '';
  if (c.reason === 'count') return t('offline.tooMany', { n: OFFLINE_MAPS.maxRegions });
  if (c.reason === 'storage') return t('offline.overStorage');
  return t('offline.tooBig');
}

export async function addRegion(
  name: string,
  kind: OfflineRegionKind,
  boxes: BBox[],
  now = false,
  temporary = false,
): Promise<OfflineAddCheck> {
  await loadOffline();
  const check = checkRegion(boxes);
  if (!check.ok) return check;
  const at = Date.now();
  const region: OfflineRegion = {
    id: `r${at.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    name: name.trim().slice(0, 40) || t(kind === 'route' ? 'offline.route' : 'offline.area'),
    kind,
    boxes,
    createdAt: at,
    completedAt: null,
    gen: 0,
    estBytes: check.estimate.bytes,
    bytes: 0,
    now,
    ...(temporary ? { temporary: true } : {}),
  };
  useOffline.setState((s) => ({ regions: [...s.regions, region] }));
  await persist();
  void tick();
  return check;
}

export async function renameRegion(id: string, name: string): Promise<void> {
  await loadOffline();
  const n = name.trim().slice(0, 40);
  if (!n) return;
  patchRegion(id, { name: n });
  await persist();
}

/** Download (or refresh) this region now: still Wi-Fi only, but without waiting for the charger. */
export async function downloadNow(id: string): Promise<void> {
  await loadOffline();
  patchRegion(id, { now: true });
  useOffline.setState((s) => ({ failedAt: { ...s.failedAt, [id]: 0 } }));
  await persist();
  void tick();
}

export async function deleteRegion(id: string): Promise<void> {
  await loadOffline();
  if (useOffline.getState().running?.id === id) cancelRun?.();
  useOffline.setState((s) => ({ regions: s.regions.filter((r) => r.id !== id) }));
  await persist();
  await removeStale();
}

/** Delete the temporary route-corridor packs this drive used (keeps persistent maps and other trips' corridors). */
export async function cleanupTemporaryRegions(driven: readonly LatLng[]): Promise<void> {
  await loadOffline();
  const cur = useOffline.getState();
  const drop = new Set(temporaryToDrop(cur.regions, driven, Date.now()));
  if (drop.size === 0) return;
  if (cur.running && drop.has(cur.running.id)) cancelRun?.();
  useOffline.setState((s) => ({ regions: s.regions.filter((r) => !drop.has(r.id)) }));
  await persist();
  await removeStale();
}

/** Delete all downloaded offline map packs and reset in-memory state (used on account deletion). */
export async function wipeOfflinePacks(): Promise<void> {
  cancelRun?.();
  useOffline.setState({ regions: [], running: null });
  await removeStale();
}

export async function setOfflinePolicy(p: Partial<OfflinePolicy>): Promise<void> {
  useOffline.setState((s) => ({ policy: { ...s.policy, ...p } }));
  await persist();
  void tick();
}

/** Delete every pack of ours that no saved region generation owns (deleted regions, interrupted downloads). */
async function removeStale(): Promise<void> {
  try {
    const names = (await offlineManager.getPacks()).map((p) => String(p.name));
    const r = useOffline.getState().running;
    const run = r && running ? { id: r.id, gen: running.gen } : undefined;
    for (const n of stalePacks(names, useOffline.getState().regions, run)) await dropPack(n);
  } catch (e) {
    recordError('mapbox', e);
  }
}

async function dropPack(name: string): Promise<void> {
  const pack = await offlineManager.getPack(name).catch(() => undefined);
  if (!pack) return;
  await pack.pause().catch(() => undefined); // cancels an active load; deletePack alone does not
  await offlineManager.deletePack(name).catch(() => undefined);
}

class Cancelled extends Error {}

/** Shape of one entry of the native `RNMBXOfflineModule.getPacks()` (convertRegionToJSON in the Android module). */
interface NativeRegion {
  metadata?: string;
  percentage?: number | null;
  completedResourceSize?: number;
}

function nativeOffline(): { getPacks(): Promise<unknown[]> } {
  return NativeModules.RNMBXOfflineModule as { getPacks(): Promise<unknown[]> };
}

function metaName(metadata: string | undefined): string | null {
  try {
    const m = JSON.parse(metadata ?? '{}') as { name?: unknown };
    return typeof m.name === 'string' ? m.name : null;
  } catch {
    return null;
  }
}

let running: { id: string; gen: number } | null = null;
let cancelRun: (() => void) | null = null;

function downloadBox(name: string, box: BBox, onPct: (pct: number) => void, setCancel: (c: () => void) => void): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let done = false;
    let poll: ReturnType<typeof setInterval> | null = null;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      if (poll) clearInterval(poll);
      offlineManager.unsubscribe(name);
      f();
    };
    let lastEvent = Date.now();
    // Only after a quiet spell (instant completion, or an event lost before the listener attached). Reads the region
    // list, not `pack.status()`: the native getPackStatus replaces its pack entry and drops the cancel handle that
    // `pause()` needs, while getPacks keeps it.
    const check = async () => {
      if (Date.now() - lastEvent < QUIET_MS) return;
      const all = (await nativeOffline().getPacks()) as NativeRegion[];
      const st = all.find((r) => metaName(r.metadata) === name);
      if (st && (st.percentage ?? 0) >= 100) finish(() => resolve(st.completedResourceSize ?? 0));
    };
    setCancel(() => finish(() => reject(new Cancelled())));
    offlineManager
      .createPack(
        { name, styleURL: OFFLINE_MAPS.styleURL, bounds: boxToBounds(box), minZoom: OFFLINE_MAPS.minZoom, maxZoom: OFFLINE_MAPS.maxZoom, tilesets: [...OFFLINE_MAPS.extraTilesets] },
        (_p, s) => {
          lastEvent = Date.now();
          if (s.percentage == null) return;
          onPct(s.percentage);
          if (s.percentage >= 100) finish(() => resolve(s.completedResourceSize));
        },
        (_p, e) => finish(() => reject(new Error(e.message))),
      )
      .then(() => {
        if (done) return;
        poll = setInterval(() => void check().catch(() => undefined), STATUS_POLL_MS);
      })
      .catch((e: unknown) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))));
  });
}

async function run(region: OfflineRegion): Promise<void> {
  const gen = region.gen + 1;
  running = { id: region.id, gen };
  let cancelled = false;
  let cancelBox: (() => void) | null = null;
  cancelRun = () => {
    cancelled = true;
    cancelBox?.();
  };
  useOffline.setState({ running: { id: region.id, pct: 0 } });
  const n = region.boxes.length;
  let bytes = 0;
  let checkedAt = Date.now();
  let lastShownPct = 0;
  try {
    for (let k = 0; k < n; k++) {
      if (cancelled) throw new Cancelled();
      bytes += await downloadBox(
        packName(region.id, gen, k),
        region.boxes[k]!,
        (pct) => {
          const totalPct = Math.min(100, ((k + pct / 100) / n) * 100);
          const floored = Math.floor(totalPct);
          if (floored !== lastShownPct || totalPct >= 100) {
            lastShownPct = floored;
            useOffline.setState({ running: { id: region.id, pct: totalPct } });
          }
          if (Date.now() - checkedAt >= RECHECK_MS) {
            checkedAt = Date.now();
            void tick();
          }
        },
        (c) => (cancelBox = c),
      );
    }
    patchRegion(region.id, { gen, completedAt: Date.now(), bytes, now: false });
    await persist();
  } catch (e) {
    if (!(e instanceof Cancelled)) {
      recordError('mapbox', e);
      useOffline.setState((s) => ({ failedAt: { ...s.failedAt, [region.id]: Date.now() } }));
    }
  } finally {
    running = null;
    cancelRun = null;
    useOffline.setState({ running: null });
    // Old generation after success; the partial new one after a failure or a cancel.
    await removeStale();
  }
}

async function conditions(): Promise<OfflineConditions> {
  const [net, bat] = await Promise.all([platform.power.network(), platform.power.battery()]);
  return { online: net.online, wifi: net.wifi, charging: bat.charging };
}

let ticking = false;

/** Re-check the policy: cancel a download that is no longer allowed, or start the next one that is. */
export async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await loadOffline();
    if (!running && useOffline.getState().regions.length === 0) return;
    const c = await conditions();
    const prevCond = useOffline.getState().conditions;
    if (!prevCond || prevCond.online !== c.online || prevCond.wifi !== c.wifi || prevCond.charging !== c.charging) {
      useOffline.setState({ conditions: c });
    }
    const { regions, policy, failedAt } = useOffline.getState();
    if (running) {
      const r = regions.find((x) => x.id === running!.id);
      if (!r || !downloadAllowed(c, policy, r.now)) cancelRun?.();
      return;
    }
    const at = Date.now();
    const next = nextDownload(
      regions.filter((r) => at - (failedAt[r.id] ?? 0) >= RETRY_AFTER_MS),
      c,
      policy,
      at,
    );
    if (next) void run(next).then(() => void tick());
  } catch (e) {
    recordError('mapbox', e);
  } finally {
    ticking = false;
  }
}

/** Boot: clean up interrupted downloads, then follow charger, network and foreground changes. No timer of its own. */
export function startOfflineMaps(): () => void {
  void loadOffline().then(async () => {
    if (useOffline.getState().regions.length === 0) return;
    await removeStale();
    await tick();
  });
  let lastCharging: boolean | null = null;
  let offBattery: (() => void) | null = null;
  const syncBatteryListener = () => {
    const needed = running || useOffline.getState().regions.some((r) => r.completedAt === null || r.now);
    if (needed && !offBattery) {
      offBattery = platform.power.onBattery((b) => {
        if (b.charging === lastCharging) return;
        lastCharging = b.charging;
        void tick();
      });
    } else if (!needed && offBattery) {
      offBattery();
      offBattery = null;
      lastCharging = null;
    }
  };
  syncBatteryListener();
  const offRegions = useOffline.subscribe(() => syncBatteryListener());
  const app = AppState.addEventListener('change', (s) => s === 'active' && void tick());
  const offOnline = useApp.subscribe((s, prev) => {
    if (s.online !== prev.online) void tick();
  });
  const offNet = platform.power.onNetwork(() => void tick());
  return () => {
    offBattery?.();
    offBattery = null;
    lastCharging = null;
    offRegions();
    app.remove();
    offOnline();
    offNet();
  };
}
