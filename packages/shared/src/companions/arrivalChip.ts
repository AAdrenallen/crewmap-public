import type { EtaShare } from './alerts';

/**
 * Lock-screen arrival chip (D122): one ongoing, silent notification while friends share a live ETA with me
 * ("Alex · 18:42 · 12 min"). Built only from ETA shares already received (no request, no GPS). Updated at most every
 * 30 s and only when the text changes; removed when nobody is on the way.
 */
export const ARRIVAL_CHIP = {
  /** A share older than this is stale (the sender stopped updating). */
  staleMs: 10 * 60_000,
  /** Keep an arrival this long after the ETA passed (they may be parking). */
  graceMs: 5 * 60_000,
  maxRows: 3,
  minUpdateMs: 30_000,
} as const;

export interface ChipRow {
  id: string;
  name: string;
  eta: number;
  /** Whole minutes left (0 = arriving). */
  min: number;
}

export function arrivalRows(etaIn: Readonly<Record<string, EtaShare>>, names: Readonly<Record<string, string>>, now: number): ChipRow[] {
  const rows: ChipRow[] = [];
  for (const [id, s] of Object.entries(etaIn)) {
    const name = names[id];
    if (!name || s.end || now - s.t > ARRIVAL_CHIP.staleMs || now > s.eta + ARRIVAL_CHIP.graceMs) continue;
    rows.push({ id, name, eta: s.eta, min: Math.max(0, Math.ceil((s.eta - now) / 60_000)) });
  }
  return rows.sort((a, b) => a.eta - b.eta || a.id.localeCompare(b.id)).slice(0, ARRIVAL_CHIP.maxRows);
}

/** Post now? Removal and the first post are immediate; changes wait for the 30 s throttle. */
export function chipDue(prevKey: string | null, nextKey: string | null, lastAt: number, now: number): boolean {
  if (prevKey === nextKey) return false;
  if (prevKey === null || nextKey === null) return true;
  return now - lastAt >= ARRIVAL_CHIP.minUpdateMs;
}
