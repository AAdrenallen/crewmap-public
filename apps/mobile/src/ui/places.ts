import type { PlaceIcon, PlaceType } from '@crewmap/shared/places';
import type { IconName } from './screens-common/Icon';

/** List/tile icon per place type (map pins use the PNG glyphs in assets/places). */
export const PLACE_TYPE_ICON: Record<PlaceType, IconName> = {
  home: 'home',
  work: 'work',
  home2: 'home2',
  school: 'school',
  gym: 'gym',
  family: 'family',
  friend: 'friendPlace',
  shop: 'shop',
  restaurant: 'food',
  other: 'pin',
};

/** The icons a shared place can carry. */
export const COLLAB_ICON_GLYPH: Record<PlaceIcon, IconName> = { home: 'home', work: 'work', school: 'school', gym: 'gym', heart: 'heart', star: 'star', food: 'food', shop: 'shop', car: 'car', tree: 'tree' };

export const PLACE_COLORS = ['#5B6CFF', '#FF6B6B', '#FFC845', '#2EC4B6', '#8E44AD', '#30A46C', '#FB8C00', '#1F2937', '#D6409F', '#607089'];

/** Gently lifts place colours in dark mode so pins and tiles stay crisp and legible without harsh neon glare. */
export function placeDisplayColor(hex: string, dark: boolean): string {
  if (!dark) return hex;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  // Relative luminance 0..1; very dark tones (e.g. #1F2937) get an extra lift so they never vanish on dark cards/maps.
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const lift = lum < 0.22 ? 0.36 : 0.2;
  const mix = (c: number) => Math.min(255, Math.round(c + (255 - c) * lift));
  return `#${((mix(r) << 16) | (mix(g) << 8) | mix(b)).toString(16).padStart(6, '0')}`;
}
