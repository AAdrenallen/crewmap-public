/**
 * Free colours and special finishes on top of the avatar/ride palettes (re-exported by `./avatar`).
 *
 * Wire compatibility: older builds validate palette slots (`skin`, `hairColor`, ...) strictly and reset the whole
 * avatar on an unknown value. So a palette slot always holds the nearest palette entry, and the exact colour goes in
 * `hex` (a slot → `#RRGGBB` map) that older builds carry along and ignore. Finishes are optional `<slot>Finish` ids;
 * unknown ids read as none. Nothing here runs at module load (avatar.ts re-exports this file).
 */
import { AVATAR_PARTS, CAR_COLORS, type AvatarConfig, type AvatarPartKey, type CarConfig } from './avatar';

/** Append only; ids are on the wire. `none` is never stored. */
export const FINISHES = ['none', 'rainbow', 'psychedelic', 'holo', 'gold', 'chrome', 'galaxy', 'lava', 'ice', 'glitch', 'neon', 'camo', 'zebra', 'leopard', 'checker', 'stripes', 'tiedye', 'carbon', 'pixel'] as const;
export type FinishId = (typeof FINISHES)[number];
/** Finishes that move in the live preview (baked sprites show one still frame). */
export const ANIMATED_FINISHES: readonly FinishId[] = ['rainbow', 'psychedelic', 'holo', 'galaxy', 'lava', 'glitch', 'neon'];

/** Items that take a finish (`<item>Finish` on the avatar; `finish` on the ride paint). */
export const FINISH_ITEMS = ['hair', 'top', 'bottom', 'shoes', 'hat', 'accessory', 'glasses'] as const;
export type FinishItem = (typeof FINISH_ITEMS)[number];
export type FinishKey = `${FinishItem}Finish`;

/**
 * Hair styles added after the original 26. Older builds reset an unknown `hair` id, so the new id goes in `hairStyle`
 * and `hair` keeps the closest original cut (shown by older builds). Append only; ids are on the wire.
 */
export const HAIR_MORE = {
  lob: 'bob',
  curtainBangs: 'long',
  shag: 'wavy',
  messyBun: 'bun',
  frenchCrop: 'short',
  receding: 'short',
} as const;
export type HairMoreId = keyof typeof HAIR_MORE;
const isHairMore = (v: unknown): v is HairMoreId => typeof v === 'string' && Object.prototype.hasOwnProperty.call(HAIR_MORE, v);

/**
 * Eye colours (D157). A stored paint always has a plain colour next to its effect id, so a build that does not know a
 * later effect still paints the eye in the closest colour. Builds before D157 carry the field along and draw brown.
 * Append only; ids are on the wire. The index is the effect number in avatar3d/shader.ts.
 */
export const EYE_FX = ['none', 'rainbow', 'rgb', 'galaxy', 'fire', 'ocean', 'halo', 'neon'] as const;
export type EyeFxId = (typeof EYE_FX)[number];
/** The kit's own iris, as it reads on screen; never stored, so looks from before D157 keep their key. */
export const EYE_BROWN = '#8C6239';
export const EYE_NATURAL = [EYE_BROWN, '#4A2C17', '#6E4020', '#A9743A', '#8A8145', '#D39A2D', '#5C9A52', '#4A90D0', '#A6CBE8', '#8E9BA8'] as const;
export const EYE_FUN = ['#9B5DE5', '#FF5FA2', '#E5383B', '#FFC72C', '#19C9BE', '#F5F5F5'] as const;

/** One eye: a colour, with or without an effect. */
export interface EyePaint {
  c: string;
  fx?: EyeFxId;
}
/** The multicolour and glowing irises the editor offers. */
export const EYE_SPECIALS: readonly (EyePaint & { id: string; fx: EyeFxId })[] = [
  { id: 'rainbow', c: '#9B5DE5', fx: 'rainbow' },
  { id: 'rgb', c: '#E5383B', fx: 'rgb' },
  { id: 'galaxy', c: '#5B3FC4', fx: 'galaxy' },
  { id: 'fire', c: '#F0701E', fx: 'fire' },
  { id: 'ocean', c: '#1E9BD0', fx: 'ocean' },
  { id: 'halo', c: '#5C9A52', fx: 'halo' },
  { id: 'neonGreen', c: '#39FF14', fx: 'neon' },
  { id: 'neonPink', c: '#FF2BD6', fx: 'neon' },
  { id: 'neonBlue', c: '#12D8FF', fx: 'neon' },
];
/** First eye, and the other one where it differs. */
export interface EyeColors extends Partial<EyePaint> {
  other?: EyePaint;
}

export interface AvatarStyle {
  /** Eye colours; unset is the kit's brown (D157). */
  eyes?: EyeColors;
  /** A later hair style (see `HAIR_MORE`); `hair` then holds its closest original cut. */
  hairStyle?: HairMoreId;
  /** Exact colours for palette slots (only where they differ from the slot's stored palette value). */
  hex?: Partial<Record<string, string>>;
  hairFinish?: FinishId;
  topFinish?: FinishId;
  bottomFinish?: FinishId;
  shoesFinish?: FinishId;
  hatFinish?: FinishId;
  accessoryFinish?: FinishId;
  glassesFinish?: FinishId;
  /** Optional second colour per item (trims, stripes, ties, bands); unset keeps each style's built-in trim colours. */
  trim?: Partial<Record<TrimItem, string>>;
  /** Optional lens colour (`#RRGGBB`) or `clear`; unset keeps each style's own lens. */
  lens?: string;
}

/** Items with a second (trim) colour; shoes keep their palette slot `shoeColor2`. */
export const TRIM_ITEMS = ['hair', 'top', 'bottom', 'hat', 'accessory'] as const;
export type TrimItem = (typeof TRIM_ITEMS)[number];
/**
 * Styles that have trim pieces (`<slot>2_*` materials in the kit; checked in tests). The trim colour field shows
 * only for these, so the Look tab stays short.
 */
export const TRIM_STYLES: Record<TrimItem, readonly string[]> = {
  hair: ['braids', 'bun', 'pigtails', 'ponytail', 'spaceBuns', 'topKnot', 'messyBun'],
  top: ['hoodie', 'jacket', 'jersey', 'tank', 'tee'],
  bottom: ['jeans', 'baggy', 'bootcut', 'capri', 'chinos', 'cutoffs', 'kilt', 'bikeshorts', 'boardshorts', 'joggers', 'overalls', 'pleated', 'shorts', 'skinny'],
  hat: ['backCap', 'beanie', 'beret', 'bucket', 'cap', 'cowboy', 'crown', 'hardHat', 'party', 'pirate', 'propeller', 'sombrero', 'topHat', 'tuque', 'viking', 'wizard'],
  accessory: ['antennae', 'backpack', 'cape', 'chain', 'earrings', 'eyePatch', 'halo', 'headphones', 'scar'],
};
/** The see-through lens value. */
export const CLEAR_LENS = 'clear';

export interface CarStyle {
  /** Exact paint (the `color` field keeps the nearest palette entry for older builds). */
  hex?: string;
  /** Accent/trim colour. */
  accent?: string;
  finish?: FinishId;
  /** Tint the ride's natural materials (bun, wooden deck, rug) with the paint; unset they keep their natural look. */
  tint?: true;
}

export const finishKey = (item: FinishItem): FinishKey => `${item}Finish`;

/** Every hair style the editor offers: the original ids, then the later ones. */
export function hairStyles(): readonly string[] {
  return [...AVATAR_PARTS.hair, ...Object.keys(HAIR_MORE)];
}

/** The hair style to draw: the later style when set, else the stored original id. */
export function hairOf(cfg: AvatarConfig): string {
  return cfg.hairStyle ?? cfg.hair;
}

/** Config with a hair style chosen; a later style also stores its closest original cut in `hair`. */
export function withHair(cfg: AvatarConfig, id: string): AvatarConfig {
  const { hairStyle: _old, ...rest } = cfg;
  if (isHairMore(id)) return { ...rest, hair: HAIR_MORE[id], hairStyle: id };
  return (AVATAR_PARTS.hair as readonly string[]).includes(id) ? { ...rest, hair: id as AvatarConfig['hair'] } : cfg;
}

function eyePaint(v: unknown): EyePaint | null {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const c = normalizeHex(o.c);
  if (!c) return null;
  const fx = (EYE_FX as readonly unknown[]).includes(o.fx) && o.fx !== 'none' ? (o.fx as EyeFxId) : undefined;
  return fx ? { c, fx } : { c };
}

export const sameEye = (a: EyePaint, b: EyePaint): boolean => a.c === b.c && (a.fx ?? 'none') === (b.fx ?? 'none');

/** What both eyes are painted with. `c` is EYE_BROWN for the kit's own iris. */
export function eyesOf(cfg: Pick<AvatarStyle, 'eyes'>): [EyePaint, EyePaint] {
  const first = eyePaint(cfg.eyes) ?? { c: EYE_BROWN };
  return [first, eyePaint(cfg.eyes?.other) ?? first];
}

/** Canonical eye field: absent for two brown eyes, `other` only where it differs. */
function eyesField(first: EyePaint, other: EyePaint): EyeColors | undefined {
  const plain = sameEye(first, { c: EYE_BROWN });
  if (sameEye(first, other)) return plain ? undefined : first;
  return plain ? { other } : { ...first, other };
}

/** Both eyes as stored: an effect only a newer build knows is kept, so painting the other eye does not erase it. */
function storedEyes(cfg: Pick<AvatarStyle, 'eyes'>): [EyePaint, EyePaint] {
  const raw = (v: EyePaint | EyeColors | undefined): EyePaint | null => {
    const p = eyePaint(v);
    const fx: unknown = v?.fx;
    return p && typeof fx === 'string' && fx !== 'none' ? { c: p.c, fx: fx as EyeFxId } : p;
  };
  const first = raw(cfg.eyes) ?? { c: EYE_BROWN };
  return [first, raw(cfg.eyes?.other) ?? first];
}

export const eyesDiffer = (cfg: Pick<AvatarStyle, 'eyes'>): boolean => !sameEye(...storedEyes(cfg));

function setEyes(cfg: AvatarConfig, first: EyePaint, other: EyePaint): AvatarConfig {
  const field = eyesField(first, other);
  const { eyes: _old, ...rest } = cfg;
  return field ? { ...rest, eyes: field } : rest;
}

/** Config with one eye or both painted; the eye not named keeps its paint. */
export function withEye(cfg: AvatarConfig, which: 'both' | 'first' | 'other', paint: EyePaint): AvatarConfig {
  const p = eyePaint(paint);
  if (!p) return cfg;
  const [first, other] = storedEyes(cfg);
  return setEyes(cfg, which === 'other' ? first : p, which === 'first' ? other : p);
}

/** Config with the second eye painted like the first. */
export function matchEyes(cfg: AvatarConfig): AvatarConfig {
  const [first] = storedEyes(cfg);
  return setEyes(cfg, first, first);
}

/** `#RRGGBB` (upper case) from `#RGB`/`#RRGGBB`/`RRGGBB` in any case; anything else is null. */
export function normalizeHex(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  let s = v.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.replace(/./g, (c) => c + c);
  return /^[0-9a-f]{6}$/i.test(s) ? `#${s.toUpperCase()}` : null;
}

export function normalizeFinish(v: unknown): FinishId {
  return (FINISHES as readonly unknown[]).includes(v) ? (v as FinishId) : 'none';
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Closest palette entry (weighted RGB distance). */
export function nearestColor<T extends string>(hex: string, palette: readonly T[]): T {
  const [r, g, b] = rgb(hex);
  let best = palette[0]!;
  let bestD = Infinity;
  for (const p of palette) {
    const [pr, pg, pb] = rgb(p);
    const d = 2 * (r - pr) ** 2 + 4 * (g - pg) ** 2 + 3 * (b - pb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/** Config keys whose options are colours (`skin`, `hairColor`, ... including slots added later). */
export function colorSlots(): AvatarPartKey[] {
  return (Object.keys(AVATAR_PARTS) as AvatarPartKey[]).filter((k) => String(AVATAR_PARTS[k][0]).startsWith('#'));
}

/** The colour a slot is painted with. */
export function colorOf(cfg: AvatarConfig, slot: AvatarPartKey): string {
  return cfg.hex?.[slot] ?? String(cfg[slot]);
}

/** Config with a slot painted any colour; invalid input leaves it as is. */
export function withColor(cfg: AvatarConfig, slot: AvatarPartKey, color: string): AvatarConfig {
  const hex = normalizeHex(color);
  const palette = AVATAR_PARTS[slot] as readonly string[];
  if (!hex || !String(palette[0]).startsWith('#') || colorOf(cfg, slot) === hex) return cfg;
  const near = nearestColor(hex, palette);
  const map = { ...cfg.hex };
  if (near === hex) delete map[slot];
  else map[slot] = hex;
  const next = { ...cfg, [slot]: near } as AvatarConfig;
  if (Object.keys(map).length) next.hex = map;
  else delete next.hex;
  return next;
}

export function finishOf(cfg: AvatarConfig, item: FinishItem): FinishId {
  return cfg[finishKey(item)] ?? 'none';
}

export function withFinish(cfg: AvatarConfig, item: FinishItem, finish: FinishId): AvatarConfig {
  const next = { ...cfg };
  if (finish === 'none') delete next[finishKey(item)];
  else next[finishKey(item)] = finish;
  return next;
}

export function trimOf(cfg: AvatarConfig, item: TrimItem): string | undefined {
  return cfg.trim?.[item];
}

/** Config with an item's trim colour set (`null` restores the built-in trims). */
export function withTrim(cfg: AvatarConfig, item: TrimItem, color: string | null): AvatarConfig {
  const hex = normalizeHex(color);
  const map = { ...cfg.trim };
  if (hex) map[item] = hex;
  else delete map[item];
  const next = { ...cfg };
  if (Object.keys(map).length) next.trim = map;
  else delete next.trim;
  return next;
}

export function normalizeLens(v: unknown): string | undefined {
  return v === CLEAR_LENS ? CLEAR_LENS : (normalizeHex(v) ?? undefined);
}

/** Config with a lens colour, `clear`, or `null` for the style's own lens. */
export function withLens(cfg: AvatarConfig, lens: string | null): AvatarConfig {
  const v = normalizeLens(lens);
  const next = { ...cfg };
  if (v) next.lens = v;
  else delete next.lens;
  return next;
}

/**
 * Canonical style fields of a stored avatar (fixed key order, `none` and redundant hexes dropped), so equal looks
 * hash to one sprite sheet. `cfg` is the already-normalised palette part.
 */
export function normalizeStyle(raw: Record<string, unknown>, cfg: AvatarConfig): AvatarStyle {
  const out: AvatarStyle = {};
  const src = raw.hex && typeof raw.hex === 'object' ? (raw.hex as Record<string, unknown>) : {};
  const hex: Record<string, string> = {};
  for (const slot of colorSlots()) {
    const h = normalizeHex(src[slot]);
    if (h && h !== cfg[slot]) hex[slot] = h;
  }
  if (Object.keys(hex).length) out.hex = hex;
  for (const item of FINISH_ITEMS) {
    const f = normalizeFinish(raw[finishKey(item)]);
    if (f !== 'none') out[finishKey(item)] = f;
  }
  const rawTrim = raw.trim && typeof raw.trim === 'object' ? (raw.trim as Record<string, unknown>) : {};
  const trim: Partial<Record<TrimItem, string>> = {};
  for (const item of TRIM_ITEMS) {
    const h = normalizeHex(rawTrim[item]);
    if (h) trim[item] = h;
  }
  if (Object.keys(trim).length) out.trim = trim;
  const lens = normalizeLens(raw.lens);
  if (lens) out.lens = lens;
  const eyes = eyesField(...eyesOf({ eyes: raw.eyes && typeof raw.eyes === 'object' ? (raw.eyes as EyeColors) : undefined }));
  if (eyes) out.eyes = eyes;
  // dropped when `hair` no longer matches (changed on a build that kept the field but not its meaning)
  if (isHairMore(raw.hairStyle) && HAIR_MORE[raw.hairStyle] === cfg.hair) out.hairStyle = raw.hairStyle;
  return out;
}

export function carColorOf(car: CarConfig): string {
  return car.hex ?? car.color;
}

export function withCarColor(car: CarConfig, color: string): CarConfig {
  const hex = normalizeHex(color);
  if (!hex || carColorOf(car) === hex) return car;
  const near = nearestColor(hex, CAR_COLORS);
  const next: CarConfig = { ...car, color: near };
  if (near === hex) delete next.hex;
  else next.hex = hex;
  return next;
}

/** Rides whose kit node has an `accent` material (plates, pinstripes, fins, ...); checked against the kit in tests. */
export const RIDES_WITH_ACCENT: readonly string[] = ['compact', 'hatchback', 'pickup', 'suv', 'sports', 'van', 'convertible', 'motorcycle', 'hotdog', 'skateboard', 'scooter', 'rocket', 'cart', 'bathtub', 'carpet'];
/** Rides with natural `paint_*` materials (checked against the kit in tests): they offer a Natural paint choice. */
export const RIDES_NATURAL: readonly string[] = ['hotdog', 'skateboard', 'carpet'];

/** Natural look (`false`) or tinted by the paint (`true`). Picking a paint colour turns the tint on. */
export function withCarTint(car: CarConfig, tint: boolean): CarConfig {
  const next = { ...car };
  if (tint) next.tint = true;
  else delete next.tint;
  return next;
}

export function withCarAccent(car: CarConfig, color: string | null): CarConfig {
  const next = { ...car };
  const hex = normalizeHex(color);
  if (hex) next.accent = hex;
  else delete next.accent;
  return next;
}

export function withCarFinish(car: CarConfig, finish: FinishId): CarConfig {
  const next = { ...car };
  if (finish === 'none') delete next.finish;
  else next.finish = finish;
  return next;
}

/** Canonical style fields of a stored ride (fixed key order). */
export function normalizeCarStyle(raw: Record<string, unknown>, color: CarConfig['color']): CarStyle {
  const out: CarStyle = {};
  const hex = normalizeHex(raw.hex);
  if (hex && hex !== color) out.hex = hex;
  const accent = normalizeHex(raw.accent);
  if (accent) out.accent = accent;
  const finish = normalizeFinish(raw.finish);
  if (finish !== 'none') out.finish = finish;
  if (raw.tint === true) out.tint = true;
  return out;
}

/** Most-recent-first list of picked colours, de-duplicated and capped. */
export const RECENT_COLORS_MAX = 8;
export function pushRecentColor(list: readonly string[], color: string, max = RECENT_COLORS_MAX): string[] {
  const hex = normalizeHex(color);
  if (!hex) return [...list];
  return [hex, ...list.filter((c) => c !== hex)].slice(0, max);
}
