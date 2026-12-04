import { angleDiffDeg, destination, haversineM } from '../geo';
import { SPOT_HAZARD_KINDS, type SpotHazardKind } from './convoy';
import { COPILOT } from './thresholds';

/**
 * Same-car co-pilot (D107): two crewmates in one car. Detection compares a crewmate's precise, fresh fix with my own fix
 * taken at the same moment; the passenger then borrows the driver's position (GPS piggyback). Pure and clock-free.
 */

/** A position sample: speed in m/s, heading in degrees (null = unknown). */
export interface CopilotFix {
  t: number;
  lat: number;
  lng: number;
  spd: number | null;
  hdg: number | null;
  /** Horizontal accuracy (m) when known. */
  acc?: number;
}

/** A crewmate's latest sample. `prec` other than 'p' (approximate / city) never matches. */
export interface CopilotPeer extends CopilotFix {
  id: string;
  prec?: 'p' | 'a' | 'c';
}

export interface SameCarState {
  /** Sample time the current unbroken match started, per crewmate. */
  matchSince: Record<string, number>;
  /** Last sample time seen per crewmate (a gap over `freshMs` breaks the match). */
  lastT: Record<string, number>;
}

export const emptySameCar = (): SameCarState => ({ matchSince: {}, lastT: {} });

const KPH = 1 / 3.6;

/** My fix nearest to `t`, within `skewMs`. */
function nearest(trail: readonly CopilotFix[], t: number, skewMs: number): CopilotFix | null {
  let best: CopilotFix | null = null;
  for (const f of trail) if (Math.abs(f.t - t) <= skewMs && (!best || Math.abs(f.t - t) < Math.abs(best.t - t))) best = f;
  return best;
}

function sameCar(a: CopilotFix, b: CopilotFix): boolean {
  if (a.spd == null || b.spd == null || a.hdg == null || b.hdg == null) return false;
  if (a.spd < COPILOT.minKph * KPH || b.spd < COPILOT.minKph * KPH) return false;
  if (Math.abs(a.spd - b.spd) > COPILOT.maxSpeedDiffKph * KPH) return false;
  if (Math.abs(angleDiffDeg(a.hdg, b.hdg)) > COPILOT.maxHeadingDeg) return false;
  return haversineM(a, b) <= COPILOT.maxDistM;
}

/**
 * Which crewmate rides in my car: every sample of theirs (fresh, precise) matched my own fix at that moment for at
 * least `COPILOT.sustainMs`. `me` = my recent fixes (newest last). Any failing, stale or coarse sample resets that
 * crewmate. Returns the crewmate with the longest match, or null.
 */
export function detectSameCar(me: readonly CopilotFix[], peers: readonly CopilotPeer[], now: number, state: SameCarState): { id: string | null; state: SameCarState } {
  const matchSince: Record<string, number> = {};
  const lastT: Record<string, number> = {};
  let id: string | null = null;
  let longest = -1;
  for (const p of peers) {
    lastT[p.id] = p.t;
    if ((p.prec ?? 'p') !== 'p' || now - p.t > COPILOT.freshMs) continue;
    const mine = nearest(me, p.t, COPILOT.maxSkewMs);
    if (!mine || !sameCar(mine, p)) continue;
    const prevT = state.lastT[p.id];
    const unbroken = prevT !== undefined && p.t - prevT <= COPILOT.freshMs && state.matchSince[p.id] !== undefined;
    const since = unbroken ? state.matchSince[p.id]! : p.t;
    matchSince[p.id] = since;
    const held = p.t - since;
    if (held >= COPILOT.sustainMs && held > longest) {
      longest = held;
      id = p.id;
    }
  }
  return { id, state: { matchSince, lastT } };
}

/**
 * Passenger: has my own car left the driver's? My fix against the driver's sync nearest in time: farther apart than
 * `divergeM` or speeds further apart than `divergeKph`, held `divergeHoldMs`. No sync near my fix, or a coarse fix
 * (Wi-Fi / cell), is no evidence (kept).
 */
export function copilotDiverged(me: CopilotFix, driver: readonly CopilotFix[], since: number | null): { since: number | null; unpair: boolean } {
  if (me.acc != null && me.acc > COPILOT.divergeMaxAccM) return { since, unpair: false };
  const d = nearest(driver, me.t, COPILOT.divergeSkewMs);
  if (!d) return { since, unpair: false };
  const far = haversineM(me, d) > COPILOT.divergeM;
  const speedOff = me.spd != null && d.spd != null && Math.abs(me.spd - d.spd) > COPILOT.divergeKph * KPH;
  if (!far && !speedOff) return { since: null, unpair: false };
  const s = since ?? me.t;
  return { since: s, unpair: me.t - s >= COPILOT.divergeHoldMs };
}

/** Both phones accepted each other: the smaller device id stays driver, so both agree without a message. */
export const copilotDriverOf = (a: string, b: string): string => (a < b ? a : b);

/** Next maneuver as the driver's phone shows it: distance (m) and banner text. */
export interface CopilotNext {
  m: number;
  i: string;
}

/**
 * Wire ops (D107), carried as extra ops of the sealed 'drive-along' kind; older builds drop unknown ops. `sid` is the
 * pairing id, picked by the passenger. `copilot-sync` and `copilot-ping` (passenger → driver, every heartbeat) travel on
 * the ephemeral 'copilot-sync' kind instead: never acked, stored or outboxed.
 */
export type CopilotOp =
  | { v: 1; op: 'copilot-on' | 'copilot-off' | 'copilot-ping'; sid: string; t: number }
  | { v: 1; op: 'copilot-sync'; sid: string; t: number; lat: number; lng: number; brg: number | null; spd: number | null; rid: string | null; nx: CopilotNext | null }
  | { v: 1; op: 'copilot-flag'; sid: string; t: number; kind: SpotHazardKind; lat: number; lng: number }
  | { v: 1; op: 'copilot-stop'; sid: string; t: number; lat: number; lng: number; name: string };

export type CopilotSync = Extract<CopilotOp, { op: 'copilot-sync' }>;

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const okLatLng = (o: Record<string, unknown>) => finite(o.lat) && finite(o.lng) && Math.abs(o.lat) <= 90 && Math.abs(o.lng) <= 180;

export function parseCopilotOp(raw: unknown): CopilotOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || typeof o.sid !== 'string' || o.sid.length === 0 || o.sid.length > 64 || !finite(o.t)) return null;
  const base = { v: 1 as const, sid: o.sid, t: o.t };
  switch (o.op) {
    case 'copilot-on':
    case 'copilot-off':
    case 'copilot-ping':
      return { ...base, op: o.op };
    case 'copilot-sync': {
      if (!okLatLng(o)) return null;
      const n = o.nx as Record<string, unknown> | null | undefined;
      const nx = n && typeof n === 'object' && finite(n.m) && typeof n.i === 'string' ? { m: Math.max(0, n.m), i: n.i.slice(0, 120) } : null;
      return { ...base, op: 'copilot-sync', lat: o.lat as number, lng: o.lng as number, brg: finite(o.brg) ? o.brg : null, spd: finite(o.spd) && o.spd >= 0 ? o.spd : null, rid: typeof o.rid === 'string' ? o.rid.slice(0, 64) : null, nx };
    }
    case 'copilot-flag': {
      const kind = SPOT_HAZARD_KINDS.find((k) => k === o.kind);
      return kind && okLatLng(o) ? { ...base, op: 'copilot-flag', kind, lat: o.lat as number, lng: o.lng as number } : null;
    }
    case 'copilot-stop':
      return okLatLng(o) ? { ...base, op: 'copilot-stop', lat: o.lat as number, lng: o.lng as number, name: typeof o.name === 'string' ? o.name.slice(0, 80) : '' } : null;
    default:
      return null;
  }
}

/** Driver: the sync op for my fix and navigation. */
export function copilotSyncOp(sid: string, fix: CopilotFix, rid: string | null, nx: CopilotNext | null): CopilotSync {
  return { v: 1, op: 'copilot-sync', sid, t: fix.t, lat: fix.lat, lng: fix.lng, brg: fix.hdg, spd: fix.spd, rid, nx: nx ? { m: Math.round(nx.m), i: nx.i.slice(0, 120) } : null };
}

/** The sync as a position sample (passenger display and divergence). */
export const syncFix = (s: CopilotSync): CopilotFix => ({ t: s.t, lat: s.lat, lng: s.lng, spd: s.spd, hdg: s.brg });

/** Suggest stop: a straight line ahead of the driver (no shared route), for the D104 same-side pick. Null without a bearing. */
export function lineAhead(s: CopilotSync): { geometry: { lat: number; lng: number }[]; cum: number[] } | null {
  if (s.brg == null) return null;
  const a = { lat: s.lat, lng: s.lng };
  return { geometry: [a, destination(a, s.brg, COPILOT.stopAheadM)], cum: [0, COPILOT.stopAheadM] };
}

/** Driver: stop streaming when the passenger's ping has been silent this long (D107). `lastPeerAt` 0 = pairing start. */
export function copilotPeerSilent(lastPeerAt: number, now: number): boolean {
  return now - lastPeerAt > COPILOT.peerSilenceMs;
}
