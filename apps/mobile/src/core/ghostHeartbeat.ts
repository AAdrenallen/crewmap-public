import { platform, type Fix } from '@crewmap/platform';
import { HEARTBEAT, HeartbeatPlan, type HeartbeatMode } from '@crewmap/shared/location';
import { nearestPlaceWithin } from '@crewmap/shared/friend';
import type { Place } from '@crewmap/shared/places';
import { DEFAULT_SHARING, coarsenForPolicy, sodium, type Presence } from '@crewmap/p2p';
import * as db from './db';
import { useApp } from './store';

const KEY = 'placeWifi.v1';
/** Salted hash of a Wi-Fi name per place, stored on this device only; the raw name is never kept or sent (D105). */
interface WifiStore {
  salt: string;
  h: Record<string, string[]>;
}

/**
 * D105 ghost heartbeat driver. Tracking owns one: it decides normal/minimal, and in minimal mode produces the coarse
 * ping (one-shot Balanced fix, or the matched place from the local Wi-Fi hash with no GPS wake at all).
 */
export class GhostHeartbeat {
  private plan = new HeartbeatPlan();
  private store: WifiStore | null = null;
  private busy = false;
  private lastLearnCheck = new Map<string, number>();

  constructor(
    private readonly places: () => Place[],
    private readonly publish: (p: Presence) => Promise<void>,
    private readonly battery: () => { level: number | null; charging: boolean },
    /** Mode flipped: tracking restarts or stops the continuous location request. */
    private readonly onMode: (m: HeartbeatMode) => void,
  ) {}

  get minimal(): boolean {
    return this.plan.mode === 'minimal';
  }

  async refresh(now = Date.now()): Promise<void> {
    const b = this.battery();
    const enabled = useApp.getState().settings.batteryHeartbeat;
    const powerSave = !enabled || b.charging ? false : ((await platform.power.powerSave?.().catch(() => false)) ?? false);
    const before = this.plan.mode;
    const mode = this.plan.update(
      { enabled, batteryPct: b.level, charging: b.charging, powerSave },
      now,
    );
    if (mode !== before) this.onMode(mode);
  }

  /** Housekeeping tick: cadence ping plus the cheap Wi-Fi place check. */
  async tick(now = Date.now()): Promise<void> {
    await this.refresh(now);
    if (!this.minimal) {
      const fix = useApp.getState().fix;
      if (fix && useApp.getState().settings.batteryHeartbeat) await this.learn(fix);
      return;
    }
    const place = await this.wifiPlace();
    if (place && this.plan.trigger('wifi', place.id, now) === 'place') return this.ping(now, place);
    if (this.plan.due(now)) await this.ping(now, null);
  }

  /** Motion transition from the activity classifier. */
  async onMoving(moving: boolean, now = Date.now()): Promise<void> {
    if (this.plan.trigger('motion', moving, now) === 'fix') await this.ping(now, null);
  }

  /** In normal mode at a place: remember its Wi-Fi hash so minimal mode can recognise it without GPS. */
  async learn(f: Fix): Promise<void> {
    if (this.minimal || !platform.wifi) return;
    const place = nearestPlaceWithin(f, this.places());
    if (!place) return;
    const s = await this.load();
    const now = Date.now();
    const prevList = s.h[place.id] ?? [];
    if (prevList.length > 0 && now - (this.lastLearnCheck.get(place.id) ?? 0) < 30 * 60_000) return;
    this.lastLearnCheck.set(place.id, now);
    const hash = await this.wifiHash(s);
    if (!hash) return;
    if (prevList.includes(hash)) return;
    s.h[place.id] = [...prevList, hash].slice(-4);
    await db.kvSet(KEY, s);
  }

  /** D108: salted tag of the current Wi-Fi name; the platform adapter hashes it and never hands out the raw name. */
  private async wifiHash(s: WifiStore): Promise<string | null> {
    const w = platform.wifi;
    if (!w || !(await w.available().catch(() => false))) return null;
    return (await w.currentSsidHash(sodium().from_base64(s.salt)).catch(() => null)) || null;
  }

  private async load(): Promise<WifiStore> {
    if (this.store) return this.store;
    const s = await db.kvGet<WifiStore | null>(KEY, null);
    this.store = s ?? { salt: sodium().to_base64(sodium().randombytes_buf(16)), h: {} };
    return this.store;
  }

  private async wifiPlace(): Promise<Place | null> {
    const s = await this.load();
    const hash = await this.wifiHash(s);
    if (!hash) return null;
    const id = Object.keys(s.h).find((k) => s.h[k]!.includes(hash));
    return (id && this.places().find((p) => p.id === id)) || null;
  }

  private async ping(now: number, place: Place | null): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      // The OS's cached position (often refreshed by other apps) is free; a live coarse request only when it is stale.
      const f = place
        ? null
        : ((await platform.location.lastKnown(10 * 60_000).catch(() => null)) ??
          (await platform.location.current({ coarse: true, timeoutMs: HEARTBEAT.fixTimeoutMs })));
      const src = place ?? f;
      if (!src) return;
      const b = this.battery();
      const p: Presence = {
        lat: src.lat,
        lng: src.lng,
        acc: place ? place.radiusM : Math.round(f!.accuracy),
        spd: null,
        hdg: null,
        act: useApp.getState().activity,
        bat: b.level,
        chg: b.charging,
        // A cached fix keeps its own time: friends must not see a minutes-old position as current.
        t: place ? now : f!.t,
        prec: 'p',
      };
      // Coarse by default; a place match keeps the place's own position so friends read "At <place>".
      const out = place ? p : (coarsenForPolicy(p, { ...DEFAULT_SHARING, location: 'approx' }) ?? p);
      await this.publish(out);
      this.plan.sent(now);
    } finally {
      this.busy = false;
    }
  }
}
