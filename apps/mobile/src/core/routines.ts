import { useEffect, useState } from 'react';
import { haversineM } from '@crewmap/shared/geo';
import { t } from '@crewmap/shared/i18n';
import { learnRoutines, predictDestination, shouldLeaveNow, type Prediction, type RoutineTrip } from '@crewmap/shared/insight';
import * as db from './db';
import { getLastCenter } from './lastCenter';
import { directions, hasMapboxToken, reverseCity } from './mapbox';
import { notify } from './notify';
import { useApp } from './store';

/** Learned routines (D82): evaluated once per app open from on-device trips; the only network call is one routing ETA. */
export interface RoutineSuggestion {
  name: string;
  lat: number;
  lng: number;
}

const NOTIFIED_KEY = 'routines.notified';
const FRESH_FIX_MS = 10 * 60_000;

async function evaluate(): Promise<RoutineSuggestion | null> {
  const s = useApp.getState();
  if (!s.settings.routines || s.nav?.active) return null;
  const here = s.fix ?? getLastCenter();
  if (!here || Date.now() - ('t' in here ? here.t : Date.now()) > FRESH_FIX_MS) return null;
  const list = await db.tripList().catch(() => []);
  const trips: RoutineTrip[] = [];
  for (const tr of list) {
    if (tr.passenger || tr.thumb.length < 2) continue;
    trips.push({ startT: tr.startedAt, from: tr.thumb[0]!, to: tr.thumb[tr.thumb.length - 1]!, durationS: tr.durationS });
  }
  const now = Date.now();
  const p: Prediction | null = predictDestination(learnRoutines(trips), here, now);
  if (!p) return null;
  const d = p.routine.dest;
  const place = s.places.find((x) => haversineM(x, d) <= Math.max(250, x.radiusM));
  const name = place?.name ?? (await reverseCity(d).catch(() => null));
  if (!name) return null;
  void leaveNowCheck(p, name, here);
  return { name, lat: d.lat, lng: d.lng };
}

/** One router ETA; a single "leave now" notification per routine per day when traffic has grown. */
async function leaveNowCheck(p: Prediction, name: string, here: { lat: number; lng: number }): Promise<void> {
  if (!hasMapboxToken()) return;
  const r = p.routine;
  const day = `${r.dest.lat.toFixed(3)},${r.dest.lng.toFixed(3)}@${new Date().toDateString()}`;
  if ((await db.kvGet<string>(NOTIFIED_KEY, '').catch(() => '')) === day) return;
  const routes = await directions(here, r.dest, null, useApp.getState().settings.lang).catch(() => []);
  const eta = routes[0]?.durationS;
  if (eta === undefined || !shouldLeaveNow(r, Date.now(), eta)) return;
  await db.kvSet(NOTIFIED_KEY, day).catch(() => undefined);
  await notify(t('routine.leaveNowTitle', { place: name }), t('routine.leaveNowBody', { min: String(Math.round(eta / 60)), usual: String(Math.round(r.typicalS / 60)) }), { channel: 'alerts', identifier: 'routine-leave-now' });
}

/** The predicted destination for the home screen; evaluated once when the screen mounts. */
export function useRoutineSuggestion(): [RoutineSuggestion | null, () => void] {
  const [sug, setSug] = useState<RoutineSuggestion | null>(null);
  useEffect(() => {
    let live = true;
    const run = () => void evaluate().then((r) => live && r && setSug(r)).catch(() => undefined);
    run();
    // Trip start (existing store event, no polling): the car is leaving, so offer the usual destination.
    const off = useApp.subscribe((st, prev) => { if (st.tripStartedAt && !prev.tripStartedAt) run(); });
    return () => { live = false; off(); };
  }, []);
  return [sug, () => setSug(null)];
}
