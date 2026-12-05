/**
 * Arrive together (D115), pure. The organizer of a meet-up (D86) fixes one arrival time; every phone, the organizer's
 * included, works out its own "leave at" from its own fix and a traffic-aware drive time to the spot. Nothing with a
 * position goes back on the wire: the only things shared are the arrival time (organizer → joined members) and each
 * member's coarse departure status (member → organizer → everyone), so D86's "positions are wiped at the pick" holds.
 *
 * Everything time-related is absolute epoch ms on the receiving phone's clock; phones are NTP-synced and a skewed
 * clock only shifts that phone's own reminders.
 */

/** Tunables (one place; tested in converge.test.ts). */
export const CONVERGE = {
  /** Default arrival: pick time + slowest drive + this, rounded up to `roundMs`. */
  prepS: 10 * 60,
  roundMs: 5 * 60_000,
  /** Time to park and walk in, added to every drive time. */
  parkS: 2 * 60,
  /** Earliest arrival the organizer may set: now + slowest drive + this (nobody is asked to be late by design). */
  minLeadS: 2 * 60,
  /** Latest arrival the organizer may set, and the cap a receiver accepts. */
  maxAheadMs: 12 * 3_600_000,
  /** "Leave soon" window and the first reminder. */
  soonS: 5 * 60,
  /** Arriving within this of the time still counts as on time. */
  graceS: 2 * 60,
  /** A leave time or lateness that moved by at least this is re-announced (status op, reminders rescheduled). */
  shiftS: 2 * 60,
  /** Departed: moved this far from where I was when the plan was made, or driving. */
  departedM: 300,
  /** Arrived: within this of the spot. */
  arrivedM: 150,
  /** Drive time refresh cadence by time until leaving (ms): far / mid / near / last minutes. */
  refreshFarMs: 15 * 60_000,
  refreshMidMs: 5 * 60_000,
  refreshNearMs: 2 * 60_000,
  refreshLastMs: 60_000,
  /** Use a departure-time (historic + live) route when leaving is further away than this. */
  departAtMinS: 30 * 60,
  /** A drive time older than this is not trusted for "on time" claims. */
  etaStaleMs: 20 * 60_000,
  /** The plan ends this long after the arrival time if nobody arrived (forgotten meet-up). */
  endAfterMs: 2 * 3_600_000,
  /** Straight-line fallback speed (m/s) and detour factor when no routed drive time exists. */
  fallbackMps: 13.9,
  fallbackDetour: 1.35,
} as const;

export type ConvergeTh = typeof CONVERGE;

/** Where one person is in the plan. */
export type LeavePhase = 'later' | 'soon' | 'now' | 'late' | 'enroute' | 'arrived' | 'unknown';

export interface LeavePlan {
  phase: LeavePhase;
  /** When to leave (ms), null when the drive time is unknown or the person is already moving or there. */
  leaveAt: number | null;
  /** Predicted arrival when leaving at `leaveAt` (or now, if late / en route). */
  arriveAt: number | null;
  /** Predicted lateness in whole minutes (0 when on time). */
  lateMin: number;
  /** The drive time was an estimate (straight line) or is older than `etaStaleMs`. */
  approx: boolean;
}

const ceilTo = (t: number, step: number) => Math.ceil(t / step) * step;

/** The arrival time the organizer starts with: everyone can make it, rounded up to the next 5 minutes. */
export function defaultArrival(driveS: readonly (number | null)[], now: number, th: ConvergeTh = CONVERGE): number {
  const known = driveS.filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s >= 0);
  const slowest = known.length ? Math.max(...known) : 0;
  return ceilTo(now + (slowest + th.parkS + th.prepS) * 1000, th.roundMs);
}

/** Bounds for the organizer's arrival time: [earliest everyone can make, now + 12 h], both on the 5 min grid. */
export function arrivalBounds(driveS: readonly (number | null)[], now: number, th: ConvergeTh = CONVERGE): { min: number; max: number } {
  const known = driveS.filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s >= 0);
  const slowest = known.length ? Math.max(...known) : 0;
  const min = ceilTo(now + (slowest + th.parkS + th.minLeadS) * 1000, th.roundMs);
  return { min, max: Math.max(min, Math.floor((now + th.maxAheadMs) / th.roundMs) * th.roundMs) };
}

/** Organizer nudges the time by `deltaMin` (±5 / +15…), clamped to the bounds and kept on the grid. */
export function shiftArrival(at: number, deltaMin: number, bounds: { min: number; max: number }, th: ConvergeTh = CONVERGE): number {
  const next = Math.round((at + deltaMin * 60_000) / th.roundMs) * th.roundMs;
  return Math.min(bounds.max, Math.max(bounds.min, next));
}

/** Straight-line drive time estimate (s) when no routed time exists. */
export function fallbackDriveS(distanceM: number, th: ConvergeTh = CONVERGE): number {
  return Math.round((Math.max(0, distanceM) * th.fallbackDetour) / th.fallbackMps);
}

export interface PlanInput {
  /** Target arrival (ms). */
  at: number;
  now: number;
  /** Drive time to the spot from where I am now (s); null when unknown. */
  driveS: number | null;
  /** When `driveS` was computed (ms). */
  driveAt: number | null;
  /** `driveS` is a straight-line estimate. */
  driveApprox?: boolean;
  /** I am already on my way (driving, navigating to it, or moved away from the plan's start). */
  moving: boolean;
  /** I am at the spot. */
  arrived: boolean;
}

/**
 * My plan right now. Never shows a leave time in the past: once it has passed the phase is 'now' (still on time
 * within the grace) or 'late' with the minutes.
 */
export function leavePlan(i: PlanInput, th: ConvergeTh = CONVERGE): LeavePlan {
  if (i.arrived) return { phase: 'arrived', leaveAt: null, arriveAt: null, lateMin: 0, approx: false };
  const valid = typeof i.driveS === 'number' && Number.isFinite(i.driveS) && i.driveS >= 0;
  if (!valid) return { phase: i.moving ? 'enroute' : 'unknown', leaveAt: null, arriveAt: null, lateMin: 0, approx: true };
  const approx = !!i.driveApprox || i.driveAt === null || i.now - i.driveAt > th.etaStaleMs;
  const needS = i.driveS! + th.parkS;
  const arriveIfNow = i.now + needS * 1000;
  const lateMin = Math.max(0, Math.ceil((arriveIfNow - i.at - th.graceS * 1000) / 60_000));
  // Already on the way: 'enroute', with the lateness if any ("On the way · ~6 min late").
  if (i.moving) return { phase: 'enroute', leaveAt: null, arriveAt: arriveIfNow, lateMin, approx };
  const leaveAt = i.at - needS * 1000;
  const untilS = (leaveAt - i.now) / 1000;
  if (lateMin > 0) return { phase: 'late', leaveAt: null, arriveAt: arriveIfNow, lateMin, approx };
  if (untilS <= 0) return { phase: 'now', leaveAt: null, arriveAt: arriveIfNow, lateMin: 0, approx };
  return { phase: untilS <= th.soonS ? 'soon' : 'later', leaveAt, arriveAt: i.at, lateMin: 0, approx };
}

/** How long until the next drive-time refresh, given the plan (ms). Null = no refresh (arrived / unknown start). */
export function refreshEveryMs(p: LeavePlan, now: number, th: ConvergeTh = CONVERGE): number | null {
  if (p.phase === 'arrived') return null;
  if (p.phase === 'enroute' || p.phase === 'now' || p.phase === 'late') return th.refreshNearMs;
  if (p.leaveAt === null) return th.refreshMidMs;
  const untilS = (p.leaveAt - now) / 1000;
  if (untilS > 60 * 60) return th.refreshFarMs;
  if (untilS > 15 * 60) return th.refreshMidMs;
  if (untilS > th.soonS) return th.refreshNearMs;
  return th.refreshLastMs;
}

/** A routed drive time is due: never fetched, or older than the cadence. */
export function refreshDue(p: LeavePlan, driveAt: number | null, now: number, th: ConvergeTh = CONVERGE): boolean {
  const every = refreshEveryMs(p, now, th);
  if (every === null) return false;
  return driveAt === null || now - driveAt >= every;
}

/** Ask the router for a departure-time route (historic + live traffic) instead of "now". */
export function useDepartAt(p: LeavePlan, now: number, th: ConvergeTh = CONVERGE): number | null {
  return p.leaveAt !== null && (p.leaveAt - now) / 1000 > th.departAtMinS ? p.leaveAt : null;
}

export interface Reminder {
  id: string;
  at: number;
  kind: 'soon' | 'go';
}

/** Local reminders for my plan (future only): "leave in 5 min" and "leave now". Stable ids so a reschedule replaces. */
export function reminders(planId: string, p: LeavePlan, now: number, th: ConvergeTh = CONVERGE): Reminder[] {
  if ((p.phase !== 'later' && p.phase !== 'soon') || p.leaveAt === null) return [];
  const out: Reminder[] = [];
  const soonAt = p.leaveAt - th.soonS * 1000;
  if (soonAt > now) out.push({ id: `${planId}:soon`, at: soonAt, kind: 'soon' });
  if (p.leaveAt > now) out.push({ id: `${planId}:go`, at: p.leaveAt, kind: 'go' });
  return out;
}

/** The reminders must be rescheduled: a time moved by at least `shiftS`, or the set changed. */
export function remindersChanged(prev: readonly Reminder[], next: readonly Reminder[], th: ConvergeTh = CONVERGE): boolean {
  if (prev.length !== next.length) return true;
  return next.some((r, i) => r.id !== prev[i]!.id || Math.abs(r.at - prev[i]!.at) >= th.shiftS * 1000);
}

/** What a member tells the others: phase + times, no position. */
export interface ConvergeStatus {
  phase: LeavePhase;
  leaveAt: number | null;
  lateMin: number;
  /** When this status was taken (sender's clock). */
  t: number;
}

export const statusOf = (p: LeavePlan, now: number): ConvergeStatus => ({ phase: p.phase, leaveAt: p.leaveAt, lateMin: p.lateMin, t: now });

/** Send a new status: first one, phase changed, lateness changed, or leave time moved by ≥ `shiftS`. */
export function statusChanged(prev: ConvergeStatus | null, next: ConvergeStatus, th: ConvergeTh = CONVERGE): boolean {
  if (!prev) return true;
  if (prev.phase !== next.phase || prev.lateMin !== next.lateMin) return true;
  if ((prev.leaveAt === null) !== (next.leaveAt === null)) return true;
  return prev.leaveAt !== null && next.leaveAt !== null && Math.abs(prev.leaveAt - next.leaveAt) >= th.shiftS * 1000;
}

const PHASES: readonly LeavePhase[] = ['later', 'soon', 'now', 'late', 'enroute', 'arrived', 'unknown'];

/** Validate a status from the wire. */
export function parseStatus(raw: unknown, sentAt: number, at: number, th: ConvergeTh = CONVERGE): ConvergeStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.phase !== 'string' || !PHASES.includes(o.phase as LeavePhase)) return null;
  const lateMin = typeof o.lateMin === 'number' && Number.isFinite(o.lateMin) ? Math.min(24 * 60, Math.max(0, Math.round(o.lateMin))) : 0;
  let leaveAt: number | null = null;
  if (typeof o.leaveAt === 'number' && Number.isFinite(o.leaveAt)) {
    // A leave time after the arrival or absurdly early is dropped, not trusted.
    if (o.leaveAt <= at && o.leaveAt >= at - th.maxAheadMs) leaveAt = o.leaveAt;
  }
  return { phase: o.phase as LeavePhase, leaveAt, lateMin, t: sentAt };
}

/** Phase order for the organizer list: who needs attention first. */
const RANK: Record<LeavePhase, number> = { late: 0, now: 1, soon: 2, unknown: 3, later: 4, enroute: 5, arrived: 6 };

export function sortStatuses<T extends { status: ConvergeStatus | null }>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => {
    const ra = a.status ? RANK[a.status.phase] : 3;
    const rb = b.status ? RANK[b.status.phase] : 3;
    if (ra !== rb) return ra - rb;
    return (a.status?.leaveAt ?? Infinity) - (b.status?.leaveAt ?? Infinity);
  });
}

/** The plan is over: everyone arrived, or long past the time. */
export function planOver(at: number, now: number, everyoneArrived: boolean, th: ConvergeTh = CONVERGE): boolean {
  return everyoneArrived || now > at + th.endAfterMs;
}

/** Accept an arrival time from the wire: finite, after the op's own time, within the cap. */
export function validArrival(at: unknown, opT: number, th: ConvergeTh = CONVERGE, afterOk = false): at is number {
  if (typeof at !== 'number' || !Number.isFinite(at) || at - opT > th.maxAheadMs) return false;
  return afterOk ? at >= opT - th.endAfterMs : at > opT;
}

/** What to say for a plan or status: an i18n key and its values (times as epoch ms, formatted by the caller). */
export interface PhaseText {
  key: 'conv.leaveAt' | 'conv.leaveIn' | 'conv.leaveNow' | 'conv.late' | 'conv.onWay' | 'conv.onWayLate' | 'conv.arrived' | 'conv.noTime' | 'conv.notLeft';
  min?: number;
  time?: number;
  /** Prefix the time with "~" (estimate). */
  approx?: boolean;
}

/**
 * Text for a plan or a status. `self`: my own plan (leave time and countdown). Otherwise someone else's: the
 * organizer sees leave times (`withTimes`), members only phases and lateness.
 */
export function phaseText(s: { phase: LeavePhase; leaveAt: number | null; lateMin: number; approx?: boolean }, now: number, o: { self?: boolean; withTimes?: boolean } = {}): PhaseText {
  switch (s.phase) {
    case 'arrived':
      return { key: 'conv.arrived' };
    case 'enroute':
      return s.lateMin > 0 ? { key: 'conv.onWayLate', min: s.lateMin } : { key: 'conv.onWay' };
    case 'late':
      return { key: 'conv.late', min: Math.max(1, s.lateMin) };
    case 'now':
      return o.self ? { key: 'conv.leaveNow' } : { key: 'conv.notLeft' };
    case 'soon':
    case 'later': {
      if (s.leaveAt === null) return o.self ? { key: 'conv.noTime' } : { key: 'conv.notLeft' };
      if (o.self && s.phase === 'soon' && s.leaveAt > now) return { key: 'conv.leaveIn', min: Math.max(1, Math.ceil((s.leaveAt - now) / 60_000)) };
      // A stale status (app killed, offline) never shows a leave time already past.
      if (s.leaveAt <= now) return o.self ? { key: 'conv.leaveNow' } : { key: 'conv.notLeft' };
      if (o.self || o.withTimes) return { key: 'conv.leaveAt', time: s.leaveAt, approx: !!s.approx };
      return { key: 'conv.notLeft' };
    }
    default:
      return o.self ? { key: 'conv.noTime' } : { key: 'conv.notLeft' };
  }
}

// --- organizer state (pure; the app persists it) ----------------------------------------------------------------------

export interface HostState {
  id: string;
  at: number;
  /** Op time of the last arrival time sent. */
  atT: number;
  members: string[];
  statuses: Record<string, ConvergeStatus | null>;
  /** Members already flagged late to the organizer (one notice each until the time moves). */
  lateNoticed: string[];
}

/** A member this late (min) is worth one notice to the organizer. */
export const LATE_NOTICE_MIN = 5;

/**
 * A member's op for the plan I host. 'status': newest wins (relay catch-up can reorder); 'decline': the member leaves
 * the plan. `lateNotice` is the member to flag once (≥ 5 min late, on the way or not).
 */
export function hostReceive(
  h: HostState,
  from: string,
  op: { op: string; id: string; s?: ConvergeStatus },
): { h: HostState; mine: boolean; changed: boolean; lateNotice: string | null } {
  const none = { h, mine: false, changed: false, lateNotice: null };
  if (op.id !== h.id || !h.members.includes(from)) return none;
  if (op.op === 'decline') {
    const { [from]: _gone, ...statuses } = h.statuses;
    return { h: { ...h, members: h.members.filter((m) => m !== from), statuses }, mine: true, changed: true, lateNotice: null };
  }
  if (op.op !== 'status' || !op.s) return none;
  const prev = h.statuses[from] ?? null;
  if (prev && prev.t >= op.s.t) return { ...none, mine: true };
  const next: HostState = { ...h, statuses: { ...h.statuses, [from]: op.s } };
  let lateNotice: string | null = null;
  if ((op.s.phase === 'late' || op.s.phase === 'enroute') && op.s.lateMin >= LATE_NOTICE_MIN && !h.lateNoticed.includes(from)) {
    next.lateNoticed = [...h.lateNoticed, from];
    lateNotice = from;
  }
  return { h: next, mine: true, changed: true, lateNotice };
}

/** The organizer moves the time: op time strictly increases, late notices re-arm. */
export function hostSetTime(h: HostState, at: number, now: number): HostState {
  return { ...h, at, atT: Math.max(now, h.atT + 1), lateNoticed: [] };
}

/**
 * The roster members receive: the organizer's own status and everyone's, phase + lateness only (leave times are
 * stripped: they would tell members how far the others are). Op time after the last arrival-time op.
 */
export function rosterOp(h: HostState, me: string | null, myStatus: ConvergeStatus | null, now: number): { v: 1; op: 'roster'; id: string; t: number; at: number; list: { who: string; s: ConvergeStatus | null }[] } {
  const coarse = (s: ConvergeStatus | null): ConvergeStatus | null => (s ? { phase: s.phase, leaveAt: null, lateMin: s.lateMin, t: s.t } : null);
  const list = [...(me ? [{ who: me, s: coarse(myStatus) }] : []), ...h.members.map((m) => ({ who: m, s: coarse(h.statuses[m] ?? null) }))];
  return { v: 1, op: 'roster', id: h.id, t: Math.max(now, h.atT + 1), at: h.at, list };
}
