import { haversineM } from '../geo';
import { REGROUP } from './thresholds';

/**
 * Regroup gate (D90), pure. Any crewmate starts a regroup at a spot; every member gets a sealed `regroup` message,
 * answers "here" / "on the way" (optional ETA) to everyone, and the card shows who is here, on the way or silent.
 * It ends when all members are here, the starter closes it, or after 2 h.
 */

export interface RegroupSpot {
  name: string;
  lat: number;
  lng: number;
}

export type RegroupOp =
  | { v: 1; op: 'start'; id: string; t: number; spot: RegroupSpot }
  | { v: 1; op: 'here'; id: string; t: number; starter: string }
  | { v: 1; op: 'onway'; id: string; t: number; starter: string; eta: number | null }
  | { v: 1; op: 'close'; id: string; t: number; starter: string };

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
export const SPOT_NAME_MAX = 60;

/** Validate a decrypted op; unknown ops and versions, malformed fields give null. `starter` is the sender's id for start. */
export function parseRegroupOp(raw: unknown): RegroupOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || typeof o.id !== 'string' || o.id.length === 0 || o.id.length > 64 || !finite(o.t)) return null;
  const { id, t } = o as { id: string; t: number };
  if (o.op === 'start') {
    const s = o.spot as Record<string, unknown> | undefined;
    if (!s || !finite(s.lat) || !finite(s.lng) || Math.abs(s.lat) > 90 || Math.abs(s.lng) > 180) return null;
    return { v: 1, op: 'start', id, t, spot: { name: typeof s.name === 'string' ? s.name.slice(0, SPOT_NAME_MAX) : '', lat: s.lat, lng: s.lng } };
  }
  if (typeof o.starter !== 'string' || o.starter.length === 0 || o.starter.length > 64) return null;
  const starter = o.starter;
  if (o.op === 'here') return { v: 1, op: 'here', id, t, starter };
  if (o.op === 'close') return { v: 1, op: 'close', id, t, starter };
  if (o.op === 'onway') return { v: 1, op: 'onway', id, t, starter, eta: finite(o.eta) && o.eta >= 0 ? Math.round(o.eta) : null };
  return null;
}

export type MemberState = 'here' | 'onway' | 'silent';
export type RegroupEnd = 'all-here' | 'closed' | 'expired';

export interface RegroupMember {
  id: string;
  state: MemberState;
  /** Seconds to the spot as last shared; null when not shared. */
  eta: number | null;
  /** When the state last changed (my clock). */
  at: number;
}

export interface Regroup {
  id: string;
  starter: string;
  spot: RegroupSpot;
  t: number;
  members: RegroupMember[];
  ended?: RegroupEnd;
  endedAt?: number;
}

/** Start (mine or a received one): `memberIds` are the crew members to track, the starter included (counts as here). */
export function startRegroup(id: string, starter: string, spot: RegroupSpot, memberIds: readonly string[], now: number): Regroup {
  const seen = new Set<string>();
  const members: RegroupMember[] = [];
  for (const m of [starter, ...memberIds]) {
    if (seen.has(m) || members.length >= REGROUP.maxPeople) continue;
    seen.add(m);
    members.push({ id: m, state: m === starter ? 'here' : 'silent', eta: null, at: now });
  }
  return finish({ id, starter, spot, t: now, members }, now);
}

export const hereCount = (r: Regroup): number => r.members.filter((m) => m.state === 'here').length;
export const isActive = (r: Regroup): boolean => !r.ended;

function finish(r: Regroup, now: number): Regroup {
  if (r.ended) return r;
  if (r.members.every((m) => m.state === 'here')) return { ...r, ended: 'all-here', endedAt: now };
  return r;
}

/** Time of an op on my clock: never in the future, never before the start. */
const clamp = (r: Regroup, t: number, now: number) => Math.max(r.t, Math.min(t, now));

/**
 * An op from `from` for regroup `r`. Members only, while active. Here is final; an on-the-way can be refreshed; a
 * close is accepted from the starter only.
 */
export function regroupReceive(r: Regroup, from: string, op: RegroupOp, now: number): { r: Regroup; changed: boolean } {
  const same = { r, changed: false };
  if (r.ended || op.op === 'start' || op.id !== r.id || op.starter !== r.starter) return same;
  if (op.op === 'close') return from === r.starter ? { r: { ...r, ended: 'closed', endedAt: now }, changed: true } : same;
  const m = r.members.find((x) => x.id === from);
  if (!m || m.state === 'here') return same;
  const patch: RegroupMember = op.op === 'here' ? { ...m, state: 'here', eta: null, at: clamp(r, op.t, now) } : { ...m, state: 'onway', eta: op.eta, at: clamp(r, op.t, now) };
  const next = { ...r, members: r.members.map((x) => (x === m ? patch : x)) };
  return { r: finish(next, now), changed: true };
}

/** My own answer (local apply, same rules as a received one). */
export const regroupAnswerLocal = (r: Regroup, me: string, op: Exclude<RegroupOp, { op: 'start' | 'close' }>, now: number) => regroupReceive(r, me, op, now);

/** Starter closes it. */
export const closeRegroup = (r: Regroup, now: number): Regroup => (r.ended ? r : { ...r, ended: 'closed', endedAt: now });

/** Auto-expire after 2 h; forget ended ones after 10 min. Returns the list to keep. */
export function expireRegroups(list: readonly Regroup[], now: number): Regroup[] {
  const out: Regroup[] = [];
  for (const r of list) {
    let x = r;
    if (!x.ended && now - x.t >= REGROUP.expireMs) x = { ...x, ended: 'expired', endedAt: now };
    if (!x.ended || now - (x.endedAt ?? now) < REGROUP.keepEndedMs) out.push(x);
  }
  return out;
}

/** A received start from `from`: ignores stale (past 2 h), future-dated beyond skew, and duplicates. */
export function receiveStart(list: readonly Regroup[], from: string, op: RegroupOp, memberIds: readonly string[], now: number): { list: Regroup[]; added: boolean } {
  if (op.op !== 'start' || list.some((x) => x.id === op.id && x.starter === from)) return { list: [...list], added: false };
  if (now - op.t >= REGROUP.expireMs || op.t - now > REGROUP.skewMs) return { list: [...list], added: false };
  const t = Math.min(op.t, now);
  return { list: [...list, startRegroup(op.id, from, op.spot, memberIds, t)], added: true };
}

/** Is my position inside the auto "here" radius of the spot? Accuracy must be decent so a wide fix does not trigger it. */
export function withinHere(spot: RegroupSpot, fix: { lat: number; lng: number; acc: number }): boolean {
  return fix.acc <= 50 && haversineM(spot, fix) <= REGROUP.hereRadiusM;
}

export interface MemberView extends RegroupMember {
  /** ETA to show: only while on the way and fresh. */
  etaShown: number | null;
}

/** Live view for the card: here first, then on the way (soonest ETA first), then silent. */
export function regroupView(r: Regroup, now: number): MemberView[] {
  const rank = { here: 0, onway: 1, silent: 2 } as const;
  return r.members
    .map((m) => ({ ...m, etaShown: m.state === 'onway' && m.eta !== null && now - m.at < REGROUP.etaStaleMs ? m.eta : null }))
    .sort((a, b) => rank[a.state] - rank[b.state] || (a.etaShown ?? Infinity) - (b.etaShown ?? Infinity));
}
