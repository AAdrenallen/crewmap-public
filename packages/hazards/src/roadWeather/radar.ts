/**
 * Live 1 km North American precipitation radar WMS tile URLs for GPU RasterSource overlays.
 * - Canada + northern US border: ECCC MSC GeoMet `RADAR_1KM_RRAI` (1 km rain rate, zero-key, unlimited zoom).
 * - CONUS: NOAA/NCEP MRMS `conus_cref_qcd` (composite reflectivity, zero-key, unlimited zoom).
 * Uses 10-minute cache buckets so Mapbox's native tile cache avoids redundant network & battery usage.
 */
export const ECCC_RADAR_WMS = 'https://geo.weather.gc.ca/geomet';
export const NOAA_MRMS_WMS = 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_cref_qcd/ows';
export const RADAR_BUCKET_MS = 10 * 60_000;

export function radarBucket(nowMs: number): number {
  return Math.floor(nowMs / RADAR_BUCKET_MS);
}

/**
 * Returns the best zero-key WMS tile template (`{bbox-epsg-3857}`) for `(lat, lng)` in North America,
 * or `null` outside North America (zero wasted requests).
 */
export function radarTileUrl(lat: number, lng: number, nowMs: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const b = radarBucket(nowMs);
  // Canada + northern border corridor (ECCC 1 km radar covers ~42.5N to 62N across Canada/border).
  if (lat >= 43.0 && lat <= 64.0 && lng >= -141.0 && lng <= -52.0) {
    return (
      `${ECCC_RADAR_WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&FORMAT=image/png&TRANSPARENT=true` +
      `&LAYERS=RADAR_1KM_RRAI&STYLES=&WIDTH=256&HEIGHT=256&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&_t=${b}`
    );
  }
  // CONUS (NOAA/NCEP MRMS composite reflectivity).
  if (lat >= 24.0 && lat < 43.0 && lng >= -126.0 && lng <= -66.0) {
    return (
      `${NOAA_MRMS_WMS}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&FORMAT=image/png&TRANSPARENT=true` +
      `&LAYERS=conus_cref_qcd&WIDTH=256&HEIGHT=256&SRS=EPSG:3857&BBOX={bbox-epsg-3857}&_t=${b}`
    );
  }
  return null;
}

/**
 * ECCC GeoMet `Lightning_2.5km_Density` WMS overlay (zero-key, Canada + northern border corridor).
 * Shares the 10-minute cache bucket with precipitation radar tiles.
 */
export function lightningTileUrl(lat: number, lng: number, nowMs: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 43.0 || lat > 64.0 || lng < -141.0 || lng > -52.0) return null;
  const b = radarBucket(nowMs);
  return (
    `${ECCC_RADAR_WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&FORMAT=image/png&TRANSPARENT=true` +
    `&LAYERS=Lightning_2.5km_Density&STYLES=&WIDTH=256&HEIGHT=256&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&_t=${b}`
  );
}
