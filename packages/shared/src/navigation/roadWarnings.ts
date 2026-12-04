import { pointAlong, projectOnPolyline, type LatLng } from '../geo';
import { curveAdvisories } from './advisory';
import type { NavRoute } from './route';
import { SCHOOL_ZONE_DEFAULT, activeConditionalMaxspeed, isConditionalActive, parseConditionalMaxspeed } from './timeWindow';

/**
 * Road warnings ahead (PRODUCT-GAPS #17, D83): speed bumps, toll booths and level crossings from OSM nodes along the
 * route corridor (one Overpass query per route, client in `@crewmap/hazards`), sharp curves from `advisory.ts`, and
 * "speed limit drops" from the route's own maxspeed annotations. This module is the pure part: query text, parsing,
 * placing features on the route, and a once-per-feature announcer with a lead distance that grows with speed.
 */
export const ROAD_WARN = {
  /** Corridor sampling step, m, and the most points one query may carry (longer routes are covered up to this length). */
  sampleM: 300,
  maxPoints: 250,
  /** Overpass `around` radius, m, and the largest offset from the route a feature may have to count, m. */
  corridorM: 20,
  maxOffM: 25,
  /** Same-kind features closer than this along the route are one warning (bump trains, double crossings). */
  mergeM: 40,
  /** Lead time (s) per kind; the distance is speed × lead, clamped to [minLeadM, maxLeadM]. */
  leadS: { bump: 8, toll: 15, crossing: 12, curve: 10, limitDrop: 12 },
  minLeadM: 60,
  maxLeadM: 500,
  /** Never announce a feature closer than this, m. */
  tooCloseM: 20,
  /** Gap between two announcements, ms (the nearer waits for the next fix). */
  minGapMs: 5000,
  /** A new limit counts as a drop when it is at least this far below the previous one, km/h… */
  limitDropKph: 10,
  /** …and holds for at least this long, m (a sign glitch is not a drop). */
  limitStableM: 150,
  /** Query the next corridor segment once the covered stretch ahead of the car is shorter than this, m. */
  requeryAheadM: 15_000,
} as const;

export const ROAD_WARN_KINDS = ['bump', 'toll', 'crossing', 'curve', 'limitDrop'] as const;
export type RoadWarnKind = (typeof ROAD_WARN_KINDS)[number];
export type RoadWarnPrefs = Partial<Record<RoadWarnKind, boolean>>;
export type RoadFeatureKind = 'bump' | 'toll' | 'crossing' | 'limitDrop';

export interface RoadFeature {
  id: string;
  kind: RoadFeatureKind;
  lat: number;
  lng: number;
  /** OSM opening_hours window: the warning only counts while it is in force (D103). */
  cond?: string;
  /** limitDrop: tagged `maxspeed:conditional` clauses (or school-zone `maxspeed` + window), evaluated at announce time. */
  maxspeedCond?: string;
}

export interface RoadAhead {
  id: string;
  kind: RoadWarnKind;
  alongM: number;
  /** limitDrop: the new limit; curve: advisory speed. */
  speedKph?: number;
  sharp?: boolean;
  cond?: string;
  maxspeedCond?: string;
}

/** Route points every `sampleM` from `fromM` (at most `maxPoints`), ending where coverage stops. */
export function corridorPoints(route: Pick<NavRoute, 'geometry' | 'cum'>, fromM = 0): LatLng[] {
  const total = route.cum[route.cum.length - 1] ?? 0;
  const out: LatLng[] = [];
  for (let d = fromM; d < total && out.length < ROAD_WARN.maxPoints; d += ROAD_WARN.sampleM) out.push(pointAlong(route.geometry, route.cum, d));
  if (out.length < ROAD_WARN.maxPoints && total > fromM) out.push(pointAlong(route.geometry, route.cum, total));
  return out;
}

/** Route distance (m) up to which a corridor query starting at `fromM` covers the route. */
export function corridorEndM(totalM: number, fromM = 0): number {
  return Math.ceil((totalM - fromM) / ROAD_WARN.sampleM) < ROAD_WARN.maxPoints ? totalM : fromM + (ROAD_WARN.maxPoints - 1) * ROAD_WARN.sampleM;
}

/** Where the next corridor query should start, or null (route fully covered, or enough covered distance still ahead). */
export function nextCorridorStartM(totalM: number, coveredToM: number, alongM: number): number | null {
  if (coveredToM >= totalM) return null;
  return coveredToM - alongM < ROAD_WARN.requeryAheadM ? coveredToM : null;
}

/** One Overpass QL query for every feature node within `corridorM` of the sampled route line. */
export function roadFeaturesQuery(route: Pick<NavRoute, 'geometry' | 'cum'>, timeoutS = 20, fromM = 0): string {
  const pts = corridorPoints(route, fromM)
    .map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)
    .join(',');
  const a = `(around:${ROAD_WARN.corridorM},${pts})`;
  const sel = ['[traffic_calming]', '[barrier=toll_booth]', '[highway=toll_gantry]', '[railway=level_crossing]', '[railway=crossing]', '["maxspeed:conditional"]', '[hazard=school_zone]'];
  return `[out:json][timeout:${timeoutS}];(${sel.map((s) => `node${s}${a};`).join('')});out tags;`;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function kindOf(tags: Record<string, unknown>): RoadFeatureKind | null {
  if (str(tags['maxspeed:conditional']) || tags.hazard === 'school_zone') return 'limitDrop';
  if (typeof tags.traffic_calming === 'string' && tags.traffic_calming !== 'no') return 'bump';
  if (tags.barrier === 'toll_booth' || tags.highway === 'toll_gantry') return 'toll';
  if (tags.railway === 'level_crossing' || tags.railway === 'crossing') return 'crossing';
  return null;
}

/** Overpass JSON → feature nodes; anything that is not a result gives null, malformed elements are skipped. */
export function parseRoadFeatures(json: unknown): RoadFeature[] | null {
  const els = (json as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(els)) return null;
  const out: RoadFeature[] = [];
  for (const e of els as { type?: unknown; id?: unknown; lat?: unknown; lon?: unknown; tags?: unknown }[]) {
    if (!e || e.type !== 'node' || typeof e.id !== 'number' || typeof e.lat !== 'number' || typeof e.lon !== 'number' || !e.tags || typeof e.tags !== 'object') continue;
    const kind = kindOf(e.tags as Record<string, unknown>);
    if (!kind) continue;
    const tags = e.tags as Record<string, unknown>;
    const f: RoadFeature = { id: `n${e.id}`, kind, lat: e.lat, lng: e.lon };
    const hours = str(tags.opening_hours);
    if (kind === 'limitDrop') {
      const mc = str(tags['maxspeed:conditional']);
      const plain = str(tags.maxspeed);
      if (mc) f.maxspeedCond = mc;
      else if (plain && /^\d+$/.test(plain)) f.maxspeedCond = `${plain} @ (${hours ?? SCHOOL_ZONE_DEFAULT})`;
      if (!f.maxspeedCond) continue;
    } else if (hours) f.cond = hours;
    out.push(f);
  }
  return out;
}

/** Features that lie on the route, with their distance along it; same-kind neighbours merge into the first. */
export function featureWarnings(route: Pick<NavRoute, 'geometry' | 'cum'>, features: readonly RoadFeature[]): RoadAhead[] {
  const placed: RoadAhead[] = [];
  for (const f of features) {
    const pr = projectOnPolyline({ lat: f.lat, lng: f.lng }, route.geometry, route.cum);
    if (pr.distanceM > ROAD_WARN.maxOffM) continue;
    const w: RoadAhead = { id: f.id, kind: f.kind, alongM: pr.alongM };
    if (f.cond) w.cond = f.cond;
    if (f.maxspeedCond) {
      w.maxspeedCond = f.maxspeedCond;
      const kph = parseConditionalMaxspeed(f.maxspeedCond)[0]?.kph;
      if (kph !== undefined) w.speedKph = kph;
    }
    placed.push(w);
  }
  placed.sort((a, b) => a.alongM - b.alongM);
  const out: RoadAhead[] = [];
  for (const w of placed) {
    const prev = out.findLast((o) => o.kind === w.kind);
    if (prev && w.alongM - prev.alongM < ROAD_WARN.mergeM) continue;
    out.push(w);
  }
  return out;
}

/** Where the posted limit drops (annotation `maxspeed` per geometry segment; unknown segments carry the last limit). */
export function limitDropWarnings(route: Pick<NavRoute, 'cum' | 'maxspeedKph'>): RoadAhead[] {
  const runs: { v: number; start: number; end: number }[] = [];
  for (let i = 0; i < route.maxspeedKph.length; i++) {
    const v = route.maxspeedKph[i];
    if (v == null) continue;
    const start = route.cum[i] ?? 0;
    const end = route.cum[i + 1] ?? start;
    const last = runs[runs.length - 1];
    if (last && last.v === v) last.end = end;
    else runs.push({ v, start, end });
  }
  const out: RoadAhead[] = [];
  for (let k = 1; k < runs.length; k++) {
    const prev = runs[k - 1]!;
    const r = runs[k]!;
    if (r.v <= prev.v - ROAD_WARN.limitDropKph && r.end - r.start >= ROAD_WARN.limitStableM) out.push({ id: `limit:${Math.round(r.start)}`, kind: 'limitDrop', alongM: r.start, speedKph: r.v });
  }
  return out;
}

/** Sharp bends from the route geometry (`advisory.ts`). */
export function curveWarnings(route: Parameters<typeof curveAdvisories>[0]): RoadAhead[] {
  return curveAdvisories(route)
    .filter((c) => c.sharp)
    .map((c) => ({ id: `curve:${Math.round(c.startAlongM)}`, kind: 'curve' as const, alongM: c.startAlongM, speedKph: c.speedKph, sharp: true }));
}

/** Every warning on the route, in route order. `features` is empty until the corridor query has answered. */
export function roadWarningsOf(route: Parameters<typeof curveAdvisories>[0], features: readonly RoadFeature[]): RoadAhead[] {
  return [...featureWarnings(route, features), ...limitDropWarnings(route), ...curveWarnings(route)].sort((a, b) => a.alongM - b.alongM);
}

export function leadDistanceM(kind: RoadWarnKind, speedMps: number): number {
  return Math.min(ROAD_WARN.maxLeadM, Math.max(ROAD_WARN.minLeadM, speedMps * ROAD_WARN.leadS[kind]));
}

/** Announces each warning once, when it comes within its lead distance; disabled kinds are skipped silently. */
export class RoadWarnAnnouncer {
  private said = new Set<string>();
  private lastAt = -Infinity;

  update(warnings: readonly RoadAhead[], alongM: number, speedMps: number, prefs: RoadWarnPrefs, now: number, tzOffsetMin?: number): (RoadAhead & { distanceM: number }) | null {
    for (const w of warnings) {
      if (this.said.has(w.id)) continue;
      const distanceM = w.alongM - alongM;
      if (distanceM < ROAD_WARN.tooCloseM) {
        // Passed (or too close to be useful): never announced later, e.g. after a reroute back onto it.
        if (distanceM < 0) this.said.add(w.id);
        continue;
      }
      if (prefs[w.kind] === false) continue;
      if (distanceM > leadDistanceM(w.kind, speedMps)) continue;
      // Time-window gate (D103): outside the tagged hours the feature stays silent.
      if (!isConditionalActive(w.cond, now, tzOffsetMin)) continue;
      let speedKph = w.speedKph;
      if (w.maxspeedCond) {
        speedKph = activeConditionalMaxspeed(w.maxspeedCond, now, tzOffsetMin);
        if (speedKph === undefined) continue;
      }
      if (now - this.lastAt < ROAD_WARN.minGapMs) return null;
      this.said.add(w.id);
      this.lastAt = now;
      return { ...w, ...(speedKph !== undefined ? { speedKph } : {}), distanceM };
    }
    return null;
  }
}
