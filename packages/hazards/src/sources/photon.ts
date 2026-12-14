import type { LatLng } from '@crewmap/shared/geo';

/**
 * Zero-key Photon (Komoot / OSM) reverse-geocoding fallback when no Mapbox token is configured.
 * Never called when Mapbox Geocoding v6 is available.
 */
export const PHOTON_REVERSE_URL = 'https://photon.komoot.io/reverse';

export function photonReverseUrl(p: LatLng): string {
  return `${PHOTON_REVERSE_URL}?lon=${p.lng.toFixed(5)}&lat=${p.lat.toFixed(5)}`;
}

export function parsePhotonCity(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const features = (body as { features?: { properties?: Record<string, unknown> }[] }).features;
  if (!Array.isArray(features) || features.length === 0) return null;
  const props = features[0]?.properties;
  if (!props) return null;
  for (const k of ['city', 'town', 'village', 'municipality', 'county', 'state']) {
    const v = props[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

export async function fetchPhotonCity(p: LatLng): Promise<string | null> {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 7000);
  try {
    const res = await fetch(photonReverseUrl(p), {
      headers: { Accept: 'application/json', 'User-Agent': 'CrewMap/1.0 (private P2P navigation)' },
      signal: ctl.signal,
    });
    if (!res.ok) return null;
    return parsePhotonCity(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(to);
  }
}
