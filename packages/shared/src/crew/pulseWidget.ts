import type { Activity } from '../driving';
import { agoParts, nearestPlaceWithin, presenceKind } from '../friend';
import type { LatLng } from '../geo';
import { t } from '../i18n';

/**
 * Crew pulse home-screen widget (D113): a few crewmates as icon + name + one status word. The widget is visible on the
 * home and lock screens, so the payload carries names and words only: no coordinates, no place names, and no numbers
 * for friends who share an approximate position. Pure: the app maps its friend views in and writes the JSON out.
 */

export const PULSE = {
  maxRows: 4,
  /** A presence older than this shows "N min ago" instead of a live status. */
  freshMs: 15 * 60_000,
  /** Older than this the friend is left out. */
  maxAgeMs: 24 * 3_600_000,
  nameMax: 24,
  /** pulseChanged: ETA changes below this are jitter. */
  etaJitterS: 60,
  /** pulseChanged: distance changes below this are jitter. */
  moveJitterM: 200,
  /** syncPulseWidget: at most one widget write per this long. */
  minWriteMs: 60_000,
} as const;

export type PulseIcon = 'car' | 'home' | 'music' | 'walk' | 'pin';

export interface PulseFriend {
  id: string;
  name: string;
  presence: {
    lat: number;
    lng: number;
    act: Activity;
    spd: number | null;
    prec: 'p' | 'a' | 'c';
    t: number;
    ghost?: true;
    off?: 'trip';
  } | null;
  paused: boolean;
  offTrip?: boolean;
  /** Routed ETA (s) and distance (m) from me. */
  etaS: number | null;
  routeM: number | null;
  /** This friend's shared places of type home. */
  homes?: readonly (LatLng & { radiusM: number })[];
}

export interface PulseCopilot {
  role: 'passenger' | 'driver' | null;
  peer: string | null;
}

export interface PulseRow {
  id: string;
  name: string;
  icon: PulseIcon;
  subtitle: string;
  fresh: boolean;
  /** Comparison only (pulseChanged), never written to the widget. */
  etaS?: number;
  distM?: number;
}

export interface PulseSnapshot {
  at: number;
  rows: PulseRow[];
}

const clip = (s: string): string => {
  const x = s.trim();
  return x.length > PULSE.nameMax ? `${x.slice(0, PULSE.nameMax - 1)}…` : x;
};

function agoText(at: number, now: number): string {
  const a = agoParts(at, now);
  if (a.unit === 'now') return t('pulse.now');
  return t(a.unit === 'min' ? 'pulse.agoMin' : a.unit === 'h' ? 'pulse.agoH' : 'pulse.agoD', { n: a.n });
}

interface Ranked {
  row: PulseRow;
  rank: number;
  sortKey: number;
}

function rowFor(f: PulseFriend, hosting: boolean, riding: boolean, now: number): Ranked | null {
  const p = f.presence;
  if (!p || p.ghost || f.paused || f.offTrip) return null;
  const age = now - p.t;
  if (age > PULSE.maxAgeMs) return null;
  const name = clip(f.name);
  if (!name) return null;
  const precise = p.prec === 'p';
  const fresh = age <= PULSE.freshMs;
  const kind = presenceKind(p.act, p.spd);
  const icon: PulseIcon =
    riding || kind === 'driving' ? 'car' : hosting ? 'music' : kind === 'walking' || kind === 'moving' ? 'walk' : 'pin';
  const base = { id: f.id, name, fresh };
  if (riding) return { row: { ...base, icon: 'car', subtitle: t('pulse.riding') }, rank: 0, sortKey: 0 };
  if (hosting) return { row: { ...base, icon: 'music', subtitle: t('pulse.hosting') }, rank: 1, sortKey: -p.t };
  if (!fresh) return { row: { ...base, icon, subtitle: agoText(p.t, now) }, rank: 3, sortKey: -p.t };
  const home = precise && kind === 'still' && f.homes?.length ? nearestPlaceWithin(p, f.homes) : null;
  if (home) return { row: { ...base, icon: 'home', subtitle: t('pulse.chilling') }, rank: 2, sortKey: Number.MAX_SAFE_INTEGER };
  if (precise && f.etaS !== null && Number.isFinite(f.etaS)) {
    const n = Math.max(1, Math.round(f.etaS / 60));
    return { row: { ...base, icon, subtitle: t('pulse.awayMin', { n }), etaS: f.etaS }, rank: 2, sortKey: f.etaS };
  }
  if (precise && f.routeM !== null && Number.isFinite(f.routeM)) {
    const km = f.routeM / 1000;
    const n = km < 10 ? Math.round(km * 10) / 10 : Math.round(km);
    return { row: { ...base, icon, subtitle: t('pulse.awayKm', { n }), distM: f.routeM }, rank: 2, sortKey: f.routeM / 10 /* ≈ s at 36 km/h, so it sorts among ETAs */ };
  }
  const word = kind === 'driving' ? 'pulse.driving' : kind === 'walking' ? 'pulse.walking' : kind === 'moving' ? 'pulse.moving' : 'pulse.still';
  return { row: { ...base, icon, subtitle: t(word) }, rank: 2, sortKey: Number.MAX_SAFE_INTEGER - 1 };
}

/**
 * Rows for the widget, most relevant first: my co-pilot, crewmates hosting a music queue, live statuses (nearest
 * first), then the last seen. Hidden (ghost / paused / trip-only) friends are left out.
 */
export function buildPulseSnapshot(
  friends: readonly PulseFriend[],
  musicHosts: ReadonlySet<string> | readonly string[],
  copilot: PulseCopilot,
  now: number,
  maxRows: number = PULSE.maxRows,
): PulseSnapshot {
  const hosts = new Set(musicHosts);
  const ranked: Ranked[] = [];
  for (const f of friends) {
    const r = rowFor(f, hosts.has(f.id), copilot.role !== null && copilot.peer === f.id, now);
    if (r) ranked.push(r);
  }
  ranked.sort((a, b) => a.rank - b.rank || a.sortKey - b.sortKey || a.row.name.localeCompare(b.row.name) || a.row.id.localeCompare(b.row.id));
  return { at: now, rows: ranked.slice(0, Math.max(0, maxRows)).map((r) => r.row) };
}

function rowChanged(a: PulseRow, b: PulseRow): boolean {
  if (a.id !== b.id || a.name !== b.name || a.icon !== b.icon || a.fresh !== b.fresh) return true;
  if (a.subtitle === b.subtitle) return false;
  if (a.etaS !== undefined && b.etaS !== undefined) return Math.abs(a.etaS - b.etaS) >= PULSE.etaJitterS;
  if (a.distM !== undefined && b.distM !== undefined) return Math.abs(a.distM - b.distM) >= PULSE.moveJitterM;
  return true;
}

/** True when the widget should be redrawn: sub-minute ETA jitter and moves under 200 m do not count. */
export function pulseChanged(prev: PulseSnapshot | null, next: PulseSnapshot): boolean {
  if (!prev || prev.rows.length !== next.rows.length) return true;
  return next.rows.some((r, i) => rowChanged(prev.rows[i]!, r));
}

/** The JSON the native widget reads (< 1 KB): title plus short keys per row, no comparison fields. */
export function pulsePayload(s: PulseSnapshot, title: string): string {
  return JSON.stringify({ v: 1, title, rows: s.rows.map((r) => ({ n: r.name, i: r.icon, s: r.subtitle, f: r.fresh ? 1 : 0 })) });
}
