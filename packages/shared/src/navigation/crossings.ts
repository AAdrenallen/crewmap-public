import { haversineM, type LatLng } from '../geo';

/**
 * Montréal / Québec bridge and tunnel crossing briefing (D102). A static table of the big river crossings (public
 * landmarks, rough spans) and a pure briefing: when the route is within `briefM` of entering a span, summarise the
 * active MTMD / 511 incidents on it and name the nearest clear parallel crossing. Uses only the already-fetched
 * Québec feed: zero requests. Once per trip per crossing (caller keeps the announced set).
 */
export interface QcCrossing {
  id: string;
  name: string;
  /** Span bounding box. */
  bbox: { south: number; west: number; north: number; east: number };
  /** Approach radius of the crossing, m (3.5–6 km: ramps and approaches count as the crossing). */
  approachM: number;
  /** Lower-case, accent-free names an event's street or description may use. */
  aliases: string[];
}

export const QC_CROSSINGS: readonly QcCrossing[] = [
  { id: 'champlain', name: 'Champlain', bbox: { south: 45.452, west: -73.53, north: 45.478, east: -73.495 }, approachM: 6000, aliases: ['champlain', 'a-10', 'a10'] },
  { id: 'victoria', name: 'Victoria', bbox: { south: 45.485, west: -73.545, north: 45.502, east: -73.5 }, approachM: 3500, aliases: ['victoria'] },
  { id: 'jacques-cartier', name: 'Jacques-Cartier', bbox: { south: 45.505, west: -73.55, north: 45.525, east: -73.495 }, approachM: 5000, aliases: ['jacques-cartier', 'jacques cartier'] },
  { id: 'lhlf', name: 'La Fontaine', bbox: { south: 45.575, west: -73.525, north: 45.605, east: -73.47 }, approachM: 5000, aliases: ['la fontaine', 'lafontaine', 'louis-hippolyte', 'louis-h'] },
  { id: 'mercier', name: 'Honoré-Mercier', bbox: { south: 45.405, west: -73.685, north: 45.43, east: -73.645 }, approachM: 4500, aliases: ['honore-mercier', 'honore mercier', 'mercier'] },
  { id: 'pie-ix', name: 'Pie-IX', bbox: { south: 45.59, west: -73.625, north: 45.62, east: -73.59 }, approachM: 3500, aliases: ['pie-ix', 'pie ix'] },
  { id: 'papineau-leblanc', name: 'Papineau-Leblanc', bbox: { south: 45.588, west: -73.585, north: 45.615, east: -73.555 }, approachM: 3500, aliases: ['papineau-leblanc', 'papineau'] },
  { id: 'pierre-laporte', name: 'Pierre-Laporte', bbox: { south: 46.735, west: -71.325, north: 46.76, east: -71.304 }, approachM: 5000, aliases: ['pierre-laporte', 'pierre laporte'] },
  { id: 'quebec', name: 'Québec', bbox: { south: 46.74, west: -71.303, north: 46.762, east: -71.283 }, approachM: 4000, aliases: ['pont de quebec', 'quebec bridge'] },
];

export const CROSSING_BRIEF = {
  /** Brief this far (m) before the approach of the crossing. */
  briefM: 4000,
  types: ['accident', 'closure', 'construction', 'hazard'] as readonly string[],
} as const;

/** The slice of a Québec feed hazard the briefing reads. */
export interface CrossingEvent {
  id: string;
  type: string;
  lat: number;
  lng: number;
  street?: string | null;
  description?: string | null;
}

export interface CrossingRoute {
  geometry: LatLng[];
  cum: number[];
}

export interface CrossingBrief {
  id: string;
  speechKey: 'wx.crossing.incidents' | 'wx.crossing.incidentsAlt';
  params: { name: string; n: number; alt?: string };
}

const inBox = (c: QcCrossing, p: LatLng, padDeg = 0): boolean =>
  p.lat >= c.bbox.south - padDeg && p.lat <= c.bbox.north + padDeg && p.lng >= c.bbox.west - padDeg && p.lng <= c.bbox.east + padDeg;

const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Events of the feed that sit on a crossing (in its span box, or naming it). */
export function eventsOnCrossing(c: QcCrossing, events: readonly CrossingEvent[]): CrossingEvent[] {
  return events.filter((e) => {
    if (!CROSSING_BRIEF.types.includes(e.type) || e.id.startsWith('quebec:cond:')) return false;
    if (inBox(c, e)) return true;
    const text = norm(`${e.street ?? ''} ${e.description ?? ''}`);
    return text !== '' && c.aliases.some((a) => (a.length > 4 ? text.includes(a) : new RegExp(`\\b${a}\\b`).test(text))) && inBox(c, e, 0.05);
  });
}

/** Along-route distance (m) at which the route first enters the crossing's span box, or null. */
export function crossingEntryM(c: QcCrossing, route: CrossingRoute): number | null {
  for (let i = 0; i < route.geometry.length; i++) if (inBox(c, route.geometry[i]!)) return route.cum[i] ?? 0;
  return null;
}

/**
 * The briefing to speak now, or null: the route enters a crossing's span within `briefM` of the approach, that
 * crossing has active incidents and was not briefed yet. Names the nearest parallel crossing with no incident.
 */
export function crossingBriefing(
  alongM: number,
  route: CrossingRoute,
  events: readonly CrossingEvent[],
  announced: ReadonlySet<string>,
  cfg = CROSSING_BRIEF,
): CrossingBrief | null {
  for (const c of QC_CROSSINGS) {
    if (announced.has(c.id)) continue;
    const entry = crossingEntryM(c, route);
    if (entry === null) continue;
    const toApproach = entry - c.approachM - alongM;
    // Not yet inside the lead window, or already past the span.
    if (toApproach > cfg.briefM || alongM > entry + 1500) continue;
    const here = eventsOnCrossing(c, events);
    if (here.length === 0) continue;
    const centre = { lat: (c.bbox.south + c.bbox.north) / 2, lng: (c.bbox.west + c.bbox.east) / 2 };
    let alt: QcCrossing | null = null;
    let best = Infinity;
    for (const o of QC_CROSSINGS) {
      if (o.id === c.id || eventsOnCrossing(o, events).length > 0) continue;
      const d = haversineM(centre, { lat: (o.bbox.south + o.bbox.north) / 2, lng: (o.bbox.west + o.bbox.east) / 2 });
      if (d < best && d <= 15_000) {
        best = d;
        alt = o;
      }
    }
    return alt
      ? { id: c.id, speechKey: 'wx.crossing.incidentsAlt', params: { name: c.name, n: here.length, alt: alt.name } }
      : { id: c.id, speechKey: 'wx.crossing.incidents', params: { name: c.name, n: here.length } };
  }
  return null;
}
