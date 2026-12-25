import type { LatLng } from '@crewmap/shared/geo';

/** Lists in search that are answered from open data instead of Mapbox (D158). */
export type NearbyKind = 'bixi' | 'snowLots';

/** Montréal, Laval and Longueuil: the area both lists cover. */
const AREA = { south: 45.38, north: 45.72, west: -74.0, east: -73.4 };

export function inMontrealArea(p: LatLng): boolean {
  return p.lat >= AREA.south && p.lat <= AREA.north && p.lng >= AREA.west && p.lng <= AREA.east;
}

const WORDS: Record<NearbyKind, RegExp> = {
  bixi: /^(bixi|bikes?|bike share|velos?|велосипеды?|бикси)$/,
  snowLots: /^(snow|snow[- ](parking|lots?|clearing|removal( parking)?)|(stationnement )?(neige|deneigement)|снег|уборка снега|парковка (снег|при уборке снега))$/,
};

/** Which list a search asks for (en / fr / ru, the whole query), only where the lists exist; null = ordinary search. */
export function nearbyKind(q: string, at: LatLng | null): NearbyKind | null {
  if (!at || !inMontrealArea(at)) return null;
  const s = q.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC').replace(/\s+/g, ' ');
  if (WORDS.bixi.test(s)) return 'bixi';
  return WORDS.snowLots.test(s) ? 'snowLots' : null;
}

/** Montréal clears snow between November and April. */
export function snowSeason(now: number): boolean {
  const m = new Date(now).getMonth();
  return m >= 10 || m <= 3;
}
