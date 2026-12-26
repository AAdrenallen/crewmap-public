import { AppState } from 'react-native';
import { platform } from '@crewmap/platform';
import { hubScore } from '@crewmap/p2p';
import { LINK_BOOST, linkPlan, presenceFreshAt, type LinkPeer } from '@crewmap/shared/location';
import type { Place } from '@crewmap/shared/places';
import type { Crews } from './crews';
import * as db from './db';
import { useApp } from './store';

const BULK_KEY = 'linkBoost.lastBulk';
/** Fix / friends changes re-plan at most this often (no timer of its own: L10). */
const REPLAN_GAP_MS = 30_000;

/**
 * D135 driver. Event-driven (network, battery, own fix, friends' presence, settings), no timer:
 * - home Wi-Fi (at a place flagged home, on Wi-Fi): warm direct links to housemates, plus a bulk catch-up once per stay;
 * - group hub: battery / charger / Wi-Fi for hub election, and the crewmates right beside me to dial.
 * Off home Wi-Fi the plan has no warm links and no bulk sync, so cellular behaviour is unchanged.
 */
export class LinkBoost {
  private wifi = false;
  private battery: { level: number | null; charging: boolean } = { level: null, charging: false };
  private lastPlanAt = 0;
  private lastBulkAt = 0;
  private offs: (() => void)[] = [];
  private lastKey = '';
  private stopped = false;
  /** One deferred re-plan after a change inside the gap (only after an event; cleared on stop). */
  private pending: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly crews: Crews,
    private readonly places: () => Place[],
    /** Send what the dead-zone outbox holds (part of the bulk catch-up). */
    private readonly flushOutbox: () => void,
  ) {}

  async start(): Promise<void> {
    this.lastBulkAt = await db.kvGet<number>(BULK_KEY, 0);
    const net = await platform.power.network().catch(() => null);
    this.wifi = net?.wifi ?? false;
    this.battery = await platform.power.battery().catch(() => this.battery);
    if (this.stopped) return;
    this.offs.push(
      platform.power.onNetwork(() => {
        void platform.power
          .network()
          .then((n) => {
            if (n.wifi === this.wifi) return;
            this.wifi = n.wifi;
            this.refresh(true);
          })
          .catch(() => undefined);
      }),
      platform.power.onBattery((b) => {
        this.battery = b;
        this.refresh(true);
      }),
      useApp.subscribe((st, prev) => {
        if (st.fix !== prev.fix || st.friends !== prev.friends || st.driving !== prev.driving || st.nav?.active !== prev.nav?.active) {
          this.refresh(false);
        }
      }),
    );
    if (platform.os === 'ios') {
      const appSub = AppState.addEventListener('change', () => this.refresh(true));
      this.offs.push(() => appSub.remove());
    }
    this.refresh(true);
  }

  stop(): void {
    this.stopped = true;
    if (this.pending) clearTimeout(this.pending);
    this.pending = null;
    for (const o of this.offs) o();
    this.offs = [];
    // Nobody owns the lists any more: drop warm and near links.
    if (this.lastKey) {
      this.lastKey = '';
      const status = { bat: this.battery.level, chg: this.battery.charging, wifi: this.wifi, bgStable: platform.os === 'android' };
      this.crews.applyLinks({ groupHub: false, status, warm: [], near: [] });
    }
  }

  /** Re-plan now (`force`) or when the last plan is older than the gap. */
  refresh(force: boolean): void {
    const now = Date.now();
    if (this.stopped) return;
    if (!force && now - this.lastPlanAt < REPLAN_GAP_MS) {
      this.pending ??= setTimeout(() => {
        this.pending = null;
        this.refresh(true);
      }, this.lastPlanAt + REPLAN_GAP_MS - now);
      return;
    }
    if (this.pending) clearTimeout(this.pending);
    this.pending = null;
    this.lastPlanAt = now;
    const st = useApp.getState();
    const s = st.settings;
    const me = st.me?.deviceId;
    const fix = st.fix;
    const friends: LinkPeer[] = [];
    for (const [id, f] of Object.entries(st.friends)) {
      const p = f.presence;
      if (!p || f.paused || p.prec !== 'p') continue;
      friends.push({ id, lat: p.lat, lng: p.lng, acc: p.acc, freshAt: presenceFreshAt(p) });
    }
    const iosBgIdle = platform.os === 'ios' && AppState.currentState !== 'active' && !st.driving && !st.nav?.active;
    const allowGroupHub = s.groupHub && !iosBgIdle;
    const plan = linkPlan({
      homeBoost: s.homeWifiBoost && !iosBgIdle,
      groupHub: allowGroupHub,
      wifi: this.wifi,
      me: fix ? { lat: fix.lat, lng: fix.lng, acc: fix.accuracy } : null,
      friends,
      places: this.places().filter((p) => !me || p.owner === me),
      now,
      lastBulkAt: this.lastBulkAt,
    });
    const status = { bat: this.battery.level, chg: this.battery.charging, wifi: this.wifi, bgStable: platform.os === 'android' };
    // Only changes reach the routers (each crew filters the lists to its own members).
    const key = JSON.stringify([allowGroupHub, hubScore(status), plan.warm, plan.near]);
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.crews.applyLinks({ groupHub: allowGroupHub, status, warm: plan.warm, near: plan.near });
    }
    // Used up only when a crew could run it; a narrowed radio runs it on the next widen (engine reopenRadio).
    if (plan.bulk && this.crews.bulkCatchUp(LINK_BOOST.bulkReplayS)) {
      this.lastBulkAt = now;
      void db.kvSet(BULK_KEY, now);
      this.flushOutbox();
    }
  }
}
