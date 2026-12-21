import Constants from 'expo-constants';
import { platform } from '@crewmap/platform';
import { apiKindOf, apiUnitsOf } from '@crewmap/shared/apiBudget';
import { dedupeNearby, type LatLng } from '@crewmap/shared/geo';
import { classifyMapboxHttpError, validateMapboxToken } from '@crewmap/shared/mapboxKey';
import { parseMatchLimits, type MatchResponse } from '@crewmap/shared/speedLimits';
import { parseWalk, walkingUrl, type WalkRoute } from '@crewmap/shared/parking';
import { fetchPhotonCity } from '@crewmap/hazards';
import { TtlCache } from '@crewmap/shared/ttlCache';
import {
  directionsUrl,
  parseMapboxRoute,
  parseSnap,
  queryToRequest,
  snapUrl,
  type MbDirectionsResponse,
  type NavRoute,
  type RouteExclude,
  type RouteQuery,
  type Snapped,
} from '@crewmap/shared/navigation';
import { meetCategoryUrl, meetMatrixUrl, parseMeetCategory, parseMeetMatrix, type MbMatrixResponse, type MeetPoi } from '@crewmap/shared/meetup';
import { countRequest, countSaved } from './apiBudget';
import { recordError } from './errorLog';
import { useApp } from './store';

const USER_TOKEN_KEY = 'mapbox.userToken';
const DEFAULT_MAPBOX_TOKEN: string = (Constants.expoConfig?.extra?.mapboxPublicToken as string | undefined) ?? '';

let activeToken = DEFAULT_MAPBOX_TOKEN;
let customToken = false;
const tokenListeners = new Set<(token: string) => void>();

export const mapboxToken = (): string => activeToken;
export const hasMapboxToken = (): boolean => activeToken.startsWith('pk.');

export function onMapboxTokenChange(cb: (token: string) => void): () => void {
  tokenListeners.add(cb);
  return () => tokenListeners.delete(cb);
}

function setActiveToken(token: string, isCustom: boolean): void {
  const changed = activeToken !== token || customToken !== isCustom;
  activeToken = token;
  customToken = isCustom;
  useApp.setState((s) => ({
    customMapboxKey: isCustom,
    mapboxTokenRev: changed ? s.mapboxTokenRev + 1 : s.mapboxTokenRev,
  }));
  for (const cb of tokenListeners) {
    try {
      cb(token);
    } catch {
      // ignore listener errors
    }
  }
}

/** Load any user-configured Mapbox token from Keychain/Keystore before map mount. */
export async function loadMapboxToken(): Promise<void> {
  const saved = await platform.keys.get(USER_TOKEN_KEY).catch(() => null);
  const parsed = saved ? validateMapboxToken(saved) : null;
  if (parsed?.ok) {
    setActiveToken(parsed.token, true);
  } else {
    setActiveToken(DEFAULT_MAPBOX_TOKEN, false);
  }
  // A build without a token renders a grey map and skips search/ETAs; make it visible in Diagnostics after boot.
  if (!hasMapboxToken()) recordError('js', new Error('Mapbox token missing from the build config (grey map)'));
}

/** Validate and save a personal Mapbox public token into Keychain/Keystore (iOS & Android). */
export async function saveMapboxToken(
  raw: string,
): Promise<{ ok: true; token: string } | { ok: false; reason: 'empty' | 'prefix' | 'whitespace' | 'short' }> {
  const v = validateMapboxToken(raw);
  if (!v.ok) return v;
  await platform.keys.set(USER_TOKEN_KEY, v.token);
  setActiveToken(v.token, true);
  useApp.setState({ mapboxKeyTrouble: null });
  return v;
}

/** Clear the custom Mapbox token and restore the built-in key. */
export async function clearMapboxToken(): Promise<void> {
  await platform.keys.remove(USER_TOKEN_KEY);
  setActiveToken(DEFAULT_MAPBOX_TOKEN, false);
  useApp.setState({ mapboxKeyTrouble: null });
}

const API = 'https://api.mapbox.com';

const HTTP_TIMEOUT_MS = 12_000;

/** Every Mapbox request goes through here: one daily counter per API (D60, Settings → Help → Diagnostics). */
async function getJson<T>(url: string): Promise<T> {
  if (!useApp.getState().online) throw new Error('offline');
  const kind = apiKindOf(url);
  if (kind) countRequest(kind, apiUnitsOf(url));
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) {
      const trouble = classifyMapboxHttpError(res.status);
      if (trouble) useApp.getState().set({ mapboxKeyTrouble: trouble });
      throw new Error(`Mapbox ${res.status}`);
    }
    if (useApp.getState().mapboxKeyTrouble !== null) useApp.getState().set({ mapboxKeyTrouble: null });
    return await Promise.race([
      res.json() as Promise<T>,
      new Promise<never>((_, reject) => {
        ctl.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
      }),
    ]);
  } finally {
    clearTimeout(to);
  }
}

/** Directions `driving-traffic` with alternatives, banner/voice instructions and maxspeed/congestion annotations. */
export async function directions(from: LatLng, to: LatLng, bearing: number | null, lang: 'en' | 'fr' | 'ru', exclude: RouteExclude[] = []): Promise<NavRoute[]> {
  const url = directionsUrl({ coordinates: [from, to], alternatives: true, bearing, language: lang, exclude }, mapboxToken());
  const res = await getJson<MbDirectionsResponse>(url);
  if (res.code !== 'Ok') throw new Error(res.message ?? res.code);
  return res.routes.map((r, i) => parseMapboxRoute(r, `${res.uuid ?? Date.now()}-${i}`));
}

let queryN = 0;

/** One discovery Directions call (silent vias with radiuses/bearings), parsed like `directions`. */
export async function directionsQuery(q: RouteQuery, lang: 'en' | 'fr' | 'ru'): Promise<NavRoute[]> {
  const n = queryN++;
  const res = await getJson<MbDirectionsResponse>(directionsUrl(queryToRequest(q, lang), mapboxToken()));
  if (res.code !== 'Ok') return [];
  return res.routes.map((r, i) => parseMapboxRoute(r, `${res.uuid ?? Date.now()}-q${n}-${i}`));
}

/** Snaps probe points onto the road network in one Matrix call (road name + snap distance per point). */
export async function snapToRoads(points: LatLng[]): Promise<(Snapped | null)[]> {
  return parseSnap(await getJson<Parameters<typeof parseSnap>[0]>(snapUrl(points, mapboxToken()))).slice(0, points.length);
}

/**
 * Routed ETA + distance from me to each friend (Matrix API, driving-traffic, 1 source × N destinations).
 * ≤ 24 destinations per call; callers throttle (only friends who moved > 300 m or every 5 min).
 */
/** Matrix `driving-traffic` takes at most 10 coordinates per request (Mapbox docs): me + 9 destinations. */
export const TRAFFIC_MATRIX_DESTS = 9;

export async function matrixFrom(me: LatLng, friends: LatLng[]): Promise<{ durationS: (number | null)[]; distanceM: (number | null)[] }> {
  const durationS: (number | null)[] = [];
  const distanceM: (number | null)[] = [];
  for (let i = 0; i < Math.min(friends.length, 24); i += TRAFFIC_MATRIX_DESTS) {
    const chunk = friends.slice(i, Math.min(i + TRAFFIC_MATRIX_DESTS, 24));
    const coords = [me, ...chunk].map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
    const url = `${API}/directions-matrix/v1/mapbox/driving-traffic/${coords}?sources=0&annotations=duration,distance&access_token=${mapboxToken()}`;
    const res = await getJson<{ code: string; durations?: (number | null)[][]; distances?: (number | null)[][] }>(url);
    const d = res.durations?.[0]?.slice(1) ?? [];
    const m = res.distances?.[0]?.slice(1) ?? [];
    for (let k = 0; k < chunk.length; k++) {
      durationS.push(d[k] ?? null);
      distanceM.push(m[k] ?? null);
    }
  }
  return { durationS, distanceM };
}

const etaCache = new TtlCache<number | null>(5 * 60_000, 50);

/**
 * Drive time from me to one place (place / POI screens). Re-opening a screen, or a store change re-running its
 * effect, reused nothing and billed a Matrix element each time: cached 5 min per destination and ~1 km start cell.
 */
export async function etaTo(me: LatLng, dest: LatLng): Promise<number | null> {
  const key = `${me.lat.toFixed(2)},${me.lng.toFixed(2)}>${dest.lat.toFixed(5)},${dest.lng.toFixed(5)}`;
  const now = Date.now();
  const hit = etaCache.get(key, now);
  if (hit !== undefined) {
    countSaved('matrix');
    return hit;
  }
  const s = (await matrixFrom(me, [dest])).durationS[0] ?? null;
  etaCache.set(key, s, now);
  return s;
}

export interface SearchResult {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  category?: string;
}

/**
 * Search Box `/forward` — billed per request (25k/month free), unlike /suggest sessions (2.5k free). Debounced by
 * the caller (350 ms, ≥ 3 characters). Biased to the user's position, limited to Canada.
 */
const searchCache = new TtlCache<SearchResult[]>(24 * 3600_000, 60);

export async function searchForward(q: string, near: LatLng | null, lang: 'en' | 'fr' | 'ru'): Promise<SearchResult[]> {
  // The same text near the same place (~2 km cells) today: the answer has not changed (typing back, re-opening search).
  const cell = near ? `${Math.round(near.lat * 50)},${Math.round(near.lng * 35)}` : '-';
  const key = `${q.trim().toLowerCase()}|${cell}|${lang}`;
  const hit = searchCache.get(key, Date.now());
  if (hit) {
    countSaved('search');
    return hit;
  }
  const out = await searchForwardNet(q, near, lang);
  searchCache.set(key, out, Date.now());
  return out;
}

async function searchForwardNet(q: string, near: LatLng | null, lang: 'en' | 'fr' | 'ru'): Promise<SearchResult[]> {
  // Proximity bias ranks local results first without blocking US/cross-border destinations.
  const p = new URLSearchParams({ q, access_token: mapboxToken(), language: lang, limit: '8' });
  if (near) p.set('proximity', `${near.lng},${near.lat}`);
  const res = await getJson<{
    features: { id?: string; properties: { mapbox_id: string; name: string; full_address?: string; place_formatted?: string; poi_category?: string[] }; geometry: { coordinates: [number, number] } }[];
  }>(`${API}/search/searchbox/v1/forward?${p.toString()}`);
  return dedupeNearby(res.features.map((f) => {
    const r: SearchResult = {
      id: f.properties.mapbox_id,
      name: f.properties.name,
      address: f.properties.full_address ?? f.properties.place_formatted ?? '',
      lat: f.geometry.coordinates[1],
      lng: f.geometry.coordinates[0],
    };
    if (f.properties.poi_category?.[0]) r.category = f.properties.poi_category[0];
    return r;
  }));
}

/** Walking route to the parked car (D67): Directions `walking`, one route, overview geometry only. */
export async function walkingRoute(from: LatLng, to: LatLng, lang: 'en' | 'fr' | 'ru'): Promise<WalkRoute | null> {
  return parseWalk(await getJson<unknown>(walkingUrl(from, to, mapboxToken(), lang)));
}

/** City name for a coordinate (Geocoding v6 reverse, temporary API — 100k/month free; zero-key Photon fallback if no token). Cached by the caller. */
export async function reverseCity(p: LatLng): Promise<string | null> {
  if (!hasMapboxToken()) return fetchPhotonCity(p);
  const url = `${API}/search/geocode/v6/reverse?longitude=${p.lng}&latitude=${p.lat}&types=place&limit=1&access_token=${mapboxToken()}`;
  const res = await getJson<{ features: { properties: { name: string } }[] }>(url);
  return res.features[0]?.properties.name ?? null;
}

/**
 * Posted speed limits when not navigating: Map Matching on the last ~10 fixes with `annotations=maxspeed`
 * (100k/month free). Returns the limit at each of those fixes (the caller caches them per road cell, D60) and at
 * the newest one.
 */
export async function matchLimits(fixes: { lat: number; lng: number; t: number; heading?: number | null }[]): Promise<{ last: number | null; points: { lat: number; lng: number; heading: number | null; kph: number | null }[] }> {
  if (fixes.length < 2) return { last: null, points: [] };
  const pts = fixes.slice(-10);
  const coords = pts.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const ts = pts.map((p) => Math.floor(p.t / 1000)).join(';');
  const url = `${API}/matching/v5/mapbox/driving/${coords}?annotations=maxspeed&overview=false&timestamps=${ts}&tidy=true&access_token=${mapboxToken()}`;
  const res = await getJson<MatchResponse>(url);
  const per = parseMatchLimits(res, pts.length);
  return { last: per[per.length - 1] ?? null, points: pts.map((p, i) => ({ lat: p.lat, lng: p.lng, heading: p.heading ?? null, kph: per[i] ?? null })) };
}

/**
 * Fair meeting point (D86): one Matrix `driving` call, people as sources and candidates as destinations, so the
 * billed elements are people × candidates. Null when the response is unusable (the caller falls back to estimates).
 */
export async function meetMatrix(people: LatLng[], candidates: LatLng[]): Promise<ReturnType<typeof parseMeetMatrix>> {
  return parseMeetMatrix(await getJson<MbMatrixResponse>(meetMatrixUrl(people, candidates, mapboxToken())), people.length, candidates.length);
}

/** Named places (cafés, restaurants) around the fair centre: one Search Box category request. */
export async function meetPlaces(centre: LatLng, radiusM: number, lang: 'en' | 'fr' | 'ru'): Promise<MeetPoi[]> {
  return parseMeetCategory(await getJson<unknown>(meetCategoryUrl(centre, radiusM, mapboxToken(), lang)));
}

/**
 * Drive time (s) from `from` to `to` on `driving-traffic`, no steps or geometry (D115 leave times). With `departAt`
 * the time is predicted for that departure (historic + live traffic); otherwise it is live. Null when no route.
 */
export async function driveTimeS(from: LatLng, to: LatLng, departAt: number | null): Promise<number | null> {
  const coords = [from, to].map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  const when = departAt !== null ? `&depart_at=${new Date(departAt).toISOString().slice(0, 19)}Z` : '';
  const url = `${API}/directions/v5/mapbox/driving-traffic/${coords}?alternatives=false&overview=false&steps=false${when}&access_token=${mapboxToken()}`;
  const res = await getJson<{ code: string; routes?: { duration?: number }[] }>(url);
  const d = res.routes?.[0]?.duration;
  return res.code === 'Ok' && typeof d === 'number' && Number.isFinite(d) ? d : null;
}
