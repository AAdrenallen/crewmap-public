import { memo, useMemo, useState } from 'react';
import { RasterLayer, RasterSource } from '@rnmapbox/maps';
import { RADAR_BUCKET_MS, radarBucket, radarTileUrl } from '@crewmap/hazards';
import { useApp } from '../../core/store';
import { useActiveInterval } from '../useActiveInterval';

const RADAR_STYLE = {
  rasterOpacity: 0.52,
  rasterFadeDuration: 0,
  rasterResampling: 'linear' as const,
};

/**
 * Low-battery GPU precipitation overlay (ECCC GeoMet 1 km in Canada / NOAA MRMS in US).
 * Completely unmounted when disabled, offline, or covered (0 network requests, 0 GPU layers).
 * Refreshes its tile cache-buster at most once every 10 minutes while visible in foreground.
 */
export const RainRadarLayer = memo(function RainRadarLayer({ visible }: { visible: boolean }) {
  const enabled = useApp((s) => s.settings.rainRadar);
  const online = useApp((s) => s.online);
  // Rounded to 0.5°: the tile source only depends on the region, so a new GPS fix must not re-render the layer.
  const lat = useApp((s) => (s.fix ? Math.round(s.fix.lat * 2) / 2 : null));
  const lng = useApp((s) => (s.fix ? Math.round(s.fix.lng * 2) / 2 : null));
  const [bucket, setBucket] = useState(() => radarBucket(Date.now()));

  useActiveInterval(
    () => setBucket(radarBucket(Date.now())),
    RADAR_BUCKET_MS,
    enabled && visible && online,
  );

  const url = useMemo(() => {
    if (!enabled || !visible || !online) return null;
    // Default to Montreal/NE corridor before first GPS fix so radar works immediately on launch.
    return radarTileUrl(lat ?? 45.5, lng ?? -73.6, bucket * RADAR_BUCKET_MS);
  }, [enabled, visible, online, lat, lng, bucket]);

  if (!url) return null;

  return (
    <RasterSource
      key={url}
      id="rain-radar"
      tileUrlTemplates={[url]}
      tileSize={256}
      minZoomLevel={4}
      maxZoomLevel={14}
    >
      <RasterLayer id="rain-radar-layer" slot="middle" style={RADAR_STYLE} />
    </RasterSource>
  );
});
