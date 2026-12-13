import { create } from 'zustand';
import {
  GHOST, addOptIn, buildGhostRun, computeGhostState, ghostRouteKey, indexSignatures, matchRepeatRoute, signatureOf,
  type GhostRun, type RouteSignature,
} from '@crewmap/shared/navigation';
import * as db from './db';
import { useApp } from './store';

/** Ghost rider (D111): personal-best replay on a repeated route. Index and opt-ins live in the local kv store. */
const INDEX_KEY = 'ghostIndex';
const OPTIN_KEY = 'ghostOptIn';
/** New trips parsed per navigation start: keeps the first run light (the rest follow on later starts). */
const INGEST_PER_START = 8;

interface GhostStore {
  /** 'offer' = a PB exists, waiting for the tap; 'armed' = replaying. */
  stage: 'off' | 'offer' | 'armed';
  /** [lat, lng, bearing] of the ghost car. */
  pos: [number, number, number] | null;
  /** Whole seconds, positive = ahead of the ghost. */
  deltaS: number | null;
}

export const useGhost = create<GhostStore>(() => ({ stage: 'off', pos: null, deltaS: null }));

let session: { key: string; sig: RouteSignature; run: GhostRun | null; startedAt: number } | null = null;
let token = 0;

async function loadIndex(): Promise<RouteSignature[]> {
  const stored = await db.kvGet<RouteSignature[]>(INDEX_KEY, []);
  const list = await db.tripList();
  const live = new Set(list.map((t) => t.id));
  const have = new Set(stored.map((s) => s.tripId));
  let next = stored.filter((s) => live.has(s.tripId));
  let parsed = 0;
  for (const item of list) {
    if (have.has(item.id) || item.passenger || parsed >= INGEST_PER_START) continue;
    parsed++;
    const trip = await db.loadTrip(item.id);
    const sig = trip ? signatureOf(trip) : null;
    if (sig) next.push(sig);
  }
  next = indexSignatures(next, GHOST.maxSignatures);
  if (parsed > 0 || next.length !== stored.length) await db.kvSet(INDEX_KEY, next);
  return next;
}

async function arm(): Promise<void> {
  const s = session;
  if (!s) return;
  if (!s.run) {
    const trip = await db.loadTrip(s.sig.tripId);
    s.run = trip ? buildGhostRun(trip) : null;
  }
  if (session !== s || !s.run) return;
  useGhost.setState({ stage: 'armed' });
  ghostTick();
}

/** Navigation start: look for a personal best on this route and arm it when the rider opted in before. */
export async function ghostStart(from: { lat: number; lng: number } | null, dest: { lat: number; lng: number }): Promise<void> {
  const my = ++token;
  session = null;
  useGhost.setState({ stage: 'off', pos: null, deltaS: null });
  if (!from || !useApp.getState().settings.ghostRider) return;
  try {
    const idx = await loadIndex();
    const sig = matchRepeatRoute(from, dest, idx);
    if (my !== token || !sig) return;
    const key = ghostRouteKey(from, dest);
    session = { key, sig, run: null, startedAt: Date.now() };
    // Touch the used drive so the LRU keeps it (reuses loaded index; avoids double KV read).
    await db.kvSet(INDEX_KEY, indexSignatures(idx.map((x) => (x.tripId === sig.tripId ? { ...x, usedAt: Date.now() } : x))));
    if (my !== token) return;
    const optIns = await db.kvGet<string[]>(OPTIN_KEY, []);
    if (my !== token || !useApp.getState().settings.ghostRider) return;
    if (optIns.includes(key)) await arm();
    else useGhost.setState({ stage: 'offer' });
  } catch {
    session = null;
  }
}

/** The pill tap: replay this route's personal best now and every time from here on. */
export async function ghostEnable(): Promise<void> {
  const s = session;
  if (!s) return;
  const optIns = await db.kvGet<string[]>(OPTIN_KEY, []);
  await db.kvSet(OPTIN_KEY, addOptIn(optIns, s.key));
  await arm();
}

/** Called from the navigation 1 Hz tick; a no-op unless armed. */
export function ghostTick(): void {
  const s = session;
  const prev = useGhost.getState();
  if (!s?.run || prev.stage !== 'armed') return;
  const along = useApp.getState().nav?.progress?.alongM ?? 0;
  const st = computeGhostState(s.run, (Date.now() - s.startedAt) / 1000, along);
  const nextDelta = Math.round(st.deltaS);
  const samePos =
    prev.pos !== null &&
    prev.pos[0] === st.pos[0] &&
    prev.pos[1] === st.pos[1] &&
    prev.pos[2] === st.pos[2];
  if (samePos && prev.deltaS === nextDelta) return;
  useGhost.setState({ pos: samePos ? prev.pos : st.pos, deltaS: nextDelta });
}

export function ghostStop(): void {
  token++;
  session = null;
  useGhost.setState({ stage: 'off', pos: null, deltaS: null });
}
