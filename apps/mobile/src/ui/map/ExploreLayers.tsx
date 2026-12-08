import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { FillLayer, LineLayer, ShapeSource, type FillLayerStyle, type LineLayerStyle } from '@rnmapbox/maps';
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

const useExplorePoly = create<{ poly: PolygonGeometry | null }>(() => ({ poly: null }));

/**
 * Explore controller + cover: computes the unexplored polygon when Explore is on and renders the paper cover right
 * beneath `explore-major`. The 8 pencil LineLayers (`ExploreStreetLayers`) live inside CrewMapView's shared
 * `<VectorSource id="streets">` so Explore never duplicates the Streets v8 vector tile cache & VRAM buffers.
 */
export const ExploreLayers = memo(function ExploreLayers({ viewport, zoom }: { viewport: Bounds | null; zoom: number }) {
  const poly = useExplorePoly((s) => s.poly);
  const builtRef = useRef<{ bounds: Bounds; version: number } | null>(null);
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasFix = useApp((s) => s.fix !== null);
  const [tick, setTick] = useState(0);

  useEffect(() => () => useExplorePoly.setState({ poly: null }), []);

  // Only wake while foregrounded AND only trigger a rebuild when explored cells actually changed.
  useActiveInterval(
    () => {
      if (explored().version !== (builtRef.current?.version ?? -1)) setTick((n) => n + 1);
    },
    REBUILD_MS,
    !!viewport && zoom >= MIN_ZOOM,
  );

  useEffect(() => {
    if (!viewport || zoom < MIN_ZOOM) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void loadExplore().then((set) => {
        const cur = builtRef.current;
        const inside = cur && boundsWithin(viewport, cur.bounds);
        const stale = cur && cur.version !== set.version && Date.now() - last.current > REBUILD_MS;
        if (inside && !stale) return;
        const r = unexploredPolygon(set, padBounds(viewport, 0.5));
        last.current = Date.now();
        builtRef.current = { bounds: r.bounds, version: set.version };
        useExplorePoly.setState({ poly: r.polygon });
      });
    }, 350);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [viewport, zoom, tick, hasFix]);

  const shape = useMemo<GeoJSON.Feature | null>(
    () => (poly ? { type: 'Feature', properties: {}, geometry: poly } : null),
    [poly],
  );
  if (!shape) return null;
  return (
    <ShapeSource id="explore-unexplored" shape={shape}>
      <FillLayer id="explore-cover" slot="middle" belowLayerID="explore-major" minZoomLevel={MIN_ZOOM} style={COVER} />
    </ShapeSource>
  );
});

/** Rendered directly inside `<VectorSource id="streets">` in `CrewMapView` to share one Streets v8 tile cache. */
export const ExploreStreetLayers = memo(function ExploreStreetLayers() {
  const poly = useExplorePoly((s) => s.poly);
  const f = useMemo(() => (poly ? within(poly) : null), [poly]);
  const majorFilter = useMemo(() => (f ? all(f, all(['has', 'class'] as unknown as Filter, MAJOR)) : null), [f]);
  const minorFilter = useMemo(() => (f ? all(f, all(['has', 'class'] as unknown as Filter, MINOR)) : null), [f]);
  if (!f || !majorFilter || !minorFilter) return null;
  return (
    <>
      <LineLayer id="explore-major" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={majorFilter} style={S.major} />
      <LineLayer id="explore-major2" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={majorFilter} style={S.majorRedo} />
      <LineLayer id="explore-minor" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={minorFilter} style={S.minor} />
      <LineLayer id="explore-minor2" sourceLayerID="road" slot="middle" minZoomLevel={MIN_ZOOM} filter={minorFilter} style={S.minorRedo} />
      <LineLayer id="explore-building" sourceLayerID="building" slot="middle" minZoomLevel={14} filter={f} style={S.building} />
      <LineLayer id="explore-water" sourceLayerID="water" slot="middle" minZoomLevel={MIN_ZOOM} filter={f} style={S.water} />
      <LineLayer id="explore-water2" sourceLayerID="water" slot="middle" minZoomLevel={MIN_ZOOM} filter={f} style={S.waterRedo} />
      <LineLayer id="explore-waterway" sourceLayerID="waterway" slot="middle" minZoomLevel={MIN_ZOOM} filter={f} style={S.water} />
    </>
  );
});
void z;
