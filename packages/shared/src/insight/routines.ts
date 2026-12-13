import { haversineM, type LatLng } from '../geo';
import { INSIGHT } from './thresholds';

const R = INSIGHT.routines;

/** One finished drive reduced to what routine learning needs. */
export interface RoutineTrip {
  /** Epoch ms of departure. */
  startT: number;
  from: LatLng;
  to: LatLng;
  durationS: number;
}

export interface Routine {
  /** Destination centroid. */
  dest: LatLng;
  /** Usual origin centroid. */
  origin: LatLng;
  weekend: boolean;
  /** Typical departure, minutes after midnight (circular mean). */
  startMin: number;
  trips: number;
  /** Median drive, s. */
  typicalS: number;
}

export interface Prediction {
  routine: Routine;
  /** 0..1, grows with trips and shrinks with time/origin distance. */
  confidence: number;
}

const minuteOfDay = (t: number) => {
  const d = new Date(t);
  return d.getHours() * 60 + d.getMinutes();
};
const isWeekend = (t: number) => {
  const g = new Date(t).getDay();
  return g === 0 || g === 6;
};
const circ = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1440;
  return Math.min(d, 1440 - d);
};
const centroid = (pts: LatLng[]): LatLng => ({
  lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length,
  lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length,
});
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;

/**
 * Clusters past trips into routines: same destination place (within clusterM), same kind of day (weekday/weekend)
 * and a departure time within windowMin of the cluster. Only the last maxTrips are used, so habits that changed fade.
 */
export function learnRoutines(trips: RoutineTrip[]): Routine[] {
  const recent = trips
    .filter((t) => t.durationS >= R.minDriveS && haversineM(t.from, t.to) >= R.minDistanceM)
    .sort((a, b) => b.startT - a.startT)
    .slice(0, R.maxTrips);
  interface C {
    weekend: boolean;
    items: RoutineTrip[];
    dest: LatLng;
    sumLat: number;
    sumLng: number;
    sumCos: number;
    sumSin: number;
    mins: number;
  }
  const TWO_PI = 2 * Math.PI;
  const clusters: C[] = [];
  for (const t of recent) {
    const wk = isWeekend(t.startT);
    const m = minuteOfDay(t.startT);
    const rad = (m / 1440) * TWO_PI;
    const cm = Math.cos(rad);
    const sm = Math.sin(rad);
    const c = clusters.find((k) => k.weekend === wk && haversineM(k.dest, t.to) <= R.clusterM && circ(k.mins, m) <= R.windowMin);
    if (c) {
      c.items.push(t);
      c.sumLat += t.to.lat;
      c.sumLng += t.to.lng;
      c.sumCos += cm;
      c.sumSin += sm;
      const n = c.items.length;
      c.dest = { lat: c.sumLat / n, lng: c.sumLng / n };
      const a = Math.atan2(c.sumSin, c.sumCos);
      c.mins = Math.round(((a < 0 ? a + TWO_PI : a) / TWO_PI) * 1440) % 1440;
    } else {
      clusters.push({ weekend: wk, items: [t], dest: { ...t.to }, sumLat: t.to.lat, sumLng: t.to.lng, sumCos: cm, sumSin: sm, mins: m });
    }
  }
  return clusters
    .filter((c) => c.items.length >= R.minTrips)
    .map((c) => ({
      dest: c.dest,
      origin: centroid(c.items.map((i) => i.from)),
      weekend: c.weekend,
      startMin: c.mins,
      trips: c.items.length,
      typicalS: median(c.items.map((i) => i.durationS)),
    }))
    .sort((a, b) => b.trips - a.trips);
}

/** Best routine for leaving `here` at `now`; null when none matches the day kind, time window and origin. */
export function predictDestination(routines: Routine[], here: LatLng, now: number): Prediction | null {
  const wk = isWeekend(now);
  const m = minuteOfDay(now);
  let best: Prediction | null = null;
  for (const r of routines) {
    if (r.weekend !== wk) continue;
    const dt = circ(r.startMin, m);
    const dOrigin = haversineM(r.origin, here);
    if (dt > R.windowMin || dOrigin > R.originM) continue;
    // Already at the destination: not a trip to suggest.
    if (haversineM(r.dest, here) < R.minDistanceM) continue;
    const confidence = Math.min(1, r.trips / R.fullTrips) * (1 - 0.5 * (dt / R.windowMin)) * (1 - 0.5 * (dOrigin / R.originM));
    if (confidence >= R.minConfidence && (!best || confidence > best.confidence)) best = { routine: r, confidence };
  }
  return best;
}

/**
 * True when it is time to nudge "leave now" for a routine: the usual departure is within leadMin either side and the
 * router's traffic ETA exceeds the usual drive by growthRatio and growthMinS.
 */
export function shouldLeaveNow(r: Routine, now: number, etaS: number): boolean {
  if (circ(r.startMin, minuteOfDay(now)) > R.leaveLeadMin) return false;
  return etaS >= r.typicalS * R.growthRatio && etaS - r.typicalS >= R.growthMinS;
}
