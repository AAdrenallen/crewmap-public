import { create } from 'zustand';
import { haversineM, type LatLng } from '@crewmap/shared/geo';
import { t } from '@crewmap/shared/i18n';
import {
  CONVERGE,
  fallbackDriveS,
  hostReceive,
  hostSetTime,
  leavePlan,
  planOver,
  refreshDue,
  reminders,
  remindersChanged,
  rosterOp,
  statusChanged,
  statusOf,
  useDepartAt,
  type ConvergeStatus,
  type HostState,
  type LeavePlan,
  type MeetInvite,
  type MeetOp,
  type Reminder,
} from '@crewmap/shared/meetup';
import { formatClock } from '@crewmap/shared/units';
import { budgetLevel } from './apiBudget';
import { kvGet, kvSet } from './db';
import { recordError } from './errorLog';
import { hasMapboxToken, driveTimeS } from './mapbox';
import { cancelNotif, notify, notifyAt } from './notify';
import { useApp } from './store';

/**
 * Arrive together (D115) on the phone. One plan per meet-up with an arrival time: the one I host (organizer) and any
 * placed invite that carries a time. For each, this phone alone works out when I must leave, from my own fix and a
 * traffic-aware drive time (navigation's remaining time when I am navigating there; else a lean Directions call on the
 * D115 cadence, budget-gated; else a straight-line estimate flagged "~"). It schedules "leave in 5 min" / "leave now"
 * reminders, and reports only my phase and leave time to the organizer, who relays phase + lateness (never leave
 * times, never positions) to the members. No position ever goes on the wire after the pick (D86 holds).
 */

const HOST_KEY = 'converge.host.v1';
const TICK_MS = 30_000;
/** Coalesce roster relays: at most one per this window. */
const ROSTER_MIN_MS = 10_000;

export interface HostPlan extends HostState {
  place: { name: string; lat: number; lng: number };
  /** Slowest drive time at the pick (s): the time can never be moved earlier than everyone can make it. */
  slowestS: number;
}

/** My side of one plan (memory only). */
interface Track {
  start: LatLng | null;
  driveS: number | null;
  driveAt: number | null;
  driveApprox: boolean;
  inFlight: boolean;
  sent: ConvergeStatus | null;
  reminders: Reminder[];
  retryAt: number;
}

export interface MyPlanView {
  plan: LeavePlan;
  at: number;
}

interface ConvergeView {
  host: HostPlan | null;
  /** My plan per meet-up id (host and invites). */
  mine: Record<string, MyPlanView>;
}

export const useConverge = create<ConvergeView>(() => ({ host: null, mine: {} }));

type Send = (to: string, op: MeetOp) => Promise<boolean>;

export class Converge {
  private timer: ReturnType<typeof setInterval> | null = null;
  private tracks = new Map<string, Track>();
  private rosterAt = 0;
  private rosterTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: Send,
    private readonly invites: () => readonly MeetInvite[],
  ) {}

  async start(): Promise<void> {
    const host = await kvGet<HostPlan | null>(HOST_KEY, null);
    if (host && !planOver(host.at, Date.now(), false)) useConverge.setState({ host });
    else if (host) void kvSet(HOST_KEY, null);
    this.sync();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.rosterTimer) clearTimeout(this.rosterTimer);
    this.rosterTimer = null;
  }

  /** Delete account / wipe: forget everything, cancel reminders. */
  reset(): void {
    for (const id of [...this.tracks.keys()]) this.drop(id);
    for (const e of this.invites()) this.drop(e.id);
    this.stop();
    useConverge.setState({ host: null, mine: {} });
    void kvSet(HOST_KEY, null);
  }

  // --- organizer -----------------------------------------------------------------------------------------------------

  /** I picked the spot with an arrival time: start hosting. */
  host(id: string, place: HostPlan['place'], at: number, atT: number, members: readonly string[], slowestS: number): void {
    // One hosted plan at a time: the previous one is ended for its members.
    const old = useConverge.getState().host;
    if (old && old.id !== id) void this.end();
    const statuses: HostPlan['statuses'] = {};
    for (const m of members) statuses[m] = null;
    this.setHost({ id, place, at, atT, members: [...members], slowestS, statuses, lateNoticed: [] });
    this.sync();
  }

  /** Move the arrival time (already clamped by the caller); members are told, everyone's plan recomputes. */
  async setTime(at: number): Promise<void> {
    const h = useConverge.getState().host;
    if (!h || at === h.at) return;
    const next = { ...h, ...hostSetTime(h, at, Date.now()) };
    this.setHost(next);
    // New time: reminders and statuses are recomputed now.
    this.sync();
    await Promise.all(next.members.map((m) => this.send(m, { v: 1, op: 'time', id: next.id, t: next.atT, at })));
  }

  /** Stop hosting: members are told (their cards close), reminders cancelled. */
  async end(): Promise<void> {
    const h = useConverge.getState().host;
    if (!h) return;
    this.setHost(null);
    this.sync();
    const op: MeetOp = { v: 1, op: 'cancel', id: h.id, t: Date.now() };
    await Promise.all(h.members.map((m) => this.send(m, op)));
  }

  /** A member's status or leave (decline) for the plan I host. True when it was for my plan. */
  onMemberOp(from: string, op: MeetOp): boolean {
    const h = useConverge.getState().host;
    if (!h || (op.op !== 'status' && op.op !== 'decline')) return false;
    const r = hostReceive(h, from, op);
    if (!r.mine) return false;
    if (!r.changed) return true;
    this.setHost({ ...h, ...r.h });
    if (r.lateNotice && op.op === 'status') {
      const name = useApp.getState().allFriends[r.lateNotice]?.profile.name ?? '';
      if (name) void notify(t('conv.lateNotice', { name, min: String(op.s.lateMin) }), h.place.name, { silent: true });
    }
    this.relaySoon();
    return true;
  }

  private setHost(h: HostPlan | null): void {
    useConverge.setState({ host: h });
    void kvSet(HOST_KEY, h).catch(() => undefined);
  }

  /** Members get everyone's phase + lateness (no leave times, no positions), coalesced. */
  private relaySoon(): void {
    if (this.rosterTimer) return;
    const wait = Math.max(0, this.rosterAt + ROSTER_MIN_MS - Date.now());
    this.rosterTimer = setTimeout(() => {
      this.rosterTimer = null;
      void this.relay();
    }, wait);
  }

  private async relay(): Promise<void> {
    const h = useConverge.getState().host;
    if (!h) return;
    const now = Date.now();
    this.rosterAt = now;
    const mine = useConverge.getState().mine[h.id];
    const op = rosterOp(h, useApp.getState().me?.deviceId ?? null, mine ? statusOf(mine.plan, now) : null, now);
    await Promise.all(h.members.map((m) => this.send(m, op)));
  }

  // --- every plan I am in --------------------------------------------------------------------------------------------

  /** Plans changed (pick, time, invite, dismiss): recompute now and keep the timer only while plans exist. */
  sync(): void {
    void this.tick();
    const any = this.plans().length > 0;
    if (any && !this.timer) this.timer = setInterval(() => void this.tick(), TICK_MS);
    else if (!any && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private plans(): { id: string; to: string | null; place: LatLng & { name: string }; at: number }[] {
    const out: { id: string; to: string | null; place: LatLng & { name: string }; at: number }[] = [];
    const h = useConverge.getState().host;
    if (h) out.push({ id: h.id, to: null, place: h.place, at: h.at });
    for (const e of this.invites()) {
      if (e.state === 'placed' && e.place && e.at !== undefined) out.push({ id: e.id, to: e.from, place: e.place, at: e.at });
    }
    return out;
  }

  private cleared = new Set<string>();

  private drop(id: string): void {
    this.tracks.delete(id);
    this.cleared.add(id);
    for (const k of ['soon', 'go']) void cancelNotif(`${id}:${k}`);
  }

  private ticking = false;
  private again = false;

  /** One tick at a time; a tick asked for while one runs runs right after it. */
  private async tick(): Promise<void> {
    if (this.ticking) {
      this.again = true;
      return;
    }
    this.ticking = true;
    try {
      do {
        this.again = false;
        await this.tickOnce();
      } while (this.again);
    } finally {
      this.ticking = false;
    }
  }

  private async tickOnce(): Promise<void> {
    const now = Date.now();
    const s = useApp.getState();
    const fix = s.fix;
    const plans = this.plans();
    const live = new Set(plans.map((p) => p.id));
    // Plans gone (dismissed, cancelled, expired): cancel their reminders and forget them.
    for (const id of [...this.tracks.keys()]) {
      if (live.has(id)) continue;
      this.drop(id);
    }
    // After a restart the tracks are gone but the OS still holds the schedule: closed cards cancel by stable id.
    for (const e of this.invites()) if (e.state !== 'placed' && !this.cleared.has(e.id)) this.drop(e.id);
    const mine: Record<string, MyPlanView> = {};
    let hostChanged = false;
    for (const p of plans) {
      let tr = this.tracks.get(p.id);
      if (!tr) {
        tr = { start: fix ? { lat: fix.lat, lng: fix.lng } : null, driveS: null, driveAt: null, driveApprox: true, inFlight: false, sent: null, reminders: [], retryAt: 0 };
        this.tracks.set(p.id, tr);
      }
      if (!tr.start && fix) tr.start = { lat: fix.lat, lng: fix.lng };
      const navThere = !!s.nav?.active && haversineM(s.nav.destination, p.place) <= CONVERGE.arrivedM * 2;
      const arrived = !!fix && haversineM(fix, p.place) <= CONVERGE.arrivedM;
      const moved = !!fix && !!tr.start && haversineM(fix, tr.start) > CONVERGE.departedM && haversineM(fix, p.place) < haversineM(tr.start, p.place);
      // Driving counts only toward the spot (an errand hours before is not "on the way").
      const closer = !!fix && !!tr.start && haversineM(fix, p.place) < haversineM(tr.start, p.place) - CONVERGE.departedM / 2;
      const moving = !arrived && (navThere || moved || (s.driving && closer));
      // Navigating there: the live remaining time is free and best.
      if (navThere && s.nav?.progress) {
        tr.driveS = s.nav.progress.remainingS;
        tr.driveAt = now;
        tr.driveApprox = false;
      }
      let plan = leavePlan({ at: p.at, now, driveS: tr.driveS, driveAt: tr.driveAt, driveApprox: tr.driveApprox, moving, arrived });
      if (!navThere && fix && !arrived && !tr.inFlight && now >= tr.retryAt && refreshDue(plan, tr.driveAt, now)) void this.refreshDrive(p, tr, fix, plan, now);
      // Straight-line estimate until the first routed time arrives (flagged "~" in the UI).
      if (tr.driveS === null && fix) {
        plan = leavePlan({ at: p.at, now, driveS: fallbackDriveS(haversineM(fix, p.place)), driveAt: now, driveApprox: true, moving, arrived });
      }
      mine[p.id] = { plan, at: p.at };
      await this.remind(p, tr, plan, now);
      const st = statusOf(plan, now);
      // Ghost mode stops statuses: a leave time tracks my drive time to the spot.
      if (p.to && s.settings.ghost) continue;
      if (statusChanged(tr.sent, st)) {
        const prev = tr.sent;
        tr.sent = st;
        if (p.to) void this.send(p.to, { v: 1, op: 'status', id: p.id, t: now, s: st }).then((ok) => { if (!ok && tr.sent === st) tr.sent = prev; });
        else hostChanged = true;
      }
    }
    useConverge.setState({ mine });
    // After the store holds my new plan, so the roster carries my current status.
    if (hostChanged) this.relaySoon();
    // The hosted plan ends when everyone arrived or long past the time.
    const h = useConverge.getState().host;
    if (h) {
      const all = mine[h.id]?.plan.phase === 'arrived' && h.members.every((m) => h.statuses[m]?.phase === 'arrived');
      if (planOver(h.at, now, all)) {
        this.setHost(null);
        this.sync();
      }
    }
  }

  private async refreshDrive(p: { place: LatLng }, tr: Track, fix: LatLng, plan: LeavePlan, now: number): Promise<void> {
    // No routed time possible: the straight-line estimate stands, and the next tick tries again.
    if (!useApp.getState().online || !hasMapboxToken() || budgetLevel('directions') === 'off') return;
    tr.inFlight = true;
    // No route or an error: wait 5 min before the next attempt (directions budget is shared with navigation).
    tr.retryAt = Date.now() + 5 * 60_000;
    try {
      const s = await driveTimeS(fix, p.place, useDepartAt(plan, now));
      if (s !== null) {
        tr.driveS = s;
        tr.driveAt = Date.now();
        tr.driveApprox = false;
        void this.tick();
      }
    } catch (e) {
      recordError('js', e);
    } finally {
      tr.inFlight = false;
    }
  }

  private async remind(p: { id: string; place: { name: string }; at: number }, tr: Track, plan: LeavePlan, now: number): Promise<void> {
    const next = reminders(p.id, plan, now);
    if (!remindersChanged(tr.reminders, next)) return;
    // A reminder whose time passed has fired: leave it on screen (only a plan ending dismisses it).
    for (const r of tr.reminders) if (!next.some((x) => x.id === r.id) && r.at > now) await cancelNotif(r.id, false);
    tr.reminders = next;
    for (const r of next) {
      const title = r.kind === 'soon' ? t('conv.remindSoon', { place: p.place.name }) : t('conv.remindGo', { place: p.place.name });
      await notifyAt(r.id, r.at, title, t('conv.arriveBy', { time: formatClock(p.at) })).catch((e: unknown) => recordError('js', e));
    }
  }
}
