import type { ComponentProps } from 'react';
import type { FillExtrusionLayer, FillExtrusionLayerStyle } from '@rnmapbox/maps';

type FilterExpression = NonNullable<ComponentProps<typeof FillExtrusionLayer>['filter']>;

/**
 * D72: rural / suburban buildings. Mapbox Streets v8 `building` features carry `extrude` ("true"/"false"),
 * `underground` ("true"/"false"), `height`, `min_height` and `type` (the OSM `building=*` value). Most rural OSM
 * footprints have no height, so Standard draws them as low grey slabs. This layer re-reads the same tiles (the
 * existing `streets` source: no extra requests) and stacks a type-based storey on top of those slabs only.
 * All of it is style expressions, evaluated once per tile on the native side: zero JS per frame.
 */

/** Below this `height` (m) we treat the value as "unknown" (Streets v8 default for untagged footprints). */
export const UNKNOWN_HEIGHT_M = 4;
export const RURAL_MIN_ZOOM = 15;

/** Fallback total height (m) per OSM building type; `DEFAULT_HEIGHT_M` for anything else. */
export const TYPE_HEIGHT_M: Readonly<Record<string, number>> = {
  house: 7,
  detached: 7,
  semidetached_house: 7,
  terrace: 8,
  residential: 8,
  bungalow: 5,
  cabin: 4.5,
  farm: 7,
  barn: 8,
  farm_auxiliary: 6,
  stable: 5,
  cowshed: 6,
  greenhouse: 4,
  garage: 3,
  garages: 3,
  carport: 3,
  shed: 3,
  hut: 3,
  roof: 4,
  church: 16,
  chapel: 10,
  school: 10,
  commercial: 9,
  retail: 7,
  industrial: 9,
  warehouse: 9,
  apartments: 12,
};
export const DEFAULT_HEIGHT_M = 6;

type Tone = { wall: string; farm: string; work: string; civic: string; small: string };
const DAY: Tone = { wall: '#E9E2D6', farm: '#D9C3A5', work: '#D3D6DC', civic: '#E8DCC8', small: '#DAD5CC' };
const NIGHT: Tone = { wall: '#4A4F63', farm: '#544E58', work: '#454B5C', civic: '#5A5468', small: '#3F4456' };

const GROUPS: Record<keyof Omit<Tone, 'wall'>, string[]> = {
  farm: ['farm', 'barn', 'farm_auxiliary', 'stable', 'cowshed'],
  work: ['commercial', 'retail', 'industrial', 'warehouse'],
  civic: ['church', 'chapel', 'school'],
  small: ['garage', 'garages', 'carport', 'shed', 'hut', 'roof', 'greenhouse'],
};

/** Only extruded, above-ground footprints whose height is unknown. */
export const RURAL_BUILDING_FILTER: FilterExpression = [
  'all',
  ['==', ['get', 'extrude'], 'true'],
  ['!=', ['get', 'underground'], 'true'],
  ['<', ['coalesce', ['get', 'height'], 0], UNKNOWN_HEIGHT_M],
] as unknown as FilterExpression;

/** `match` expression: OSM type -> fallback height. */
export function typeHeightExpression(): unknown[] {
  const pairs = Object.entries(TYPE_HEIGHT_M).flatMap(([k, v]) => [k, v]);
  return ['match', ['get', 'type'], ...pairs, DEFAULT_HEIGHT_M];
}

export function typeColorExpression(night: boolean): unknown[] {
  const t = night ? NIGHT : DAY;
  const pairs = (Object.keys(GROUPS) as (keyof typeof GROUPS)[]).flatMap((g) => [GROUPS[g], t[g]]);
  return ['match', ['get', 'type'], ...pairs, t.wall];
}

export function ruralBuildingStyle(night: boolean): FillExtrusionLayerStyle {
  const known = ['coalesce', ['get', 'height'], 0];
  return {
    fillExtrusionColor: typeColorExpression(night),
    // Stack on top of Standard's slab (base = its height) so walls never z-fight; never shorter than the slab.
    fillExtrusionBase: known,
    fillExtrusionHeight: ['max', typeHeightExpression(), known],
    fillExtrusionOpacity: 1,
    fillExtrusionVerticalGradient: true,
    fillExtrusionEdgeRadius: 0.35,
    fillExtrusionAmbientOcclusionIntensity: 0.25,
    fillExtrusionAmbientOcclusionRadius: 3,
    fillExtrusionEmissiveStrength: night ? 0.15 : 0,
  } as unknown as FillExtrusionLayerStyle;
}
