import { CLEAR_LENS, carColorOf, colorOf, EYE_BROWN, EYE_FX, eyesOf, finishOf, trimOf, type AvatarConfig, type CarConfig, type EyePaint, type FinishId, type FinishItem, type TrimItem } from '@crewmap/shared/avatar';

/**
 * How a kit material is painted for one look (pure: no three.js, unit-tested). `tint` blends from the built-in colour
 * toward `color` (1 = replace); `opacity` < 1 renders it see-through (no depth write, like the car glass);
 * `glow` false drops a built-in emissive glow (a clear neon lens).
 */
export interface Look {
  color?: string;
  tint?: number;
  opacity?: number;
  glow?: boolean;
  /** Multiplies the colour (an iris is baked with a dark rim and lid shadow: its swatch is what the eye reads as). */
  gain?: number;
  /** Own light added on top of the kit's (neon eyes). */
  emit?: number;
  /** Eye effect number (index in EYE_FX), drawn by the vertex shader. */
  eye?: number;
}
export type LookOf = (material: string) => Look | undefined;

/** Lens materials (tools/blender/kit2 `lens_*`). Dark lenses take the chosen colour strongly, light ones a soft tint. */
const DARK_LENS: ReadonlySet<string> = new Set(['lens_dark', 'lens_mirror', 'lens_neon']);
const TINTED_LENS: ReadonlySet<string> = new Set(['lens_tint', 'lens_pink', 'lens_amber', 'lens_red3d', 'lens_blue3d', 'lens_scout']);
export const LENS_TINT = { dark: 1, tinted: 0.6, clear: 0.3 } as const;
export const CLEAR_OPACITY = 0.25;
/** Tinted lenses (3D glasses, pink, amber, the scouter pane) stay see-through so the eyes show behind them. */
export const TINTED_OPACITY = 0.6;
/** The scouter pane is only lightly see-through. */
export const SCOUT_OPACITY = 0.85;
const CLEAR_GLASS = '#E8F4FF';

export function lensLook(material: string, lens: string | undefined): Look | undefined {
  const clearMat = material === 'lens_clear';
  if (!clearMat && !DARK_LENS.has(material) && !TINTED_LENS.has(material)) return undefined;
  if (lens === CLEAR_LENS) return { color: CLEAR_GLASS, tint: 1, opacity: CLEAR_OPACITY, glow: false };
  const tinted = TINTED_LENS.has(material);
  const op = material === 'lens_scout' ? SCOUT_OPACITY : TINTED_OPACITY;
  if (!lens) return clearMat ? { opacity: CLEAR_OPACITY } : tinted ? { opacity: op } : undefined;
  if (clearMat) return { color: lens, tint: LENS_TINT.clear, opacity: CLEAR_OPACITY + 0.1 };
  return tinted ? { color: lens, tint: LENS_TINT.tinted, opacity: op } : { color: lens, tint: LENS_TINT.dark };
}

/** Bottom fabric materials (tools/blender/kit2): one colour, different surface. */
export const BOTTOM_FABRICS: readonly string[] = ['bottom_denim', 'bottom_knit', 'bottom_twill', 'bottom_ripstop', 'bottom_tartan', 'bottom_sheen'];

/** Trim material prefix (tools/blender/kit2) → trim item. */
const TRIM_PREFIX: Record<string, TrimItem> = { hair2: 'hair', top2: 'top', bottom2: 'bottom', hat2: 'hat', extra2: 'accessory' };

/** Auto accent of hair ties and hat bands when no trim colour is chosen (contrasts with the top). */
export const autoAccent = (cfg: AvatarConfig): string => (cfg.topColor === '#FF6B6B' ? '#5B6CFF' : '#FF6B6B');

/** Iris materials (tools/blender/kit2 `eyeball`): the first eye and the other one. */
export const IRIS = ['iris', 'iris_2'] as const;
export const EYE_GAIN = 2.1;

/** Iris paint (D157); the kit's own brown is left as built. */
export function eyeLook(p: EyePaint): Look | undefined {
  if (!p.fx || p.fx === 'none') return p.c === EYE_BROWN ? undefined : { color: p.c, gain: EYE_GAIN };
  return { color: p.c, gain: EYE_GAIN, eye: EYE_FX.indexOf(p.fx), ...(p.fx === 'neon' && { emit: 0.55 }) };
}

const SURFACED: ReadonlySet<string> = new Set(['shoe', 'hat', 'extra']);

export function avatarLook(cfg: AvatarConfig): LookOf {
  const main: Record<string, string> = {
    skin: colorOf(cfg, 'skin'),
    hair: colorOf(cfg, 'hairColor'),
    top: colorOf(cfg, 'topColor'),
    bottom: colorOf(cfg, 'bottomColor'),
    shoe: colorOf(cfg, 'shoeColor'),
    shoe2: colorOf(cfg, 'shoeColor2'),
    hat: colorOf(cfg, 'hatColor'),
    frame: colorOf(cfg, 'glassesColor'),
    extra: colorOf(cfg, 'extraColor'),
  };
  const eyes = eyesOf(cfg);
  return (name) => {
    const iris = (IRIS as readonly string[]).indexOf(name);
    if (iris >= 0) return eyeLook(eyes[iris]!);
    if (main[name]) return { color: main[name] };
    if (BOTTOM_FABRICS.includes(name)) return { color: main.bottom }; // fabric texture + baked shading multiply the bottom colour
    if (name.startsWith('lens_')) return lensLook(name, cfg.lens);
    const [prefix, rest] = name.split('_', 2) as [string, string | undefined];
    // same colour, other surface: shoe_fur, hat_metal, extra_gloss, ...
    if (rest && SURFACED.has(prefix)) return { color: main[prefix] };
    const item = TRIM_PREFIX[prefix];
    if (!item || !rest) return undefined;
    const trim = trimOf(cfg, item);
    if (trim) return { color: trim };
    return rest === 'accent' ? { color: autoAccent(cfg) } : undefined;
  };
}

/** Material names painted by each finish item. */
export const FINISH_MATERIALS: Record<FinishItem, readonly string[]> = {
  hair: ['hair'],
  top: ['top'],
  bottom: ['bottom', ...BOTTOM_FABRICS],
  shoes: ['shoe', 'shoe2', 'shoe_gloss', 'shoe_fur'],
  hat: ['hat', 'hat_silk', 'hat_gloss', 'hat_metal'],
  accessory: ['extra', 'extra_gloss', 'extra_hair', 'extra_pearl', 'extra_glow'],
  glasses: ['frame'],
};

export function avatarFinishes(cfg: AvatarConfig): Record<string, FinishId> {
  const out: Record<string, FinishId> = {};
  for (const item of Object.keys(FINISH_MATERIALS) as FinishItem[]) {
    const f = finishOf(cfg, item);
    if (f !== 'none') for (const name of FINISH_MATERIALS[item]) out[name] = f;
  }
  return out;
}

/** Soft tint of natural ride materials (bun, wood, rug) when the rider tints them. */
export const NATURAL_TINT = 0.5;

/** `paint` and the natural `paint_*` (tinted only on request); `accent` and `accent_*` take the optional accent. */
export function carLook(car: CarConfig): LookOf {
  const paint = carColorOf(car);
  return (name) => {
    if (name === 'paint') return { color: paint };
    if (name.startsWith('paint_')) return car.tint ? { color: paint, tint: NATURAL_TINT } : undefined;
    if ((name === 'accent' || name.startsWith('accent_')) && car.accent) return { color: car.accent };
    return undefined;
  };
}

/** Materials the ride finish paints (natural ones only when tinted). */
export function carFinish(car: CarConfig, material: string): FinishId | undefined {
  if (!car.finish) return undefined;
  return material === 'paint' || (car.tint && material.startsWith('paint_')) ? car.finish : undefined;
}
