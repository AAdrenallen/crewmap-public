import { memo, useCallback, useMemo, type ComponentProps } from 'react';
import { CircleLayer, ShapeSource, SymbolLayer, type CircleLayerStyle, type SymbolLayerStyle } from '@rnmapbox/maps';
import { useRouter } from 'expo-router';
import { formatC10, fuelPinPrice, POI_TUNING, poiOnMap } from '@crewmap/hazards';
import { useApp } from '../../core/store';

const COLOR = { fuel: '#F97316', charging: '#22A06B', trafficCamera: '#5B6CFF' } as const;

const S = {
  fuelDot: {
    circleColor: '#F97316',
    circleRadius: ['interpolate', ['linear'], ['zoom'], 10.5, 5.5, 14, 8.5, 17, 11],
    circleStrokeColor: '#FFFFFF',
    circleStrokeWidth: 2.4,
    circleOpacity: ['get', 'op'],
    circleEmissiveStrength: 1,
  } as CircleLayerStyle,
  dot: {
    circleColor: ['get', 'color'],
    circleRadius: ['interpolate', ['linear'], ['zoom'], 11, 4, 16, 8],
    circleStrokeColor: '#FFFFFF',
    circleStrokeWidth: 2,
    circleOpacity: ['get', 'op'],
    circleEmissiveStrength: 1,
  } as CircleLayerStyle,
  fuelPrice: {
    textField: ['get', 'priceLabel'],
    textSize: ['interpolate', ['linear'], ['zoom'], 11, 11, 15, 12.5, 17, 13.5],
    textFont: ['DIN Pro Bold', 'Arial Unicode MS Bold'],
    textOffset: [0, 1.05],
    textAnchor: 'top',
    textColor: '#0B0F1A',
    textHaloColor: '#FFFFFF',
    textHaloWidth: 2.2,
    textHaloBlur: 0.3,
    textAllowOverlap: false,
    textOptional: false,
    symbolSortKey: ['get', 'sortKey'],
    symbolZElevate: true,
    textOcclusionOpacity: 1,
  } as SymbolLayerStyle,
  fuelBrand: {
    textField: ['get', 'brandLabel'],
    textSize: 11,
    textFont: ['DIN Pro Medium', 'Arial Unicode MS Regular'],
    textOffset: [0, 1.05],
    textAnchor: 'top',
    textColor: '#1B2236',
    textHaloColor: '#FFFFFF',
    textHaloWidth: 1.8,
    textOptional: true,
    symbolZElevate: true,
    textOcclusionOpacity: 1,
  } as SymbolLayerStyle,
};
const HITBOX = { width: 36, height: 36 };
type Filter = NonNullable<ComponentProps<typeof CircleLayer>['filter']>;
const FUEL: Filter = ['==', ['get', 'kind'], 'fuel'];
const PRICED_FUEL: Filter = ['all', ['==', ['get', 'kind'], 'fuel'], ['!=', ['get', 'priceLabel'], '']];
const UNPRICED_FUEL: Filter = ['all', ['==', ['get', 'kind'], 'fuel'], ['==', ['get', 'priceLabel'], ''], ['!=', ['get', 'brandLabel'], '']];
const CHARGER: Filter = ['==', ['get', 'kind'], 'charging'];
const CAMERA_POI: Filter = ['==', ['get', 'kind'], 'trafficCamera'];

/** Gas stations with the chosen grade's price, or EV chargers when Electric is chosen, plus MTMD cameras. Labels sit above 3D buildings. */
/** Most places drawn at once; beyond this the ones nearest the map centre win, so a wide view stays fast. */
const MAX_PLACES = 150;
export const PoisLayer = memo(function PoisLayer({ viewport }: { viewport: { north: number; south: number; east: number; west: number } | null }) {
  const router = useRouter();
  const pois = useApp((s) => s.pois);
  const fixLat = useApp((s) => (viewport ? null : (s.fix?.lat ?? null)));
  const fixLng = useApp((s) => (viewport ? null : (s.fix?.lng ?? null)));
  const grade = useApp((s) => s.settings.fuelGrade);
  const on = useApp((s) => s.settings.mapPois);
  const ev = useApp((s) => s.settings.mapEv);
  const shape = useMemo(() => {
    const now = Date.now();
    const center = viewport
      ? { lat: (viewport.north + viewport.south) / 2, lng: (viewport.east + viewport.west) / 2 }
      : fixLat !== null && fixLng !== null
        ? { lat: fixLat, lng: fixLng }
        : null;
    return {
      type: 'FeatureCollection' as const,
      // Only the chosen energy: gas stations with that grade's price, or chargers for Electric (never both).
      features: nearest(on ? pois.filter((p) => poiOnMap(p, ev ? 'electric' : grade)) : [], center).map((p) => {
        const regPrice = fuelPinPrice(p, grade);
        const priceLabel = regPrice ? `⛽ ${formatC10(regPrice.c10)}¢` : '';
        const brandLabel = p.kind === 'fuel' && !regPrice ? `⛽ ${(p.brand ?? p.name ?? '').slice(0, 14)}`.trim() : '';
        const old = regPrice ? now - regPrice.at > POI_TUNING.staleMs : false;
        // Cheaper stations sort higher so Mapbox keeps their price label visible first when zoomed out.
        const sortKey = regPrice ? regPrice.c10 : 9999;
        return {
          type: 'Feature' as const,
          id: p.id,
          properties: { id: p.id, kind: p.kind, color: COLOR[p.kind], priceLabel, brandLabel, sortKey, op: old ? 0.65 : 1 },
          geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
        };
      }),
    };
  }, [pois, grade, on, ev, viewport, fixLat, fixLng]);
  const press = useCallback(
    (e: { features: GeoJSON.Feature[] }) => {
      const id = e.features[0]?.properties?.id as string | undefined;
      if (id) router.push({ pathname: '/poi/[id]', params: { id } });
    },
    [router],
  );
  return (
    <ShapeSource id="pois" shape={shape} onPress={press} hitbox={HITBOX}>
      <CircleLayer id="poi-cams" slot="top" minZoomLevel={11.5} filter={CAMERA_POI} style={S.dot} />
      {/* A Montréal 0.5° cell holds ~600 OSM chargers: only from street zoom (and only when Electric is chosen). */}
      <CircleLayer id="poi-chargers" slot="top" minZoomLevel={13.5} filter={CHARGER} style={S.dot} />
      <CircleLayer id="poi-fuel-dots" slot="top" minZoomLevel={10.5} filter={FUEL} style={S.fuelDot} />
      <SymbolLayer id="poi-fuel-brand" slot="top" minZoomLevel={15} filter={UNPRICED_FUEL} style={S.fuelBrand} />
      <SymbolLayer id="poi-labels" slot="top" minZoomLevel={11} filter={PRICED_FUEL} style={S.fuelPrice} />
    </ShapeSource>
  );
});

function nearest<T extends { lat: number; lng: number }>(list: T[], c: { lat: number; lng: number } | null): T[] {
  if (list.length <= MAX_PLACES) return list;
  if (!c) return list.slice(0, MAX_PLACES);
  const cosLat = Math.cos((c.lat * Math.PI) / 180);
  return list
    .map((p) => {
      const dy = p.lat - c.lat;
      const dx = ((((p.lng - c.lng) + 540) % 360) - 180) * cosLat;
      return { p, d2: dx * dx + dy * dy };
    })
    .sort((a, b) => a.d2 - b.d2)
    .slice(0, MAX_PLACES)
    .map((x) => x.p);
}
