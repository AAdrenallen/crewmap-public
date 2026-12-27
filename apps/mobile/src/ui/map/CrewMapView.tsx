import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { AppState, Dimensions, PixelRatio, StyleSheet, Text, View } from 'react-native';
import { followPaddingFor, previewPaddingFor, useLayoutMode } from '../layout';
import Mapbox, {
  Atmosphere,
  Camera,
  CameraGestureObserver,
  CircleLayer,
  CustomLocationProvider,
  FillExtrusionLayer,
  FillLayer,
  HeatmapLayer,
  Images,
  LineLayer,
  MapView,
  MarkerView,
  RasterDemSource,
  ShapeSource,
  StyleImport,
  SymbolLayer,
  Terrain,
  VectorSource,
  type CircleLayerStyle,
  type FillLayerStyle,
  type HeatmapLayerStyle,
  type LineLayerStyle,
  type SymbolLayerStyle,
} from '@rnmapbox/maps';
import { RURAL_BUILDING_FILTER, RURAL_MIN_ZOOM, ruralBuildingStyle } from './ruralBuildings';
import { resolveMapAppearance,WORLD_TINT_GEOJSON, type ResolvedMapAppearance } from './mapAppearance';
import { policeDensity, type MergedHazard } from '@crewmap/hazards';
import { formatClock, formatMinutes } from '@crewmap/shared/units';
import { minutesLeft } from '@crewmap/shared/companions';
import { t } from '@crewmap/shared/i18n';
import { agoParts } from '@crewmap/shared/friend';
import { markerState } from '@crewmap/shared/location';
import { BatteryIcon } from '../kit';
import { useNow } from '../friend/useNow';
import { lightPreset } from '@crewmap/shared/sun';
import { bearingDeg, slicePolyline } from '@crewmap/shared/geo';
import type { NavRoute } from '@crewmap/shared/navigation';
import type { Place } from '@crewmap/shared/places';
import type { BBox } from '@crewmap/shared/geo';
import { mapboxToken, onMapboxTokenChange } from '../../core/mapbox';
import { useApp, type AppState as StoreState } from '../../core/store';
import { afterModal } from '../afterModal';
import { useActiveInterval } from '../useActiveInterval';
import { palette } from '../theme';
import { MapSprite } from './Sprites';
import { HAZARD_ICON } from './hazardIcons';
import { ExploreLayers, ExploreStreetLayers } from './ExploreLayers';
import { RainRadarLayer } from './RainRadarLayer';
import { PlacesLayer } from './PlacesLayer';
import { PoisLayer } from './PoisLayer';
import { POI_LABEL_FILTER } from './poiLabels';
import { setMapBearing, setMapBounds, setMapZoom, useFrameHeading, useMapBearing } from './mapBearing';
import { CompanionRoutes } from './CompanionRoutes';
import { FollowedDrive } from './FollowedDrive';
import { useDriveAlong } from '../../core/companions';
import { ParkedCar } from './ParkedCar';
import { GhostCar } from './GhostCar';
import { ROUTE_COLORS, alternativeFeatures, colorOfRoute, progressCum, routeGradient, routeLine, solidGradient, trimFraction } from './routeColors';
import { fitBounds } from '@crewmap/shared/cameraFit';
import { setProjector } from './projector';
import { useFriendPose, useSelfMotion, useSelfPose } from './motion';
import { CLUSTER, clusterCrew, clusterTap, isSameSpot, sameSpotForZoom } from '@crewmap/shared/crewCluster';
import { ClusterMarker, ClusterSheet, type CrewCluster } from './CrewClusters';
import { getLastCenter } from '../../core/lastCenter';
import { finite } from '../../core/errorScrub';
import { onMapboxImageMissing, onMapboxLoadingError } from '../../core/errorLog';

Mapbox.setAccessToken(mapboxToken());
onMapboxTokenChange((token) => Mapbox.setAccessToken(token));
// No Mapbox telemetry: privacy, and no background event uploads (CPU, radio).
Mapbox.setTelemetryEnabled(false);

const HAZARD_IMAGES = Object.fromEntries(Object.entries(HAZARD_ICON).map(([k, v]) => [`hz-${k}`, v]));
/** Hazards reported within this window get a halo. */
const HAZARD_FRESH_MS = 2 * 60_000;
/** Native camera-steady events: at most this often during continuous follow (viewport + sprite bearing refresh). */
const CAMERA_POLL_MS = 500;
/** Light preset is re-evaluated this often (dawn/dusk transitions are 30-min windows). */
const PRESET_EVERY_MS = 60_000;
/**
 * Terrain exaggeration. Terrain costs GPU on every frame (and lifts every 3D layer); 1.15 keeps relief readable
 * at driving pitch for clearly less overdraw than the former 1.4.
 */
const TERRAIN_STYLE = { exaggeration: 1.15 };

export interface CrewMapHandle {
  recenter(): void;
  flyTo(lat: number, lng: number, zoom?: number): void;
}

// Static layer styles: module constants so the native side never re-applies them on a re-render.
const lineW = (z0: number, w0: number, z1: number, w1: number): LineLayerStyle['lineWidth'] => [
  'interpolate',
  ['linear'],
  ['zoom'],
  z0,
  w0,
  z1,
  w1,
];
const line = (s: LineLayerStyle) => s;
const circle = (s: CircleLayerStyle) => s;
const symbol = (s: SymbolLayerStyle) => s;
const heatmap = (s: HeatmapLayerStyle) => s;
const poiDot = (color: string): CircleLayerStyle => ({
  circleColor: color,
  circleRadius: ['interpolate', ['linear'], ['zoom'], 12, 2.2, 17, 3.6],
  circleStrokeColor: '#FFFFFF',
  circleStrokeWidth: 1,
  circlePitchAlignment: 'map',
  circleEmissiveStrength: 1,
});
const poiName = (color: string, halo: string): SymbolLayerStyle => ({
  textField: ['get', 'name'],
  textFont: ['DIN Pro Medium', 'Arial Unicode MS Regular'],
  textSize: ['interpolate', ['linear'], ['zoom'], 12, 11, 17, 13],
  textMaxWidth: 8,
  textAnchor: 'bottom',
  textOffset: [0, -0.4],
  textColor: color,
  textHaloColor: halo,
  textHaloWidth: 1.4,
  textAllowOverlap: false,
  textOptional: false,
  // Name sits on top of the place's 3D building, and stays fully drawn when a 3D building is in front of it.
  symbolZElevate: true,
  textOcclusionOpacity: 1,
  symbolSortKey: ['get', 'filterrank'],
  textEmissiveStrength: 1,
});
const S = {
  poiDot: poiDot('#6B7280'),
  poiDotNight: poiDot('#A5B4FC'),
  poiName: poiName('#1F2937', '#FFFFFF'),
  poiNameNight: poiName('#E5E7EB', '#0B0F1A'),
  tunnel: line({
    lineColor: '#8A93A8',
    lineOpacity: 0.35,
    lineWidth: lineW(12, 1, 17, 8),
    lineDasharray: [1, 1.2],
  }),
  bridgeShadow: line({
    lineColor: '#000000',
    lineOpacity: 0.28,
    lineBlur: 3,
    lineTranslate: [3, 5],
    lineWidth: lineW(12, 3, 17, 16),
  }),
  ramps: line({ lineColor: '#FFB224', lineOpacity: 0.75, lineWidth: lineW(13, 1.5, 17, 6) }),
  rampChevrons: symbol({
    symbolPlacement: 'line',
    symbolSpacing: 60,
    textField: '›',
    textSize: 18,
    textColor: '#B76E00',
    textHaloColor: '#FFFFFF',
    textHaloWidth: 1.5,
    textKeepUpright: false,
    textRotationAlignment: 'map',
  }),
  // Our route layers are emissive (lineEmissiveStrength 1): the Standard style lights custom layers with its
  // light preset, and at dusk / night unlit lines turned near-black (the "black alternatives" bug).
  altCasing: line({
    lineColor: '#FFFFFF',
    lineWidth: 9,
    lineOpacity: 0.7,
    lineCap: 'round',
    lineJoin: 'round',
    lineEmissiveStrength: 1,
  }),
  altLine: line({ lineColor: ['coalesce', ['get', 'color'], ROUTE_COLORS[1]], lineWidth: 6, lineOpacity: 0.8, lineCap: 'round', lineJoin: 'round', lineEmissiveStrength: 1 }),
  routeCasing: line({ lineColor: '#1F2A8A', lineWidth: 11, lineCap: 'round', lineJoin: 'round', lineEmissiveStrength: 1 }),
  routeCasingNav: line({ lineColor: '#1F2A8A', lineWidth: 13, lineCap: 'round', lineJoin: 'round', lineEmissiveStrength: 1 }),
  // Colour comes from lineGradient (set per route in RouteLayer); a gradient line takes no lineColor.
  routeLine: line({ lineWidth: 8, lineCap: 'round', lineJoin: 'round', lineEmissiveStrength: 1 }),
  routeLineNav: line({ lineWidth: 9, lineCap: 'round', lineJoin: 'round', lineEmissiveStrength: 1 }),
  rampGlow: line({ lineColor: palette.sun, lineWidth: 18, lineOpacity: 0.45, lineBlur: 6, lineEmissiveStrength: 1 }),
  rampLine: line({ lineColor: '#FFFFFF', lineWidth: 5, lineDasharray: [2, 1.5], lineEmissiveStrength: 1 }),
  heat: heatmap({
    heatmapWeight: ['get', 'w'],
    heatmapRadius: 30,
    heatmapOpacity: 0.55,
    heatmapColor: [
      'interpolate',
      ['linear'],
      ['heatmap-density'],
      0,
      'rgba(91,108,255,0)',
      0.4,
      'rgba(91,108,255,0.5)',
      1,
      'rgba(229,72,77,0.85)',
    ],
  }),
  // Static halo for fresh reports (was a 700 ms JS-driven pulse that re-rendered the whole map).
  hazardHalo: circle({
    circleColor: palette.sun,
    circleRadius: 20,
    circleOpacity: 0.28,
    circleStrokeColor: palette.sun,
    circleStrokeWidth: 2,
    circleStrokeOpacity: 0.7,
    circlePitchAlignment: 'map',
  }),
};
/** Layer filter expression type (not exported by rnmapbox). */
type Filter = NonNullable<ComponentProps<typeof LineLayer>['filter']>;
const FRESH_FILTER: Filter = ['==', ['get', 'fresh'], true];
const TUNNEL_FILTER: Filter = ['==', ['get', 'structure'], 'tunnel'];
const BRIDGE_FILTER: Filter = ['==', ['get', 'structure'], 'bridge'];
const DECK_FILTER: Filter = [
  'all',
  ['==', ['get', 'structure'], 'bridge'],
  [
    'match',
    ['get', 'class'],
    [
      'motorway',
      'trunk',
      'primary',
      'secondary',
      'tertiary',
      'motorway_link',
      'trunk_link',
      'primary_link',
      'street',
      'street_limited',
    ],
    true,
    false,
  ],
];
const RAMP_FILTER: Filter = [
  'match',
  ['get', 'class'],
  ['motorway_link', 'trunk_link', 'primary_link'],
  true,
  false,
];
const CHEVRON_FILTER: Filter = ['match', ['get', 'class'], ['motorway_link', 'trunk_link'], true, false];
/** (i) button width + gap: the wordmark sits just left of it. */
const ATTRIB_W = 30;
const HITBOX = { width: 24, height: 24 };
const MARKER_ANCHOR = { x: 0.5, y: 0.85 };

/** Resolved Mapbox Standard lighting, tone, atmosphere and tint from Settings. */
export function useMapAppearance(active = true): ResolvedMapAppearance {
  const mapTheme = useApp((s) => s.settings.mapTheme ?? 'adaptive');
  const mapCustomLevel = useApp((s) => s.settings.mapCustomLevel ?? 'dusk');
  const mapCustomTone = useApp((s) => s.settings.mapCustomTone ?? 'default');
  const hasFix = useApp((s) => s.fix !== null);
  const compute = () => {
    const f = useApp.getState().fix;
    return f ? lightPreset(Date.now(), f.lat, f.lng) : 'day';
  };
  const [sunPreset, setSunPreset] = useState(compute);
  useEffect(() => {
    if (mapTheme === 'adaptive' && active) setSunPreset(compute());
  }, [hasFix, mapTheme, active]);
  useActiveInterval(() => setSunPreset(compute()), PRESET_EVERY_MS, mapTheme === 'adaptive' && active);
  return useMemo(
    () => resolveMapAppearance(mapTheme, mapCustomLevel, mapCustomTone, sunPreset),
    [mapTheme, mapCustomLevel, mapCustomTone, sunPreset],
  );
}

/** Optional custom-mood atmosphere + `slot="bottom"` ground tint (always keeps its ShapeSource mounted to avoid rnmapbox unmount races). */
export const MapMoodLayers = memo(function MapMoodLayers({ appearance }: { appearance: ResolvedMapAppearance }) {
  const tintStyle = useMemo<FillLayerStyle>(
    () => ({
      fillColor: appearance.groundTint?.color ?? '#000000',
      fillOpacity: appearance.groundTint?.opacity ?? 0,
    }),
    [appearance.groundTint?.color, appearance.groundTint?.opacity],
  );
  return (
    <>
      {appearance.atmosphere && <Atmosphere style={appearance.atmosphere} />}
      <ShapeSource id="map-mood-tint" shape={WORLD_TINT_GEOJSON}>
        <FillLayer id="map-mood-tint-fill" slot="bottom" style={tintStyle} />
      </ShapeSource>
    </>
  );
});

/** Index of the ramp step being highlighted (-1 when none): changes a few times per route, not per fix. */
const rampStepSel = (s: StoreState): number => {
  const p = s.nav?.progress;
  if (!s.nav || !p?.upcomingRamp) return -1;
  return s.nav.route.steps.findIndex((st) => st.isRamp && st.endAlongM >= p.alongM);
};

// Route traffic signals / stop / yield signs from Directions intersections (Streets v8 tiles carry none). Always mounted.
const CONTROL_STYLE = circle({
  circleRadius: ['interpolate', ['linear'], ['zoom'], 14, 3, 18, 7],
  circleColor: ['match', ['get', 'kind'], 'stop', '#D32F2F', 'yield', '#F9A825', '#263238'],
  circleStrokeColor: ['match', ['get', 'kind'], 'signal', '#FFC107', '#FFFFFF'],
  circleStrokeWidth: 2,
  circlePitchAlignment: 'map',
});
const TrafficControlsLayer = memo(function TrafficControlsLayer({ route, navigating }: { route: NavRoute | null; navigating: boolean }) {
  // While navigating, controls already driven past go with the trimmed trail; rebuilt only when that count changes.
  const fromM = useTrimFromM(route, navigating);
  const controls = route?.trafficControls;
  let passed = 0;
  if (controls && fromM > 0) while (passed < controls.length && (controls[passed]!.alongM ?? Infinity) < fromM) passed++;
  const shape = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: (controls ?? []).slice(passed).map((c) => ({ type: 'Feature', properties: { kind: c.kind }, geometry: { type: 'Point', coordinates: [c.lng, c.lat] } })),
    }),
    [controls, passed],
  );
  return (
    <ShapeSource id="route-controls" shape={shape}>
      <CircleLayer id="route-controls-dots" slot="top" minZoomLevel={14} style={CONTROL_STYLE} />
    </ShapeSource>
  );
});

/**
 * Distance along `route` already driven (0 when not navigating). A switch/reroute replaces the route but keeps the
 * old route's progress until the next fix: never trim the new route by it, or its start would vanish for a moment.
 */
function useTrimFromM(route: NavRoute | null, navigating: boolean): number {
  // Quantize to 25 m steps so RouteLayer / TrafficControlsLayer don't rebuild styles & bridge expressions every 1 s.
  const alongQ = useApp((s) =>
    navigating && s.nav?.active && s.nav.route.id === route?.id && s.nav.progress
      ? Math.floor(s.nav.progress.alongM / 25) * 25
      : 0,
  );
  return alongQ;
}

// Always mounted (empty when there is no route): unmounting the source while its layers update raced into
// "Source 'route' is not in style" when navigation ended.
const EMPTY_ROUTE: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const RouteLayer = memo(function RouteLayer({ route, navigating, color }: { route: NavRoute | null; navigating: boolean; color: string }) {
  // Geometry and traffic gradient are built once per route; per fix only the trim fraction (a style prop) changes.
  const fromM = useTrimFromM(route, navigating);
  const built = useMemo(() => {
    const feature = route ? routeLine(route) : null;
    if (!route || !feature) return null;
    const prog = progressCum(route.geometry);
    return { shape: feature, prog, gradient: routeGradient(route, color, prog) };
  }, [route, color]);
  const trim = built && route ? trimFraction(route.cum, built.prog, fromM) : 0;
  const styles = useMemo(() => {
    const lineTrimOffset: [number, number] = [0, trim];
    const casing = navigating ? S.routeCasingNav : S.routeCasing;
    const lineStyle = navigating ? S.routeLineNav : S.routeLine;
    return {
      casing: { ...casing, lineTrimOffset },
      line: { ...lineStyle, lineGradient: (built?.gradient ?? solidGradient(color)) as unknown as LineLayerStyle['lineGradient'], lineTrimOffset },
    };
  }, [built, trim, navigating, color]);
  return (
    <ShapeSource id="route" shape={built?.shape ?? EMPTY_ROUTE} lineMetrics>
      <LineLayer id="route-casing" slot="middle" style={styles.casing} />
      <LineLayer id="route-line" slot="middle" style={styles.line} />
    </ShapeSource>
  );
});

const RampLayer = memo(function RampLayer() {
  const route = useApp((s) => s.nav?.route ?? null);
  const idx = useApp(rampStepSel);
  const shape = useMemo(() => {
    const st = idx >= 0 ? route?.steps[idx] : undefined;
    if (!route || !st) return null;
    const line = slicePolyline(route.geometry, route.cum, st.startAlongM, st.endAlongM);
    // A LineString needs 2+ positions; a degenerate slice makes Mapbox reject the source.
    if (line.length < 2) return null;
    return {
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'LineString' as const, coordinates: line.map((p) => [p.lng, p.lat]) },
    };
  }, [route, idx]);
  if (!shape) return null;
  return (
    <ShapeSource id="ramp-hl" shape={shape}>
      <LineLayer id="ramp-hl-glow" slot="top" style={S.rampGlow} />
      <LineLayer id="ramp-hl-line" slot="top" style={S.rampLine} />
    </ShapeSource>
  );
});

const HazardLayers = memo(function HazardLayers({
  driving,
  onPress,
}: {
  driving: boolean;
  onPress: (h: MergedHazard) => void;
}) {
  const hazards = useApp((s) => s.hazards);
  const hazardAlerts = useApp((s) => s.settings.hazardAlerts);
  // Minute tick only while a hazard is within the fresh-halo window; zero GeoJSON rebuilds on an idle map.
  const [minute, setMinute] = useState(0);
  const hazardsRef = useRef(hazards);
  hazardsRef.current = hazards;
  useActiveInterval(() => {
    const now = Date.now();
    if (hazardsRef.current.some((h) => now - h.latestReportAt <= HAZARD_FRESH_MS + 65_000)) {
      setMinute((m) => m + 1);
    }
  }, 60_000, hazardAlerts);
  const hazardShape = useMemo(() => {
    if (!hazardAlerts) return { type: 'FeatureCollection' as const, features: [] };
    const now = Date.now();
    return {
      type: 'FeatureCollection' as const,
      features: hazards.map((h) => ({
        type: 'Feature' as const,
        id: h.id,
        properties: { id: h.id, icon: `hz-${h.type}`, fresh: now - h.latestReportAt < HAZARD_FRESH_MS },
        geometry: { type: 'Point' as const, coordinates: [h.lng, h.lat] },
      })),
    };
  }, [hazards, hazardAlerts, minute]);
  const densityShape = useMemo(
    () => ({
      type: 'FeatureCollection' as const,
      features: !hazardAlerts
        ? []
        : policeDensity(hazards).map((p) => ({
            type: 'Feature' as const,
            properties: { w: p.weight },
            geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
          })),
    }),
    [hazards, hazardAlerts],
  );
  const iconStyle = useMemo(
    () =>
      symbol({
        iconImage: ['get', 'icon'],
        iconAnchor: 'bottom',
        iconSize: ['interpolate', ['linear'], ['zoom'], 10, 0.55, 15, driving ? 0.95 : 0.8, 18, 1.1],
        iconAllowOverlap: true,
        iconIgnorePlacement: true,
        iconPitchAlignment: 'viewport',
        iconOpacityTransition: { duration: 400, delay: 0 },
        symbolSortKey: ['case', ['get', 'fresh'], 1, 0],
      }),
    [driving],
  );
  const press = useCallback(
    (e: { features: GeoJSON.Feature[] }) => {
      const id = e.features[0]?.properties?.id as string | undefined;
      const h = useApp.getState().hazards.find((x) => x.id === id);
      if (h) onPress(h);
    },
    [onPress],
  );
  return (
    <>
      <ShapeSource id="police-density" shape={densityShape}>
        <HeatmapLayer id="police-heat" slot="middle" maxZoomLevel={14} style={S.heat} />
      </ShapeSource>
      <Images images={HAZARD_IMAGES} onImageMissing={onMapboxImageMissing} />
      <ShapeSource id="hazards" shape={hazardShape} onPress={press}>
        <CircleLayer id="hazard-pulse" slot="top" filter={FRESH_FILTER} style={S.hazardHalo} />
        <SymbolLayer id="hazard-icons" slot="top" style={iconStyle} />
      </ShapeSource>
    </>
  );
});

/** Position shell: subscribes to its own friend slice so one friend moving only re-renders that marker. */
const FriendMarker = memo(function FriendMarker({
  id,
  onPress,
  visible,
  now,
}: {
  id: string;
  onPress: (id: string) => void;
  visible: boolean;
  now: number;
}) {
  const f = useApp((s) => s.friends[id]);
  if (!f?.presence || f.paused) return null;
  const m = markerState(f.presence, now);
  const since =
    m.since === null
      ? null
      : m.old
        ? (({ unit, n }) => t(`friend.ago.${unit}`, { n }))(agoParts(m.since, now))
        : t('map.since', { time: formatClock(m.since) });
  return <FriendMarkerLive f={f} onPress={onPress} visible={visible} stale={m.stale} since={since} lowBat={m.lowBat} />;
});

const FriendMarkerLive = memo(function FriendMarkerLive({
  f,
  onPress,
  visible,
  stale,
  since,
  lowBat,
}: {
  f: StoreState['friends'][string];
  onPress: (id: string) => void;
  visible: boolean;
  stale: boolean;
  since: string | null;
  lowBat: boolean;
}) {
  const p = f.presence!;
  // Tweened between presence updates (dead reckoning on their speed/heading, corrections blended). A last-known
  // (stale) pin stays exactly where it was received: extrapolating would show a fresher position than they share (D146).
  const pose = useFriendPose({ key: p.t, lat: p.lat, lng: p.lng, spd: stale ? null : p.spd, hdg: stale ? null : p.hdg });
  const coord = useMemo(() => [pose.lng, pose.lat], [pose.lng, pose.lat]);
  const heading = useFrameHeading(pose.heading);
  return (
    <MarkerView coordinate={coord} allowOverlap allowOverlapWithPuck anchor={MARKER_ANCHOR}>
      <FriendMarkerBody f={f} heading={heading} onPress={onPress} visible={visible} stale={stale} since={since} lowBat={lowBat} />
    </MarkerView>
  );
});

const FriendMarkerBody = memo(function FriendMarkerBody({
  f,
  heading,
  onPress,
  visible,
  stale,
  since,
  lowBat,
}: {
  f: StoreState['friends'][string];
  heading: number | null;
  onPress: (id: string) => void;
  visible: boolean;
  stale: boolean;
  since: string | null;
  lowBat: boolean;
}) {
  const p = f.presence!;
  // Driving: a bigger touch target; the label carries the routed drive time (primary friend metric).
  const driving = useApp((s) => s.driving || s.nav?.active === true);
  const eta = f.etaS !== null && !f.paused ? formatMinutes(f.etaS) : null;
  // A one-time share (D47): compact countdown on the label, e.g. "Bob · ◷ 23m" (only ticks when a once-share is active).
  const now = useNow(30_000, !!f.once);
  const once = f.once && f.once.until > now ? `◷ ${minutesLeft(f.once.until, now)}m` : null;
  // Convoy (D65): place in the line; the store changes only when the order does.
  const order = useDriveAlong((s) => s.convoyOrder[f.profile.deviceId] ?? null);
  const name = `${order !== null ? `${order}. ` : ''}${f.profile.name}`;
  // D146: the name truncates first; ETA (or "since" for a last-known pin, or a stay without ETA) keeps its own chip.
  const tail = [stale ? since : (eta ?? since), once].filter(Boolean).join(' · ');
  const bat = lowBat && p.bat !== null ? p.bat : null;
  const a11y = [name, stale ? t('map.lastKnown') : null, tail || null, bat !== null ? t('map.batteryA11y', { pct: bat }) : null]
    .filter(Boolean)
    .join(', ');
  const handlePress = useCallback(() => onPress(f.profile.deviceId), [onPress, f.profile.deviceId]);
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={a11y}
      onTouchEnd={handlePress}
      style={[styles.marker, driving && styles.markerDrive, stale && styles.markerStale]}
      testID={stale ? `friend-marker-stale-${f.profile.name}` : undefined}
    >
      <MapSprite
        avatar={f.profile.avatar}
        car={f.profile.car}
        driving={p.act === 'automotive'}
        walking={p.act === 'walking' || p.act === 'running'}
        heading={heading}
        bearing={0}
        bumpKey={p.act === 'automotive' ? undefined : p.t}
        visible={visible}
      />
      <View style={styles.nameChip}>
        <Text style={[styles.name, styles.nameShrink]} numberOfLines={1}>
          {name}
        </Text>
        {!!tail && (
          <Text style={[styles.name, styles.tail]} numberOfLines={1}>
            {tail}
          </Text>
        )}
        {bat !== null && (
          <View style={styles.bat}>
            <BatteryIcon pct={bat} size={9} color="#fff" />
            <Text style={styles.name}>{t('map.battery', { pct: bat })}</Text>
          </View>
        )}
      </View>
    </View>
  );
});

const FriendMarkers = memo(function FriendMarkers({
  onPress,
  hidden,
  visible,
}: {
  onPress: (id: string) => void;
  hidden: ReadonlySet<string>;
  visible: boolean;
}) {
  const idKey = useApp((s) => Object.keys(s.friends).sort().join('\n'));
  const ids = useMemo(() => (idKey ? idKey.split('\n') : []), [idKey]);
  // One minute tick for every marker's stale/since state (D146); markers get primitives, so they re-render on a flip.
  const now = useNow(60_000, visible && ids.length > 0);
  return (
    <>
      {ids.map((id) => (hidden.has(id) ? null : <FriendMarker key={id} id={id} onPress={onPress} visible={visible} now={now} />))}
    </>
  );
});

/**
 * Own position for the native location component: the follow camera tracks this (not the platform provider), so
 * camera and sprite share one smoothed source, in replays too. Re-renders at the pose tick, nothing else does.
 */
const SelfLocation = memo(function SelfLocation() {
  const pose = useSelfPose((s) => s.pose);
  const camBearing = useSelfPose((s) => s.bearing);
  if (!pose || !finite(pose.lat) || !finite(pose.lng)) return null;
  return (
    <CustomLocationProvider coordinate={[pose.lng, pose.lat]} heading={finite(camBearing) ? camBearing : 0} />
  );
});

/** Own sprite, positioned from the same smoothed pose as the camera (≤ 8 Hz, this component only); hidden when posing in a group cluster. */
const SelfMarker = memo(function SelfMarker({ clustered, visible }: { clustered: boolean; visible: boolean }) {
  const pose = useSelfPose((s) => s.pose);
  const camBearing = useSelfPose((s) => s.bearing);
  const fixT = useApp((s) => (clustered || s.driving ? 0 : (s.fix?.t ?? 0)));
  const me = useApp((s) => s.me);
  const driving = useApp((s) => s.driving);
  const walking = useApp((s) => s.activity === 'walking');
  const navigating = useApp((s) => s.nav?.active === true);
  // GPS lost in a tunnel (D94): the estimated puck fades with confidence (tenths, so it re-renders rarely).
  const estimated = useApp((s) => {
    const c = s.nav?.active ? s.nav.progress?.estimate?.confidence : undefined;
    return c === undefined ? null : Math.round(c * 10) / 10;
  });
  // Heading-up follow: the native camera bearing is the provider bearing (course moving, compass stopped), so draw
  // the car relative to it instead of the (polled, up to CAMERA_POLL_MS stale) camera bearing, which would show it
  // sideways mid-turn. Snapped to the sheet frame so the 8 Hz pose tick does not re-render the sprite.
  const headingUp = (driving || navigating) && camBearing !== null;
  const heading = useFrameHeading(pose?.heading ?? null, headingUp ? camBearing : null);
  if (!pose || !me || clustered) return null;
  return (
    <MarkerView coordinate={[pose.lng, pose.lat]} allowOverlap allowOverlapWithPuck anchor={MARKER_ANCHOR}>
      <View style={estimated === null ? styles.marker : [styles.marker, { opacity: 0.4 + 0.35 * estimated }]} testID={estimated === null ? undefined : 'self-estimated'}>
        {/* No per-fix bounce while driving: at 1 Hz it reads as a pulse, not as motion. */}
        <MapSprite
          avatar={me.avatar}
          car={me.car}
          driving={driving}
          walking={walking}
          heading={heading}
          bearing={0}
          size={72}
          bumpKey={driving ? undefined : fixT}
          visible={visible}
        />
      </View>
    </MarkerView>
  );
});

interface Props {
  onViewport?: (b: BBox | null) => void;
  onFriendPress?: (id: string) => void;
  onSelfPress?: () => void;
  onLongPress?: (lat: number, lng: number) => void;
  onHazardPress?: (h: MergedHazard) => void;
  onPlacePress?: (p: Place) => void;
  overlay?: ReactNode;
  /** Where the Mapbox wordmark + (i) attribution sit (top-right, below the top chrome). Mapbox requires both to stay
   *  visible on the map at their native size; they may only be moved (docs.mapbox.com/help/getting-started/attribution). */
  ornaments?: { top: number; right: number };
  /** False while covered by a pushed screen: pauses Mapbox follow-location, camera bridge polls, and compass heading. */
  visible?: boolean;
  /** Initial follow-camera state (false on route preview so followUserLocation doesn't start before bounds arrive). */
  initialFollow?: boolean;
}

const CrewMapViewImpl = forwardRef<CrewMapHandle, Props>(function CrewMapView(props, ref) {
  const { overlay, ornaments } = props;
  const visible = props.visible !== false;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const oTop = Math.round(ornaments?.top ?? 8);
  const oRight = Math.round(ornaments?.right ?? 8);
  const logoPos = useMemo(() => ({ top: oTop, right: oRight + ATTRIB_W }), [oTop, oRight]);
  const attribPos = useMemo(() => ({ top: oTop, right: oRight }), [oTop, oRight]);
  // Callbacks via a ref: parents pass inline lambdas, which must not re-render the map tree.
  const cb = useRef(props);
  cb.current = props;
  const cam = useRef<Camera>(null);
  const mapRef = useRef<MapView>(null);
  const hasFix = useApp((s) => s.fix !== null);
  const driving = useApp((s) => s.driving);
  const route = useApp((s) => s.nav?.route ?? null);
  const candidates = useApp((s) => s.nav?.candidates ?? null);
  const navigating = useApp((s) => s.nav?.active === true);
  const [follow, setFollow] = useState(props.initialFollow !== false);
  // Follow mode runs Mapbox's own 1 Hz HIGH_ACCURACY location request; it must not outlive the foreground (battery).
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setAppActive(st === 'active'));
    return () => sub.remove();
  }, []);
  const followRef = useRef(follow);
  followRef.current = follow;

  useImperativeHandle(ref, () => ({
    recenter: () => setFollow(true),
    flyTo: (lat, lng, zoom = 15) => {
      setFollow(false);
      cam.current?.setCamera({
        centerCoordinate: [lng, lat],
        zoomLevel: zoom,
        animationDuration: 800,
        animationMode: 'flyTo',
      });
    },
  }));

  // Drive-along overlays (D31) project companions and briefly frame them without touching this tree's state.
  useEffect(() => {
    let back: ReturnType<typeof setTimeout> | null = null;
    const proj = {
      pointInView: async (lng: number, lat: number): Promise<[number, number]> => {
        const p = await mapRef.current?.getPointInView([lng, lat]);
        return [p?.[0] ?? NaN, p?.[1] ?? NaN];
      },
      showBoth: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
        setFollow(false);
        const { width, height } = Dimensions.get('window');
        const pad = [140, 70, 160, 70] as const;
        // Never zoom to a single building when the companion is right next to us.
        const fit = fitBounds({ ne: [Math.max(a.lng, b.lng), Math.max(a.lat, b.lat)], sw: [Math.min(a.lng, b.lng), Math.min(a.lat, b.lat)] }, { width, height, padding: pad });
        cam.current?.fitBounds(fit.ne, fit.sw, [...pad], 700);
        if (back) clearTimeout(back);
        back = setTimeout(() => setFollow(true), 4000);
      },
    };
    setProjector(proj);
    return () => {
      if (back) clearTimeout(back);
      setProjector(null, proj);
    };
  }, []);

  // Route preview: frame every candidate above the bottom sheet; starting navigation returns to follow mode.
  const preview = route !== null && !navigating;
  const previewLines = useMemo(
    () =>
      preview && route
        ? candidates && candidates.length > 0
          ? candidates.map((c) => c.route)
          : [route]
        : null,
    [preview, route, candidates],
  );
  const lay = useLayoutMode();
  const previewBounds = useMemo(() => {
    if (!previewLines) return null;
    let n = -90,
      s = 90,
      e = -180,
      w = 180;
    for (const r of previewLines) {
      for (const p of r.geometry) {
        n = Math.max(n, p.lat);
        s = Math.min(s, p.lat);
        e = Math.max(e, p.lng);
        w = Math.min(w, p.lng);
      }
    }
    // Portrait: the route sheet covers the bottom ~55%; landscape: the left panel. Keep every candidate visible.
    const pad = previewPaddingFor(lay);
    // A destination next door must not zoom to a single building: minimum span / max zoom (CAMERA_FIT).
    const fit = fitBounds({ ne: [e, n], sw: [w, s] }, { width: lay.width, height: lay.height, padding: [pad.paddingTop, pad.paddingRight, pad.paddingBottom, pad.paddingLeft] });
    return { ne: fit.ne, sw: fit.sw, ...pad };
  }, [previewLines, lay.wide, lay.panelW, lay.height, lay.width]);
  // Unselected candidates, each in its own colour under the selected route; tapping one selects it.
  const altShape = useMemo(
    () => (preview && route && candidates ? alternativeFeatures(candidates, route.id) : EMPTY_ROUTE),
    [preview, route, candidates],
  );
  const routeLineColor = useMemo(() => (route ? colorOfRoute(route.id, candidates) : ROUTE_COLORS[0]), [route, candidates]);
  // Preview frames the routes flat (pitch 0, follow off). When the preview closes without navigating, return to the
  // 3D follow view; otherwise the map stayed flat and zoomed out until the user tapped recenter.
  const hadPreview = useRef(false);
  useEffect(() => {
    if (previewBounds) {
      hadPreview.current = true;
      setFollow(false);
    } else if (hadPreview.current) {
      hadPreview.current = false;
      setFollow(true);
    }
  }, [previewBounds]);
  useEffect(() => {
    if (navigating) setFollow(true);
  }, [navigating]);

  const appearance = useMapAppearance(visible);
  // Heading-up like Google Maps / Waze: the camera bearing follows the provider bearing (GPS course moving, compass
  // stopped; it arrives as "heading", so course mode would never rotate). Rotation stays native; JS feeds poses.
  const headingUp = navigating || driving;
  const trackMode = headingUp ? Mapbox.UserTrackingMode.FollowWithHeading : Mapbox.UserTrackingMode.Follow;
  useSelfMotion(visible && headingUp);

  // While navigating, trees and facades go: they are the costliest Standard 3D layers per frame at driving pitch.
  // Buildings, landmarks and our raised bridge decks keep the 3D look.
  const styleConfig = useMemo(
    () => ({
      lightPreset: appearance.lightPreset,
      theme: appearance.basemapTheme,
      show3dObjects: true,
      show3dBuildings: true,
      show3dFacades: !navigating,
      show3dLandmarks: true,
      show3dTrees: !navigating,
      // Our own POI dots + names (poiLabels.ts) replace Standard's, so names sit above 3D buildings.
      showPointOfInterestLabels: false,
      showTransitLabels: false,
    }),
    [appearance.lightPreset, appearance.basemapTheme, navigating],
  );
  const night = appearance.lightPreset === 'night';
  const poiDotStyle = useMemo(() => ({ ...(night ? S.poiDotNight : S.poiDot), visibility: driving ? ('none' as const) : ('visible' as const) }), [night, driving]);
  const poiNameStyle = useMemo(() => ({ ...(night ? S.poiNameNight : S.poiName), visibility: driving ? ('none' as const) : ('visible' as const) }), [night, driving]);
  const ruralStyle = useMemo(() => ruralBuildingStyle(night), [night]);
  const casingStyle = useMemo(
    () =>
      line({ lineColor: night ? '#C8D0E6' : '#FFFFFF', lineWidth: lineW(12, 2, 17, 12), lineOpacity: 0.85 }),
    [night],
  );
  const deckStyle = useMemo(
    () =>
      line({
        lineColor: night ? '#9AA5C4' : '#FFFFFF',
        lineWidth: lineW(14, 3, 18, 18),
        lineCap: 'butt',
        lineElevationReference: 'ground',
        lineZOffset: ['interpolate', ['linear'], ['line-progress'], 0, 0, 0.18, 7, 0.82, 7, 1, 0],
        lineBorderWidth: 1.5,
        lineBorderColor: 'rgba(40,48,70,0.55)',
      }),
    [night],
  );
  // Always an object: rnmapbox Android crashes (ClassCastException) when this prop goes from a map to null.
  const followPadding = useMemo(
    () => followPaddingFor(lay, headingUp, navigating),
    [lay.wide, lay.panelW, lay.height, headingUp, navigating],
  );
  const defaultSettings = useRef<{ centerCoordinate: number[]; zoomLevel: number; pitch: number } | null>(
    null,
  );
  if (!defaultSettings.current) {
    const f = useApp.getState().fix;
    // Fresh fix, else where the map was last centred on this phone, else a neutral city view.
    const c = f ?? getLastCenter();
    defaultSettings.current = {
      centerCoordinate: c ? [c.lng, c.lat] : [-73.5673, 45.5017],
      zoomLevel: c ? 15.5 : 9,
      pitch: 55,
    };
  }

  // Crew clusters (D55): recomputed when the camera settles or presence changes, throttled; never per frame.
  const [clusters, setClusters] = useState<CrewCluster[]>([]);
  const [clusterList, setClusterList] = useState<string[] | null>(null);
  const exploreOn = useApp((st) => st.settings.exploreMap);
  const exploreRef = useRef(exploreOn);
  exploreRef.current = exploreOn;
  const [exploreView, setExploreView] = useState<{ north: number; south: number; east: number; west: number } | null>(null);
  const [exploreZoom, setExploreZoom] = useState(0);
  useEffect(() => {
    const m = mapRef.current;
    if (!exploreOn || !m) return;
    void Promise.all([m.getVisibleBounds(), m.getZoom()])
      .then(([b, zoom]) => {
        setExploreView({ north: b[0]![1]!, east: b[0]![0]!, south: b[1]![1]!, west: b[1]![0]! });
        setExploreZoom(zoom);
      })
      .catch(() => undefined);
  }, [exploreOn]);
  const reclusterAt = useRef(0);
  const reclusterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recluster = useCallback(() => {
    if (AppState.currentState !== 'active' || !visibleRef.current) return;
    const run = async () => {
      if (AppState.currentState !== 'active' || !visibleRef.current) return;
      reclusterAt.current = Date.now();
      const m = mapRef.current;
      if (!m) return;
      const st = useApp.getState();
      const drive = st.driving || st.nav?.active === true;
      const liveFriends = Object.values(st.friends).filter((f) => f.presence && !f.paused);
      const entries: { id: string; lat: number; lng: number; sameSpotOk: boolean }[] = liveFriends.map((f) => ({
        id: f.profile.deviceId,
        lat: f.presence!.lat,
        lng: f.presence!.lng,
        sameSpotOk: f.presence!.act !== 'automotive',
      }));
      // Include ourselves when not driving so we pose WITH crewmates at the same spot instead of stacking on top of them!
      if (!drive && st.me && st.fix && liveFriends.length >= 1) {
        entries.push({ id: st.me.deviceId, lat: st.fix.lat, lng: st.fix.lng, sameSpotOk: true });
      }
      if (entries.length < 2) {
        setClusters((c) => (c.length ? [] : c));
        return;
      }
      const win = Dimensions.get('window');
      const dpr = Math.max(1, PixelRatio.get());
      const rawPts = await Promise.all(
        entries.map(async (e) => {
          const p = await m.getPointInView([e.lng, e.lat]).catch(() => null);
          return { ...e, x: p?.[0] ?? NaN, y: p?.[1] ?? NaN };
        }),
      );
      // Android Mapbox versions returning physical pixels exceed window dp bounds; normalise cleanly to dp.
      const inPhysicalPx = dpr > 1.2 && rawPts.some((p) => (Number.isFinite(p.x) && p.x > win.width * 1.15) || (Number.isFinite(p.y) && p.y > win.height * 1.15));
      const pts = inPhysicalPx ? rawPts.map((p) => ({ ...p, x: p.x / dpr, y: p.y / dpr })) : rawPts;
      const byId = new Map(pts.map((p) => [p.id, p]));
      const centreLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
      const sameM = sameSpotForZoom(useMapBearing.getState().zoom, centreLat);
      const groups = clusterCrew(pts, drive ? CLUSTER.overlapPxDriving : CLUSTER.overlapPx, sameM).filter((g) => g.length > 1);
      const next = groups.map((ids) => ({
        ids,
        same: isSameSpot(ids.map((id) => byId.get(id)!), sameM),
      }));
      setClusters((c) => {
        if (c.length === next.length && c.every((g, i) => g.same === next[i]!.same && g.ids.length === next[i]!.ids.length && g.ids.every((id, j) => id === next[i]!.ids[j]))) {
          return c;
        }
        return next;
      });
    };
    if (reclusterTimer.current) return;
    const wait = Math.max(0, reclusterAt.current + CLUSTER.recomputeMs - Date.now());
    reclusterTimer.current = setTimeout(() => {
      reclusterTimer.current = null;
      void run().catch(() => undefined);
    }, wait);
  }, []);
  useEffect(() => {
    recluster();
    const unsub = useApp.subscribe((s, prev) => {
      const drivingNow = s.driving || s.nav?.active === true;
      if (s.friends !== prev.friends || s.driving !== prev.driving || (!drivingNow && s.fix !== prev.fix)) recluster();
    });
    const appSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') recluster();
    });
    return () => {
      unsub();
      appSub.remove();
      if (reclusterTimer.current) clearTimeout(reclusterTimer.current);
    };
  }, [recluster]);
  const hidden = useMemo(() => new Set(clusters.flatMap((c) => c.ids)), [clusters]);
  const selfClustered = useApp((s) => (s.me ? hidden.has(s.me.deviceId) : false));
  const onClusterPress = useCallback((c: CrewCluster) => {
    const m = mapRef.current;
    if (!m) return;
    void m
      .getZoom()
      .then((zoom) => {
        const st = useApp.getState();
        const pts = c.ids.flatMap((id) => {
          if (st.friends[id]?.presence) return [st.friends[id]!.presence!];
          if (st.me?.deviceId === id && st.fix) return [{ lat: st.fix.lat, lng: st.fix.lng }];
          return [];
        });
        const { width, height } = Dimensions.get('window');
        // Same-spot clusters stay together at every zoom: open the member sheet directly if already zoomed in (>= 16.5), else frame nicely.
        if (c.same && zoom >= 16.5) {
          setClusterList(c.ids);
          return;
        }
        const tap = clusterTap(pts, zoom, { width, height });
        if (tap.kind === 'list') {
          setClusterList(c.ids);
          return;
        }
        setFollow(false);
        cam.current?.setCamera({
          centerCoordinate: [tap.center.lng, tap.center.lat],
          zoomLevel: c.same ? Math.min(17.5, tap.zoom) : tap.zoom,
          animationDuration: 700,
          animationMode: 'easeTo',
        });
      })
      .catch(() => undefined);
  }, []);
  const closeClusterList = useCallback(() => setClusterList(null), []);
  const openFromCluster = useCallback((id: string) => {
    setClusterList(null);
    afterModal(() => cb.current.onFriendPress?.(id));
  }, []);
  // No onCameraChanged: it serialises the full camera state to JS on every rendered frame while following.
  // A native observer reports at most every CAMERA_POLL_MS; viewport and sprite bearing are read then.
  const onSteady = useCallback((e: { nativeEvent: { lastGestureType?: string | null } }) => {
    if (e.nativeEvent.lastGestureType && followRef.current) setFollow(false);
    if (AppState.currentState !== 'active' || !visibleRef.current) return;
    const m = mapRef.current;
    if (!m) return;
    const { width, height } = Dimensions.get('window');
    const skipBearing = followRef.current && useSelfPose.getState().bearing !== null;
    void Promise.all([
      m.getVisibleBounds(),
      m.getZoom(),
      skipBearing ? Promise.resolve(null) : m.getCoordinateFromView([width / 2, height * 0.75]),
      skipBearing ? Promise.resolve(null) : m.getCoordinateFromView([width / 2, height * 0.35]),
    ])
      .then(([b, zoom, lo, hi]) => {
        if (lo && hi) {
          setMapBearing(bearingDeg({ lat: lo[1]!, lng: lo[0]! }, { lat: hi[1]!, lng: hi[0]! }));
        } else {
          const sb = useSelfPose.getState().bearing;
          if (sb !== null) setMapBearing(sb);
        }
        setMapZoom(zoom);
        if (exploreRef.current) {
          setExploreView({ north: b[0]![1]!, east: b[0]![0]!, south: b[1]![1]!, west: b[1]![0]! });
          setExploreZoom(zoom);
        }
        const [ne, sw] = b;
        setMapBounds({ north: ne![1]!, east: ne![0]!, south: sw![1]!, west: sw![0]! });
        cb.current.onViewport?.({ north: ne![1]!, east: ne![0]!, south: sw![1]!, west: sw![0]! });
      })
      .catch(() => undefined);
    recluster();
  }, [recluster]);
  const onLongPress = useCallback((f: GeoJSON.Feature) => {
    const c = (f.geometry as GeoJSON.Point).coordinates;
    cb.current.onLongPress?.(c[1]!, c[0]!);
  }, []);
  const onFriendPress = useCallback((id: string) => cb.current.onFriendPress?.(id), []);
  const onOpenSelf = useCallback(() => cb.current.onSelfPress?.(), []);
  const onHazardPress = useCallback((h: MergedHazard) => cb.current.onHazardPress?.(h), []);
  const onPlacePress = useCallback((p: Place) => cb.current.onPlacePress?.(p), []);
  const onAltPress = useCallback((e: { features: GeoJSON.Feature[] }) => {
    const id = e.features[0]?.properties?.id as string | undefined;
    const s = useApp.getState();
    const pick = s.nav?.candidates.find((c) => c.route.id === id);
    if (s.nav && pick) s.set({ nav: { ...s.nav, route: pick.route } });
  }, []);

  const tokenRev = useApp((s) => s.mapboxTokenRev);
  return (
    <View style={StyleSheet.absoluteFill}>
      <MapView
        key={tokenRev}
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        styleURL="mapbox://styles/mapbox/standard"
        compassEnabled={false}
        scaleBarEnabled={false}
        logoPosition={logoPos}
        attributionPosition={attribPos}
        onLongPress={onLongPress}
        onMapLoadingError={onMapboxLoadingError}
      >
        <CameraGestureObserver quietPeriodMs={200} maxIntervalMs={CAMERA_POLL_MS} onMapSteady={onSteady} />
        {/* rnmapbox types config values as string | boolean; the native side passes numbers through (toValueHashMap). */}
        <StyleImport id="basemap" existing config={styleConfig as unknown as ComponentProps<typeof StyleImport>['config']} />
        <MapMoodLayers appearance={appearance} />
        <RainRadarLayer visible={visible} />
        <Camera
          ref={cam}
          followUserLocation={visible && follow && hasFix && !previewBounds && appActive}
          bounds={previewBounds ?? undefined}
          {...(previewBounds ? { pitch: 0, heading: 0 } : {})}
          followUserMode={trackMode}
          followPadding={followPadding}
          followZoomLevel={navigating ? 17.5 : driving ? 16.2 : 16}
          followPitch={navigating ? 62 : driving ? 58 : 55}
          animationDuration={600}
          defaultSettings={defaultSettings.current}
        />
        <RasterDemSource id="dem" url="mapbox://mapbox.mapbox-terrain-dem-v1" tileSize={514}>
          <Terrain style={TERRAIN_STYLE} />
        </RasterDemSource>

        {/* F10: grade separation readability from Mapbox Streets v8 road attributes (structure, class *_link, layer). */}
        <VectorSource id="streets" url="mapbox://mapbox.mapbox-streets-v8">
          <LineLayer
            id="tunnel-fade"
            sourceLayerID="road"
            slot="middle"
            filter={TUNNEL_FILTER}
            style={S.tunnel}
          />
          <LineLayer
            id="bridge-shadow"
            sourceLayerID="road"
            slot="middle"
            minZoomLevel={12}
            filter={BRIDGE_FILTER}
            style={S.bridgeShadow}
          />
          <LineLayer
            id="bridge-casing"
            sourceLayerID="road"
            slot="middle"
            minZoomLevel={12}
            filter={BRIDGE_FILTER}
            style={casingStyle}
          />
          {/* Overpasses physically raised: deck ramps up from each abutment to ~7 m, so grade separation reads in 3D. */}
          <LineLayer
            id="bridge-deck"
            sourceLayerID="road"
            slot="top"
            minZoomLevel={14}
            filter={DECK_FILTER}
            style={deckStyle}
          />
          <LineLayer
            id="ramps"
            sourceLayerID="road"
            slot="middle"
            minZoomLevel={13}
            filter={RAMP_FILTER}
            style={S.ramps}
          />
          <SymbolLayer
            id="ramp-chevrons"
            sourceLayerID="road"
            slot="top"
            minZoomLevel={14}
            filter={CHEVRON_FILTER}
            style={S.rampChevrons}
          />
          {/* D72: type-based height for rural footprints with no OSM height (same tiles, GPU-only). */}
          <FillExtrusionLayer
            id="rural-buildings"
            sourceLayerID="building"
            minZoomLevel={RURAL_MIN_ZOOM}
            maxZoomLevel={24}
            filter={RURAL_BUILDING_FILTER}
            style={ruralStyle}
          />
          {/* Place dot + name above its 3D building; rank-by-zoom progression (poiLabels.ts). Hidden while driving. */}
          <CircleLayer id="poi-dot" sourceLayerID="poi_label" slot="top" minZoomLevel={12} filter={POI_LABEL_FILTER as unknown as Filter} style={poiDotStyle} />
          <SymbolLayer id="poi-name" sourceLayerID="poi_label" slot="top" minZoomLevel={12} filter={POI_LABEL_FILTER as unknown as Filter} style={poiNameStyle} />
          {exploreOn ? <ExploreStreetLayers /> : <></>}
        </VectorSource>

        {exploreOn && <ExploreLayers viewport={exploreView} zoom={exploreZoom} />}
        <PoisLayer viewport={exploreView} />
        <PlacesLayer onPress={onPlacePress} darkMap={appearance.isDark} />

        {altShape.features.length > 0 && (
          <ShapeSource id="route-alts" shape={altShape} hitbox={HITBOX} onPress={onAltPress}>
            <LineLayer id="route-alts-casing" slot="middle" style={S.altCasing} />
            <LineLayer id="route-alts-line" slot="middle" style={S.altLine} />
          </ShapeSource>
        )}
        <RouteLayer route={route} navigating={navigating} color={routeLineColor} />
        <TrafficControlsLayer route={route} navigating={navigating} />
        {navigating && <RampLayer />}

        <HazardLayers driving={driving} onPress={onHazardPress} />

        <CompanionRoutes />
        <FollowedDrive />
        <ParkedCar />
        <GhostCar />
        <FriendMarkers onPress={onFriendPress} hidden={hidden} visible={visible} />
        {clusters.map((c) => (
          <ClusterMarker key={c.ids.join('|')} c={c} driving={driving || navigating} onPress={onClusterPress} />
        ))}
        <SelfLocation />
        <SelfMarker clustered={selfClustered} visible={visible} />
      </MapView>
      {overlay}
      <ClusterSheet ids={clusterList} onClose={closeClusterList} onOpen={openFromCluster} onOpenSelf={onOpenSelf} />
    </View>
  );
});

/** Memoised on `overlay` only: callback props are read through `cb` (refreshed on each render of the impl), so a
 * parent re-render with new inline lambdas does not re-render the map; the latest lambdas apply on the next one. */
export const CrewMapView = memo(
  CrewMapViewImpl,
  (a, b) =>
    a.overlay === b.overlay &&
    a.visible === b.visible &&
    Math.round(a.ornaments?.top ?? 0) === Math.round(b.ornaments?.top ?? 0) &&
    Math.round(a.ornaments?.right ?? 0) === Math.round(b.ornaments?.right ?? 0),
);

const styles = StyleSheet.create({
  marker: { alignItems: 'center' },
  markerDrive: { padding: 12 },
  markerStale: { opacity: 0.45 },
  nameChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: -6,
    backgroundColor: 'rgba(14,18,32,0.82)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    maxWidth: 180,
  },
  name: { color: '#fff', fontSize: 12, fontWeight: '800' },
  nameShrink: { flexShrink: 1 },
  tail: { flexShrink: 0, opacity: 0.85 },
  bat: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
});
