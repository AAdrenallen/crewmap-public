import { AVATAR_PARTS, EYE_FX, TRIM_STYLES, hairOf, hairStyles, withHair, type AvatarConfig, type AvatarPartKey, type CarModel, type EyeFxId, type EyePaint, type TrimItem } from '@crewmap/shared/avatar';
import type { IconName } from '../kitIcons';

/**
 * Pure option lists for the avatar part picker (editor + onboarding). Each tab pairs a style with its colour, so
 * colours sit next to what they paint and every category fits on screen without a sideways tab scroller.
 */
export interface PartGroup {
  /** Tab id; also the i18n key suffix (`avatar.<tab>`) and testID suffix (`<prefix>-tab-<tab>`). */
  tab: AvatarPartKey;
  style: AvatarPartKey;
  color?: AvatarPartKey;
  /** Second colour of the same item (shoe soles, laces and trims). */
  color2?: AvatarPartKey;
  /** Optional trim colour (bands, stripes, ties), shown only for styles that have trims. */
  trim?: TrimItem;
  /** Lens colour with a clear option (glasses). */
  lens?: true;
  /** Eye colours (D157). */
  eyes?: true;
}

export const PART_GROUPS: readonly PartGroup[] = [
  { tab: 'hair', style: 'hair', color: 'hairColor', trim: 'hair' },
  { tab: 'face', style: 'face', eyes: true },
  { tab: 'body', style: 'body', color: 'skin' },
  { tab: 'top', style: 'top', color: 'topColor', trim: 'top' },
  { tab: 'bottom', style: 'bottom', color: 'bottomColor', trim: 'bottom' },
  { tab: 'shoes', style: 'shoes', color: 'shoeColor', color2: 'shoeColor2' },
  { tab: 'hat', style: 'hat', color: 'hatColor', trim: 'hat' },
  { tab: 'glasses', style: 'glasses', color: 'glassesColor', lens: true },
  { tab: 'accessory', style: 'accessory', color: 'extraColor', trim: 'accessory' },
];

export function groupOf(tab: AvatarPartKey): PartGroup {
  return PART_GROUPS.find((g) => g.tab === tab) ?? PART_GROUPS[0]!;
}

/** Whether the chosen style of a trim item has trim pieces to paint. */
export function hasTrim(cfg: AvatarConfig, item: TrimItem): boolean {
  return TRIM_STYLES[item].includes(item === 'hair' ? hairOf(cfg) : String(cfg[item]));
}

/** Whether the chosen glasses have lenses (pixel shades are solid blocks in the frame colour; tested against the kit). */
export const hasLens = (cfg: AvatarConfig): boolean => cfg.glasses !== 'none' && cfg.glasses !== 'pixel';

export function partOptions(key: AvatarPartKey): readonly string[] {
  return key === 'hair' ? hairStyles() : (AVATAR_PARTS[key] as readonly string[]);
}

/** The chosen option of a part (hair: a later style when set). */
export function partValue(cfg: AvatarConfig, key: AvatarPartKey): string {
  return key === 'hair' ? hairOf(cfg) : String(cfg[key]);
}

/** Config with one part changed; unknown values leave it as is. */
export function withPart(cfg: AvatarConfig, key: AvatarPartKey, value: string): AvatarConfig {
  if (!partOptions(key).includes(value) || partValue(cfg, key) === value) return cfg;
  if (key === 'hair') return withHair(cfg, value);
  return { ...cfg, [key]: value } as AvatarConfig;
}

/** Part ids are camelCase words: `hightops` -> `Hightops`, `bucketHat` -> `Bucket Hat`. */
export function optionLabel(v: string): string {
  return v.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}

/** Flat stand-ins for the shader's eye effects, from the pupil outwards. */
const EYE_STOPS: Record<Exclude<EyeFxId, 'none' | 'neon' | 'halo'>, string[]> = {
  rainbow: ['#FFFFFF'],
  rgb: ['#FFFFFF'],
  galaxy: ['#E07BEA', '#7A35D8', '#2A1C9C'],
  fire: ['#FFD54A', '#FF7A1A', '#C81E12'],
  ocean: ['#8CF5E0', '#1E9BD0', '#17349E'],
};
export function eyeStops({ c, fx }: EyePaint): string[] {
  if (!fx || fx === 'none' || !EYE_FX.includes(fx)) return [c, c];
  if (fx === 'neon') return ['#FFFFFF', c, c];
  if (fx === 'halo') return ['#E0A030', '#E0A030', c, c];
  return EYE_STOPS[fx];
}

/** Sector colours of the two irises that go round the pupil. */
export function eyeSlices({ fx }: EyePaint): string[] {
  if (fx === 'rgb') return ['#FF3131', '#2BE04A', '#2F6BFF'];
  return fx === 'rainbow' ? ['#FF3B30', '#FF9500', '#FFE033', '#34D058', '#19C9E8', '#2F6BFF', '#9B4DF0', '#FF4FC3'] : [];
}

/** Whether a `#RRGGBB` swatch needs a dark check mark. */
export function isLight(hex: string): boolean {
  const n = parseInt(hex.slice(1, 7), 16);
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 160;
}

/** Ride picker glyph per vehicle (no per-ride bake: the live stage shows the real model). */
export const RIDE_ICON: Record<CarModel, IconName> = {
  compact: 'car',
  hatchback: 'car',
  pickup: 'rideTruck',
  suv: 'rideSuv',
  sports: 'rideSports',
  van: 'rideVan',
  convertible: 'rideConvertible',
  motorcycle: 'rideMoto',
  hotdog: 'rideHotdog',
  skateboard: 'rideSkate',
  scooter: 'rideScooter',
  rocket: 'rideRocket',
  cart: 'rideCart',
  bathtub: 'rideBath',
  carpet: 'rideCarpet',
};

/** Undo stack for shuffles: newest last, capped. */
export const UNDO_MAX = 10;
export function pushUndo<T>(stack: readonly T[], item: T, max = UNDO_MAX): T[] {
  const next = [...stack, item];
  return next.length > max ? next.slice(next.length - max) : next;
}
