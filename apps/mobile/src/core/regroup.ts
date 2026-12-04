import { create } from 'zustand';
import { openRegroup, peerSupports, type DeviceIdentity, type Incoming } from '@crewmap/p2p';
import { haversineM } from '@crewmap/shared/geo';
import { t } from '@crewmap/shared/i18n';
import { REGROUP, closeRegroup, expireRegroups, receiveStart, regroupReceive, startRegroup, withinHere, type Regroup, type RegroupOp, type RegroupSpot } from '@crewmap/shared/regroup';
import type { Crews } from './crews';
import { kvGet, kvSet } from './db';
import { recordError } from './errorLog';
import { friendContextNow } from './friendContext';
import { isAskMuted } from './friendPrefs';
import { notify } from './notify';
import { useApp } from './store';
import { notifyMode } from '../ui/drive/driveUx';

/**
 * Regroup gate on the phone (D90). Start: sealed 'regroup' to each crewmate (capability-aware). Everyone answers
 * here / on the way to everyone, so every phone shows the same live list. Auto-here rides the existing fix stream (a
 * store subscription: no extra location requests or wake-ups). Persisted so a card survives a restart; expires in 2 h.
 */
const KEY = 'regroups.v1';
const TICK_MS = 30_000;

interface View {
  list: Regroup[];
}
export const useRegroup = create<View>(() => ({ list: [] }));

const newId = () => `rg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export class Regroups {
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
  ) {}

  start(): void {
    const r = this.crews.router;
    if (!r || this.offs.length) return;
    this.offs.push(r.on('regroup', (m) => void this.onMessage(m)));
    // Auto-here: only looks at fixes that already arrive.
    this.offs.push(useApp.subscribe((s, prev) => (s.fix !== prev.fix ? this.onFix() : undefined)));
    void kvGet<Regroup[]>(KEY, []).then((saved) => {
      const have = new Set(useRegroup.getState().list.map((e) => e.id));
      const merged = [...expireRegroups(saved, Date.now()).filter((e) => !have.has(e.id)), ...useRegroup.getState().list];
      if (merged.length) this.set(merged);
      else this.syncTimer();
    });
  }

  private syncTimer(): void {
    const any = useRegroup.getState().list.length > 0;
    if (any && !this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    else if (!any && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  stop(): void {
    for (const o of this.offs) o();
    this.offs = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  reset(): void {
    useRegroup.setState({ list: [] });
    this.syncTimer();
  }

  private set(list: Regroup[]): void {
    useRegroup.setState({ list });
    this.syncTimer();
    void kvSet(KEY, list).catch(() => undefined);
  }

  private tick(): void {
    const cur = useRegroup.getState().list;
    const next = expireRegroups(cur, Date.now());
    if (next.length !== cur.length || next.some((e, i) => e !== cur[i])) this.set(next);
  }

  private crewMembers(crew: string | null): string[] {
    const all = useApp.getState().allFriends;
    return Object.values(all)
      .filter((f) => (crew ? f.crews.includes(crew) : true) && f.profile.deviceId !== this.me.deviceId)
      .map((f) => f.profile.deviceId);
  }

  /** Targets I can reach: everyone in the crew whose build is not known to lack the capability. */
  private targets(ids: readonly string[]): string[] {
    const all = useApp.getState().allFriends;
    return ids.filter((id) => peerSupports(all[id]?.presence, 'regroup') !== false && !!this.crews.companionPolicy('regroup', id));
  }

  /** Start a regroup at `spot` (null = where I am now). Returns false when there is no spot or nobody to tell. */
  async begin(spot: RegroupSpot | null, crew: string | null): Promise<boolean> {
    const fix = useApp.getState().fix;
    const at: RegroupSpot | null = spot ?? (fix ? { name: t('rg.here'), lat: fix.lat, lng: fix.lng } : null);
    if (!at) return false;
    const ids = this.crewMembers(crew).slice(0, REGROUP.maxPeople - 1);
    const to = this.targets(ids);
    if (to.length === 0) return false;
    const now = Date.now();
    const r = startRegroup(newId(), this.me.deviceId, at, [...to], now);
    this.set([...useRegroup.getState().list.filter((x) => x.ended || x.starter !== this.me.deviceId), r]);
    const op: RegroupOp = { v: 1, op: 'start', id: r.id, t: now, spot: at };
    await Promise.all(to.map((id) => this.send(id, op)));
    this.onFix();
    return true;
  }

  /** Answer for regroup `r`: I am here / on the way (with my ETA when navigating to the spot). */
  async answer(id: string, kind: 'here' | 'onway'): Promise<void> {
    const r = useRegroup.getState().list.find((x) => x.id === id && !x.ended);
    if (!r) return;
    const now = Date.now();
    const nav = useApp.getState().nav;
    const toSpot = nav?.active && nav.destination && haversineM(nav.destination, r.spot) < 250;
    const eta = toSpot ? (nav?.progress?.remainingS ?? null) : null;
    const op: RegroupOp = kind === 'here' ? { v: 1, op: 'here', id, t: now, starter: r.starter } : { v: 1, op: 'onway', id, t: now, starter: r.starter, eta };
    this.apply(r.starter, this.me.deviceId, op);
    await this.broadcast(r, op);
  }

  async close(id: string): Promise<void> {
    const r = useRegroup.getState().list.find((x) => x.id === id && x.starter === this.me.deviceId && !x.ended);
    if (!r) return;
    this.set(useRegroup.getState().list.map((x) => (x === r ? closeRegroup(r, Date.now()) : x)));
    await this.broadcast(r, { v: 1, op: 'close', id, t: Date.now(), starter: r.starter });
  }

  dismiss(id: string): void {
    this.set(useRegroup.getState().list.filter((x) => x.id !== id));
  }

  private apply(starter: string, from: string, op: RegroupOp): boolean {
    const list = useRegroup.getState().list;
    const i = list.findIndex((x) => x.id === op.id && x.starter === starter);
    if (i < 0) return false;
    const res = regroupReceive(list[i]!, from, op, Date.now());
    if (res.changed) this.set(list.map((x, k) => (k === i ? res.r : x)));
    return res.changed;
  }

  private broadcast(r: Regroup, op: RegroupOp): Promise<unknown> {
    const ids = r.members.map((m) => m.id).filter((id) => id !== this.me.deviceId);
    return Promise.all(this.targets(ids).map((id) => this.send(id, op)));
  }

  private onFix(): void {
    const fix = useApp.getState().fix;
    if (!fix || useApp.getState().settings.ghost) return;
    for (const r of useRegroup.getState().list) {
      if (r.ended) continue;
      const mine = r.members.find((m) => m.id === this.me.deviceId);
      if (mine && mine.state !== 'here' && withinHere(r.spot, { lat: fix.lat, lng: fix.lng, acc: fix.accuracy })) void this.answer(r.id, 'here');
    }
  }

  private send(to: string, op: RegroupOp): Promise<boolean> {
    return this.crews.companionSend(to, 'regroup', () => op).catch((e: unknown) => {
      recordError('js', e);
      return false;
    });
  }

  private onMessage(m: Incoming): void {
    const op = openRegroup(this.me, m.payload);
    if (!op) return;
    if (op.op === 'start') {
      const sc = new Set(useApp.getState().allFriends[m.sender]?.crews ?? []);
      const crewIds = Object.values(useApp.getState().allFriends).filter((f) => f.profile.deviceId !== m.sender && f.crews.some((c) => sc.has(c))).map((f) => f.profile.deviceId);
      const res = receiveStart(useRegroup.getState().list, m.sender, op, [this.me.deviceId, ...crewIds], Date.now());
      if (!res.added || isAskMuted(m.sender)) {
        if (res.added) {
          this.set(res.list);
          this.onFix();
        }
        return;
      }
      this.set(res.list);
      const name = useApp.getState().allFriends[m.sender]?.profile.name ?? '';
      if (!name) return;
      const { ctx, next } = friendContextNow();
      const mode = notifyMode('ask', ctx, next);
      if (mode !== 'skip') void notify(t('rg.invited', { name, place: op.spot.name || t('rg.spot') }), '', { channel: 'circle', silent: mode === 'silent', data: { type: 'friendAlert', friendId: m.sender } });
      this.onFix();
      return;
    }
    const before = useRegroup.getState().list.find((x) => x.id === op.id && x.starter === op.starter);
    if (!this.apply(op.starter, m.sender, op) || !before) return;
    const after = useRegroup.getState().list.find((x) => x.id === op.id && x.starter === op.starter);
    if (after?.ended === 'all-here' && before.ended !== 'all-here') void notify(t('rg.allHere'), after.spot.name, { channel: 'circle', silent: true, data: { type: 'friendAlert', friendId: op.starter } });
  }
}
