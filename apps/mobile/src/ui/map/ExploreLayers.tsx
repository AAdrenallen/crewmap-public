import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { FillLayer, LineLayer, ShapeSource, VectorSource, type FillLayerStyle, type LineLayerStyle } from '@rnmapbox/maps';
import { boundsWithin, padBounds, unexploredPolygon, type Bounds, type PolygonGeometry } from '@crewmap/shared/explore';
import { explored, loadExplore } from '../../core/explore';
import { useApp } from '../../core/store';
import { useActiveInterval } from '../useActiveInterval';

const MIN_ZOOM = 11;
const REBUILD_MS = 4000;
const PAPER = '#f3ead6';
const GRAPHITE = '#4b4b4f';

type Filter = NonNullable<React.ComponentProps<typeof LineLayer>['filter']>;
const z = (...stops: number[]) => stops;

const COVER: FillLayerStyle = { fillColor: PAPER, fillOpacity: 1, fillAntialias: false };
const pencil = (width: unknown[], opacity: number, offset = 0): LineLayerStyle => ({
  lineColor: GRAPHITE,
  lineOpacity: opacity,
  lineWidth: width as never,
  lineOffset: offset,
  lineCap: 'round',
  lineJoin: 'round',
});
const ROAD_W = ['interpolate', ['linear'], ['zoom'], 11, 0.5, 15, 1.4, 18, 3] as unknown[];
const MAJOR_W = ['interpolate', ['linear'], ['zoom'], 11, 0.9, 15, 2.2, 18, 4.2] as unknown[];
const THIN_W = ['interpolate', ['linear'], ['zoom'], 11, 0.3, 15, 0.6, 18, 1.1] as unknown[];
const MAJOR = ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary'], true, false] as unknown as Filter;
const MINOR = ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary'], false, true] as unknown as Filter;
const S = {
  major: pencil(MAJOR_W, 0.85),
  majorRedo: pencil(THIN_W, 0.55, 0.9),
  minor: pencil(ROAD_W, 0.7),
  minorRedo: pencil(THIN_W, 0.4, -0.8),
  building: pencil(THIN_W, 0.75),
  water: pencil(ROAD_W, 0.6),
  waterRedo: pencil(THIN_W, 0.4, 1.1),
};

const within = (poly: PolygonGeometry): Filter => ['within', poly] as unknown as Filter;
const all = (a: Filter, b: Filter): Filter => ['all', a, b] as unknown as Filter;

/**
 * Explore mode: a paper-coloured cover over the normal map with pencil-style outlines on top, both limited to
 * "world minus explored cells" for the current viewport (polygon holes; the line layers use a `within` filter). The
 * polygon is rebuilt only when the viewport leaves the last built area or new cells appeared (>= REBUILD_MS apart).
 * Mounted only while the setting is on; nothing runs otherwise.
 */
export const ExploreLayers = memo(function ExploreLayers({ viewport, zoom }: { viewport: Bounds | null; zoom: number }) {
  const [built, setBuilt] = useState<{ polygon: PolygonGeometry; bounds: Bounds; version: number } | null>(null);
  const builtVersion = useRef(-1);
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasFix = useApp((s) => s.fix !== null);
  const [tick, setTick] = useState(0);

  // Only wake while foregrounded AND only trigger a rebuild when explored cells actually changed.
  useActiveInterval(
    () => {
      if (explored().version !== builtVersion.current) setTick((n) => n + 1);
    },
    REBUILD_MS,
    !!viewport && zoom >= MIN_ZOOM,
  );

  useEffect(() => {
    if (!viewport || zoom < MIN_ZOOM) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void loadExplore().then((set) => {
        const inside = built && boundsWithin(viewport, built.bounds);
        const stale = built && built.version !== set.version && Date.now() - last.current > REBUILD_MS;
        if (inside && !stale) return;
        const r = unexploredPolygon(set, padBounds(viewport, 0.5));
        last.current = Date.now();
        builtVersion.current = set.version;
        setBuilt({ polygon: r.polygon, bounds: r.bounds, version: set.version });
      });
    }, 350);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // `built` is read, not a trigger: rebuilding on its own output would loop.
  }, [viewport, zoom, tick, hasFix]);

  const shape = useMemo<GeoJSON.Feature | null>(
    () => (built ? { type: 'Feature', properties: {}, geometry: built.polygon } : null),
    [built],
  );
  const f = useMemo(() => (built ? within(built.polygon) : null), [built]);
  const majorFilter = useMemo(() => (f ? all(f, all(['has', 'class'] as unknown as Filter, MAJOR)) : null), [f]);
  const minorFilter = useMemo(() => (f ? all(f, all(['has', 'class'] as unknown as Filter, MINOR)) : null), [f]);
  if (!shape || !f || !majorFilter || !minorFilter) return null;
  return (
    <>
      <ShapeSource id="explore-unexplored" shape={shape}>
        <FillLayer id="explore-cover" slot="middle" minZoomLevel={MIN_ZOOM} style={COVER} />
      </ShapeSource>
      {/* Share ONE Streets VectorSource across all 8 pencil layers (avoids 8x native vector tile cache & VRAM). */}
      <VectorSource id="explore-streets-src" url="mapbox://mapbox.mapbox-streets-v8">
        <LineLayer id="explore-major" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={majorFilter} style={S.major} />
        <LineLayer id="explore-major2" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={majorFilter} style={S.majorRedo} />
        <LineLayer id="explore-minor" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={minorFilter} style={S.minor} />
        <LineLayer id="explore-minor2" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={minorFilter} style={S.minorRedo} />
        <LineLayer id="explore-building" sourceLayerID="building" slot="middle" minZoomLevel={14} filter={f} style={S.building} />
        <LineLayer id="explore-water" sourceLayerID="water" slot="middle" minZoomLevel={MIN_ZOOM} filter={f} style={S.water} />
        <LineLayer id="explore-water2" sourceLayerID="water" slot="middle" minZoomLevel={MIN_ZOOM} filter={f} style={S.waterRedo} />
        <LineLayer id="explore-waterway" sourceLayerID="waterway" slot="middle" minZoomLevel={MIN_ZOOM} filter={f} style={S.water} />
      </VectorSource>
    </>
  );
});
void z;
