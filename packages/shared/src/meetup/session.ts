import { CONVERGE, parseStatus, validArrival, type ConvergeStatus } from './converge';
import { MEETUP } from './thresholds';

/**
 * Meet-up sessions (D86), pure. The organizer invites crewmates (one sealed 'meetup' message each); each invitee
 * joins with a fresh position (precision per their sharing policy toward the organizer) or declines. After answers
 * or the 2 min window, the organizer computes the fair spot, picks one of the top 3, and sends it to whoever joined.
 * Received positions live only in the organizer's memory and are wiped when the meetup is decided or cancelled.
 */

/** Precision of a joined position: exact, approximate (2 km cell), city (20 km cell). */
export type MeetPrec = 'p' | 'a' | 'c';

export interface MeetPlace {
  name: string;
  lat: number;
  lng: number;
  /** The recipient's own drive time (s) to it; null when unknown. */
  eta: number | null;
  approx: boolean;
}

export type MeetOp =
  | { v: 1; op: 'invite'; id: string; t: number; until: number }
  | { v: 1; op: 'join'; id: string; t: number; lat: number; lng: number; acc: number; prec: MeetPrec }
  | { v: 1; op: 'decline'; id: string; t: number }
  | { v: 1; op: 'cancel'; id: string; t: number }
  | { v: 1; op: 'place'; id: string; t: number; place: MeetPlace; at?: number }
  /** Arrive together (D115): the organizer moved the arrival time. */
  | { v: 1; op: 'time'; id: string; t: number; at: number }
  /** A member's departure status for the organizer (no position). */
  | { v: 1; op: 'status'; id: string; t: number; s: ConvergeStatus }
  /** The organizer relays everyone's status to the members (device ids, no positions). */
  | { v: 1; op: 'roster'; id: string; t: number; at: number; list: RosterEntry[] };

export interface RosterEntry {
  who: string;
  s: ConvergeStatus | null;
}

/** Most roster entries accepted (organizer + MEETUP.maxPeople − 1 members). */
const ROSTER_MAX = 12;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const lat = (n: unknown): n is number => finite(n) && n >= -90 && n <= 90;
const lng = (n: unknown): n is number => finite(n) && n >= -180 && n <= 180;
export const PLACE_NAME_MAX = 60;
/** Status leave times are accepted up to this far past the op time (the arrival cap). */
const MEETUP_STATUS_HORIZON_MS = 12 * 3_600_000;

/** Validate a decrypted op; unknown ops, versions and malformed fields give null (older/newer builds stay safe). */
export function parseMeetOp(raw: unknown): MeetOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || typeof o.id !== 'string' || o.id.length === 0 || o.id.length > 64 || !finite(o.t)) return null;
  const { id, t } = o as { id: string; t: number };
  switch (o.op) {
    case 'invite':
      return finite(o.until) && o.until > t ? { v: 1, op: 'invite', id, t, until: o.until } : null;
    case 'join':
      if (!lat(o.lat) || !lng(o.lng) || !finite(o.acc) || (o.prec !== 'p' && o.prec !== 'a' && o.prec !== 'c')) return null;
      return { v: 1, op: 'join', id, t, lat: o.lat, lng: o.lng, acc: Math.max(0, o.acc), prec: o.prec };
    case 'decline':
      return { v: 1, op: 'decline', id, t };
    case 'cancel':
      return { v: 1, op: 'cancel', id, t };
    case 'place': {
      const p = o.place as Record<string, unknown> | undefined;
      if (!p || typeof p.name !== 'string' || !lat(p.lat) || !lng(p.lng)) return null;
      const eta = finite(p.eta) && p.eta >= 0 ? Math.round(p.eta) : null;
      const place: MeetPlace = { name: p.name.slice(0, PLACE_NAME_MAX), lat: p.lat, lng: p.lng, eta, approx: p.approx === true };
      // Older builds send no `at`; a bad one is dropped (the place still arrives).
      return validArrival(o.at, t) ? { v: 1, op: 'place', id, t, place, at: o.at } : { v: 1, op: 'place', id, t, place };
    }
    case 'time':
      return validArrival(o.at, t) ? { v: 1, op: 'time', id, t, at: o.at } : null;
    case 'status': {
      // Arrival time is unknown to the parser here; bound leave times by the op time + cap instead.
      const s = parseStatus(o.s, t, t + MEETUP_STATUS_HORIZON_MS);
      return s ? { v: 1, op: 'status', id, t, s } : null;
    }
    case 'roster': {
      // A roster keeps flowing after the time (late / arrived) until the plan ends.
      if (!validArrival(o.at, t, CONVERGE, true) || !Array.isArray(o.list)) return null;
      const list: RosterEntry[] = [];
      for (const e of o.list.slice(0, ROSTER_MAX)) {
        if (!e || typeof e !== 'object') continue;
        const r = e as Record<string, unknown>;
        if (typeof r.who !== 'string' || r.who.length === 0 || r.who.length > 128) continue;
        list.push({ who: r.who, s: r.s == null ? null : parseStatus(r.s, t, o.at as number) });
      }
      return { v: 1, op: 'roster', id, t, at: o.at as number, list };
    }
    default:
      return null;
  }
}

// --- organizer --------------------------------------------------------------------------------------------------------

export type MemberStatus = 'waiting' | 'joined' | 'declined' | 'failed' | 'old';

export interface MeetMember {
  id: string;
  status: MemberStatus;
  /** Joined position (memory only), with the time it was taken. */
  pos?: { lat: number; lng: number; acc: number; t: number; prec: MeetPrec };
}

export type MeetPhase = 'gathering' | 'chosen' | 'cancelled';

export interface MeetOrganizing {
  id: string;
  t: number;
  until: number;
  members: MeetMember[];
  phase: MeetPhase;
  place?: MeetPlace;
}

/** New meetup: `ids` are invited, `oldIds` are on a build without meet-ups (shown, never counted). */
export function startOrganizing(id: string, ids: readonly string[], oldIds: readonly string[], now: number): MeetOrganizing {
  const seen = new Set<string>();
  const members: MeetMember[] = [];
  const add = (m: string, status: MemberStatus) => {
    if (seen.has(m)) return;
    seen.add(m);
    members.push({ id: m, status });
  };
  for (const m of ids) add(m, 'waiting');
  for (const m of oldIds) add(m, 'old');
  return { id, t: now, until: now + MEETUP.gatherMs, members, phase: 'gathering' };
}

export const inviteOp = (s: MeetOrganizing): Extract<MeetOp, { op: 'invite' }> => ({ v: 1, op: 'invite', id: s.id, t: s.t, until: s.until });

const patchMember = (s: MeetOrganizing, id: string, m: Partial<MeetMember> & { status: MemberStatus }): MeetOrganizing => ({
  ...s,
  members: s.members.map((x) => {
    if (x.id !== id) return x;
    const { pos: _pos, ...rest } = x;
    return { ...rest, ...m };
  }),
});

/** An invite could not be sent to `id` (no shared crew online, kind not allowed). */
export function markFailed(s: MeetOrganizing, id: string): MeetOrganizing {
  return s.members.some((m) => m.id === id && m.status === 'waiting') ? patchMember(s, id, { status: 'failed' }) : s;
}

/**
 * An answer from `from`. Only invited members, only while gathering, only for this meetup; a join is accepted until
 * the window (plus skew) has passed, and a second join refreshes the position.
 */
export function organizerReceive(s: MeetOrganizing, from: string, op: MeetOp, now: number): { s: MeetOrganizing; changed: boolean } {
  const same = { s, changed: false };
  if (op.id !== s.id || s.phase !== 'gathering') return same;
  const m = s.members.find((x) => x.id === from);
  if (!m || (m.status !== 'waiting' && m.status !== 'joined' && m.status !== 'failed')) return same;
  if (op.op === 'decline') return { s: patchMember(s, from, { status: 'declined' }), changed: true };
  if (op.op !== 'join' || now > s.until + MEETUP.skewMs) return same;
  // Position time on my clock: never in the future, never before the invite.
  const t = Math.max(s.t, Math.min(op.t, now));
  return { s: patchMember(s, from, { status: 'joined', pos: { lat: op.lat, lng: op.lng, acc: op.acc, t, prec: op.prec } }), changed: true };
}

export const joinedMembers = (s: MeetOrganizing): MeetMember[] => s.members.filter((m) => m.status === 'joined' && !!m.pos);

/** At least one crewmate joined: the organizer may compute (2 people). */
export const canCompute = (s: MeetOrganizing): boolean => s.phase === 'gathering' && joinedMembers(s).length > 0;

/** Nobody is still to answer. */
export const allAnswered = (s: MeetOrganizing): boolean => s.members.every((m) => m.status !== 'waiting');

/** Seconds left in the answer window (0 when over). */
export const secondsLeft = (s: MeetOrganizing, now: number): number => Math.max(0, Math.ceil((s.until - now) / 1000));

/** The organizer picked a spot: positions are wiped, the place kept for the card. */
export function choose(s: MeetOrganizing, place: MeetPlace): MeetOrganizing {
  return { ...s, phase: 'chosen', place, members: s.members.map(({ pos: _p, ...m }) => m) };
}

export function cancelOrganizing(s: MeetOrganizing): MeetOrganizing {
  return { ...s, phase: 'cancelled', members: s.members.map(({ pos: _p, ...m }) => m) };
}

// --- invitee ----------------------------------------------------------------------------------------------------------

export type InviteState = 'pending' | 'joined' | 'declined' | 'expired' | 'cancelled' | 'placed' | 'dismissed';

export interface MeetInvite {
  id: string;
  from: string;
  /** When it arrived (my clock). */
  t: number;
  /** Answer deadline (my clock, skew-capped). */
  until: number;
  state: InviteState;
  place?: MeetPlace;
  placedAt?: number;
  /** Arrive together (D115): the agreed arrival time, and the newest op time that set it. */
  at?: number;
  atT?: number;
  /** Everyone's departure status as last relayed by the organizer. */
  roster?: RosterEntry[];
  rosterT?: number;
}

export type InviteEffect = 'prompt' | 'place' | 'time' | 'roster' | 'cancelled' | 'ignored';

/** How long a joined invite waits for the organizer's pick before lapsing. */
export const JOINED_WAIT_MS = 30 * 60_000;

export function inviteeReceive(list: readonly MeetInvite[], from: string, op: MeetOp, now: number, muted = false): { list: MeetInvite[]; effect: InviteEffect } {
  const keep = { list: [...list], effect: 'ignored' as InviteEffect };
  if (op.op === 'invite') {
    if (muted || list.some((x) => x.id === op.id && x.from === from)) return keep;
    // Late (relay catch-up) or claiming a longer window than the protocol's: cap on my clock.
    const until = Math.min(op.until, now + MEETUP.gatherMs + MEETUP.skewMs);
    if (until + MEETUP.skewMs <= now) return keep;
    return { list: [...list, { id: op.id, from, t: now, until, state: 'pending' }], effect: 'prompt' };
  }
  const i = list.findIndex((x) => x.id === op.id && x.from === from);
  if (i < 0) return keep;
  const cur = list[i]!;
  const set = (patch: Partial<MeetInvite>, effect: InviteEffect) => ({ list: list.map((x, k) => (k === i ? { ...x, ...patch } : x)), effect });
  // A placed card is cancelled too: the organizer ended an arrive-together plan (D115).
  if (op.op === 'cancel' && (cur.state === 'pending' || cur.state === 'joined' || cur.state === 'placed')) return set({ state: 'cancelled' }, 'cancelled');
  // The place's own time only if nothing newer arrived first (relay catch-up can deliver time/roster before it).
  if (op.op === 'place' && cur.state === 'joined') {
    const newer = op.at !== undefined && op.t > (cur.atT ?? -Infinity);
    return set({ state: 'placed', place: op.place, placedAt: now, ...(newer ? { at: op.at, atT: op.t } : {}) }, 'place');
  }
  // Time and roster for a joined or placed meet-up, newest op wins (out-of-order catch-up).
  const open = cur.state === 'placed' || cur.state === 'joined';
  if (op.op === 'time' && open && op.t > (cur.atT ?? -Infinity)) return set({ at: op.at, atT: op.t }, 'time');
  if (op.op === 'roster' && open && op.t > (cur.rosterT ?? -Infinity)) {
    const patch: Partial<MeetInvite> = { roster: op.list, rosterT: op.t };
    if (op.t > (cur.atT ?? -Infinity)) Object.assign(patch, { at: op.at, atT: op.t });
    return set(patch, 'roster');
  }
  return keep;
}

/** My answer to a pending invite (still inside its window). False = nothing to answer. */
export function answerInvite(list: readonly MeetInvite[], id: string, state: 'joined' | 'declined', now: number): MeetInvite[] | null {
  const x = list.find((e) => e.id === id && e.state === 'pending');
  if (!x || now > x.until + MEETUP.skewMs) return null;
  return list.map((e) => (e === x ? { ...e, state } : e));
}

export function dismissInvite(list: readonly MeetInvite[], id: string): MeetInvite[] {
  return list.map((e) => (e.id === id ? { ...e, state: 'dismissed' as const } : e));
}

/** A placed card ends 3 h after the pick, or with a set arrival time, when that plan is over (D115). */
export function placedOver(x: Pick<MeetInvite, 't' | 'placedAt' | 'at'>, now: number): boolean {
  if (x.at !== undefined) return now > x.at + CONVERGE.endAfterMs;
  return now - (x.placedAt ?? x.t) >= MEETUP.cardMs;
}

/** Lapse stale entries; forget finished ones after 10 min. */
export function expireInvites(list: readonly MeetInvite[], now: number): MeetInvite[] {
  const out: MeetInvite[] = [];
  for (const e of list) {
    let x = e;
    if (x.state === 'pending' && now > x.until + MEETUP.skewMs) x = { ...x, state: 'expired' };
    else if (x.state === 'joined' && now > x.until + JOINED_WAIT_MS) x = { ...x, state: 'expired' };
    else if (x.state === 'placed' && placedOver(x, now)) x = { ...x, state: 'expired' };
    const live = x.state === 'pending' || x.state === 'joined' || x.state === 'placed';
    if (live || now - Math.max(x.t, x.until, x.placedAt ?? 0, x.at ?? 0) < 10 * 60_000) out.push(x);
  }
  return out;
}

export const pendingInvites = (list: readonly MeetInvite[]): MeetInvite[] => list.filter((e) => e.state === 'pending');
export const placeCards = (list: readonly MeetInvite[]): MeetInvite[] => list.filter((e) => e.state === 'placed' && !!e.place);
