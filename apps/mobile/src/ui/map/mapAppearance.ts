import type { LightPreset } from '@crewmap/shared/sun';
import type { AtmosphereLayerStyle } from '@rnmapbox/maps';
import type { MapCustomLevel, MapCustomTone, MapTheme } from '../../core/store';

export interface CustomLevelMeta {
  key: MapCustomLevel;
  labelKey: 'set.mapLvlDawn' | 'set.mapLvlGolden' | 'set.mapLvlDusk' | 'set.mapLvlTwilight' | 'set.mapLvlMidnight';
  /** Two-stop preview colours shown on the swatch pill in Settings. */
  swatch: [string, string];
  lightPreset: LightPreset;
  atmosphere: AtmosphereLayerStyle;
  /** Subtle GPU-native `slot="bottom"` tint beneath roads, buildings and pins (null = pure Mapbox preset). */
  groundTint: { color: string; opacity: number } | null;
  /** True when the map ground is dark enough that place pins & labels should use dark-map contrast. */
  isDark: boolean;
}

export const MAP_CUSTOM_LEVELS: readonly CustomLevelMeta[] = [
  {
    key: 'dawn',
    labelKey: 'set.mapLvlDawn',
    swatch: ['#F6B59C', '#8EA8E8'],
    lightPreset: 'dawn',
    atmosphere: {
      color: 'rgba(255, 214, 190, 0.72)',
      highColor: 'rgba(130, 168, 232, 0.85)',
      spaceColor: 'rgba(24, 34, 62, 1)',
      horizonBlend: 0.14,
      starIntensity: 0.05,
    },
    groundTint: { color: '#FFB894', opacity: 0.07 },
    isDark: false,
  },
  {
    key: 'golden',
    labelKey: 'set.mapLvlGolden',
    swatch: ['#F59E42', '#C46858'],
    lightPreset: 'dusk',
    atmosphere: {
      color: 'rgba(255, 178, 102, 0.82)',
      highColor: 'rgba(196, 104, 118, 0.78)',
      spaceColor: 'rgba(42, 30, 66, 1)',
      horizonBlend: 0.18,
      starIntensity: 0.08,
    },
    groundTint: { color: '#FF9A3C', opacity: 0.15 },
    isDark: true,
  },
  {
    key: 'dusk',
    labelKey: 'set.mapLvlDusk',
    swatch: ['#E07A5F', '#7B5CE6'],
    lightPreset: 'dusk',
    atmosphere: {
      color: 'rgba(218, 134, 112, 0.72)',
      highColor: 'rgba(84, 72, 148, 0.85)',
      spaceColor: 'rgba(22, 24, 52, 1)',
      horizonBlend: 0.16,
      starIntensity: 0.18,
    },
    groundTint: null,
    isDark: true,
  },
  {
    key: 'twilight',
    labelKey: 'set.mapLvlTwilight',
    swatch: ['#5B52B8', '#25225A'],
    lightPreset: 'dusk',
    atmosphere: {
      color: 'rgba(104, 96, 186, 0.76)',
      highColor: 'rgba(38, 42, 102, 0.90)',
      spaceColor: 'rgba(12, 16, 40, 1)',
      horizonBlend: 0.15,
      starIntensity: 0.42,
    },
    groundTint: { color: '#24205E', opacity: 0.24 },
    isDark: true,
  },
  {
    key: 'midnight',
    labelKey: 'set.mapLvlMidnight',
    swatch: ['#34448C', '#121834'],
    lightPreset: 'night',
    atmosphere: {
      color: 'rgba(72, 86, 158, 0.65)',
      highColor: 'rgba(22, 30, 72, 0.92)',
      spaceColor: 'rgba(10, 14, 30, 1)',
      horizonBlend: 0.14,
      starIntensity: 0.72,
    },
    groundTint: { color: '#26347A', opacity: 0.14 },
    isDark: true,
  },
];

const BY_LEVEL = new Map<MapCustomLevel, CustomLevelMeta>(MAP_CUSTOM_LEVELS.map((m) => [m.key, m]));

export interface ResolvedMapAppearance {
  lightPreset: LightPreset;
  basemapTheme: MapCustomTone;
  atmosphere: AtmosphereLayerStyle | null;
  groundTint: { color: string; opacity: number } | null;
  isDark: boolean;
}

/** Pure resolver for Mapbox Standard lighting, tone, atmosphere and ground tint. */
export function resolveMapAppearance(
  theme: MapTheme | undefined,
  customLevel: MapCustomLevel | undefined,
  customTone: MapCustomTone | undefined,
  sunPreset: LightPreset,
): ResolvedMapAppearance {
  const mode = theme ?? 'adaptive';
  if (mode === 'light') {
    return { lightPreset: 'day', basemapTheme: 'default', atmosphere: null, groundTint: null, isDark: false };
  }
  if (mode === 'dark') {
    return { lightPreset: 'night', basemapTheme: 'default', atmosphere: null, groundTint: null, isDark: true };
  }
  if (mode === 'custom') {
    const meta = BY_LEVEL.get(customLevel ?? 'dusk') ?? BY_LEVEL.get('dusk')!;
    const tone: MapCustomTone = customTone === 'faded' || customTone === 'monochrome' ? customTone : 'default';
    return {
      lightPreset: meta.lightPreset,
      basemapTheme: tone,
      atmosphere: meta.atmosphere,
      groundTint: meta.groundTint,
      isDark: meta.isDark,
    };
  }
  return {
    lightPreset: sunPreset,
    basemapTheme: 'default',
    atmosphere: null,
    groundTint: null,
    isDark: sunPreset === 'night' || sunPreset === 'dusk',
  };
}

/** Static world polygon used by the optional `slot="bottom"` evening mood tint layer. */
export const WORLD_TINT_GEOJSON: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-180, -85],
            [180, -85],
            [180, 85],
            [-180, 85],
            [-180, -85],
          ],
        ],
      },
    },
  ],
};
