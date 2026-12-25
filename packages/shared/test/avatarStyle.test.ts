import { describe, expect, it } from 'vitest';
import {
  avatarKey,
  colorOf,
  DEFAULT_AVATAR,
  DEFAULT_CAR,
  isAvatarConfig,
  type AvatarConfig,
  nearestColor,
  normalizeAvatar,
  normalizeCar,
  normalizeHex,
  pushRecentColor,
  rideKey,
  withCarColor,
  withCarFinish,
  withColor,
  withFinish,
  AVATAR_PARTS,
  CLEAR_LENS,
  RIDES_NATURAL,
  TRIM_ITEMS,
  TRIM_STYLES,
  trimOf,
  EYE_BROWN,
  EYE_FUN,
  EYE_FX,
  EYE_NATURAL,
  EYE_SPECIALS,
  eyesOf,
  randomAvatar,
  withEye,
  eyesDiffer,
  matchEyes,
  withCarTint,
  withLens,
  withTrim,
} from '../src/avatar';

describe('avatar colours and finishes', () => {
  it('normalises hex input', () => {
    expect(normalizeHex('#abc')).toBe('#AABBCC');
    expect(normalizeHex('12ab9f')).toBe('#12AB9F');
    expect(normalizeHex('#12345')).toBeNull();
    expect(normalizeHex('red')).toBeNull();
    expect(normalizeHex(42)).toBeNull();
  });

  it('keeps palette slots valid for older builds and stores the exact colour beside them', () => {
    const cfg = withColor(DEFAULT_AVATAR, 'hairColor', '#00ff00');
    expect(AVATAR_PARTS.hairColor as readonly string[]).toContain(cfg.hairColor);
    expect(cfg.hex?.hairColor).toBe('#00FF00');
    expect(colorOf(cfg, 'hairColor')).toBe('#00FF00');
    expect(isAvatarConfig(cfg)).toBe(true);
    const back = withColor(cfg, 'hairColor', '#4A3020');
    expect(back.hex).toBeUndefined();
    expect(withColor(cfg, 'hairColor', 'nope')).toBe(cfg);
  });

  it('nearest palette colour', () => {
    expect(nearestColor('#FE0000', ['#000000', '#FF0000', '#00FF00'])).toBe('#FF0000');
  });

  it('normalizeAvatar clamps per field', () => {
    const n = normalizeAvatar({ ...DEFAULT_AVATAR, hair: 'hologramHair', skin: '#zzz', hex: { topColor: '#123', skin: 'nope', nonsense: '#FFFFFF' }, topFinish: 'gold', hairFinish: 'warp', bottomFinish: 'none' });
    expect(n.hair).toBe(DEFAULT_AVATAR.hair);
    expect(n.skin).toBe(DEFAULT_AVATAR.skin);
    expect(n.hex).toEqual({ topColor: '#112233' });
    expect(n.topFinish).toBe('gold');
    expect(n.hairFinish).toBeUndefined();
    expect('bottomFinish' in n).toBe(false);
    expect(normalizeAvatar(null)).toEqual(DEFAULT_AVATAR);
  });

  it('normalizeCar keeps paint, accent and finish', () => {
    const c = normalizeCar({ model: 'van', color: '#E53935', hex: '#e53936', accent: 'fff', finish: 'chrome' });
    expect(c).toEqual({ model: 'van', color: '#E53935', hex: '#E53936', accent: '#FFFFFF', finish: 'chrome' });
    expect(normalizeCar({ model: 'van', color: '#E53935', finish: 'warp', hex: '#E53935' })).toEqual({ model: 'van', color: '#E53935' });
    const p = withCarColor(DEFAULT_CAR, '#123456');
    expect(p.hex).toBe('#123456');
    expect(withCarFinish(p, 'none').finish).toBeUndefined();
  });

  it('sprite cache keys include colours and finishes and ignore equivalent spellings', () => {
    const base = avatarKey(DEFAULT_AVATAR);
    expect(avatarKey(withFinish(DEFAULT_AVATAR, 'top', 'rainbow'))).not.toBe(base);
    expect(avatarKey(withFinish(withFinish(DEFAULT_AVATAR, 'top', 'rainbow'), 'top', 'none'))).toBe(base);
    expect(avatarKey(withColor(DEFAULT_AVATAR, 'topColor', '#010203'))).not.toBe(base);
    const reordered = Object.fromEntries(Object.entries(DEFAULT_AVATAR).reverse()) as typeof DEFAULT_AVATAR;
    expect(avatarKey(reordered)).toBe(base);
    expect(avatarKey({ ...DEFAULT_AVATAR, hex: { topColor: '#aabbcc' } })).toBe(avatarKey({ ...DEFAULT_AVATAR, hex: { topColor: '#AABBCC' } }));
    expect(rideKey(DEFAULT_AVATAR, withCarFinish(DEFAULT_CAR, 'galaxy'))).not.toBe(rideKey(DEFAULT_AVATAR, DEFAULT_CAR));
  });

  it('recent colours: newest first, unique, capped', () => {
    let r: string[] = [];
    for (const c of ['#111111', '#222222', '#111111']) r = pushRecentColor(r, c, 2);
    expect(r).toEqual(['#111111', '#222222']);
    expect(pushRecentColor(r, 'nope')).toEqual(r);
  });
});

/** Material names per kit file (tools/blender/kit2/report.json, checked against the files in avatar-assets.test.ts). */
async function kitMaterials(): Promise<Record<string, string[]>> {
  const { readFileSync } = await import('node:fs');
  const r = JSON.parse(readFileSync(new URL('../../../tools/blender/kit2/report.json', import.meta.url), 'utf8')) as { parts: Record<string, { materials: string[] }> };
  return Object.fromEntries(Object.entries(r.parts).map(([k, p]) => [k, p.materials]));
}

describe('ride accent material', () => {
  it('RIDES_WITH_ACCENT and RIDES_NATURAL match the materials of the kit', async () => {
    const { RIDES_WITH_ACCENT, CARS } = await import('../src/avatar');
    const mats = await kitMaterials();
    const having = (f: (m: string) => boolean) => CARS.filter((c) => mats[`car_${c}`]!.some(f)).sort();
    expect([...RIDES_WITH_ACCENT].sort()).toEqual(having((m) => m === 'accent' || m.startsWith('accent_')));
    expect([...RIDES_NATURAL].sort()).toEqual(having((m) => m.startsWith('paint_')));
  });
});

describe('avatar trims and lenses', () => {
  it('TRIM_STYLES matches the styles with `<slot>2_*` trim materials in the kit', async () => {
    const mats = await kitMaterials();
    const prefix: Record<string, [string, string]> = { hair: ['hair', 'hair2_'], top: ['top', 'top2_'], bottom: ['bottom', 'bottom2_'], hat: ['hat', 'hat2_'], accessory: ['acc', 'extra2_'] };
    for (const item of TRIM_ITEMS) {
      const [slot, mat] = prefix[item]!;
      const found = new Set(Object.entries(mats).filter(([k, m]) => k.startsWith(`${slot}_`) && m.some((x) => x.startsWith(mat))).map(([k]) => k.split('_')[1]!.split('.')[0]!));
      expect([...TRIM_STYLES[item]].sort(), item).toEqual([...found].sort());
    }
    const lensless = AVATAR_PARTS.glasses.filter((g) => g !== 'none' && !mats[`glasses_${g}`]!.some((m) => m.startsWith('lens_')));
    expect(lensless).toEqual(['pixel']);
  });

  it('trim, lens and glasses finish normalise and old payloads parse unchanged', () => {
    const old = normalizeAvatar({ ...DEFAULT_AVATAR });
    expect(old).toEqual(DEFAULT_AVATAR);
    const cfg = normalizeAvatar({ ...DEFAULT_AVATAR, trim: { hat: 'fff', top: 'nope', shoes: '#000000' }, lens: 'clear', glassesFinish: 'gold' });
    expect(cfg.trim).toEqual({ hat: '#FFFFFF' });
    expect(cfg.lens).toBe(CLEAR_LENS);
    expect(cfg.glassesFinish).toBe('gold');
    expect(normalizeAvatar({ ...DEFAULT_AVATAR, lens: 'tinted' }).lens).toBeUndefined();
    expect(isAvatarConfig(cfg)).toBe(true);
  });

  it('withTrim / withLens set and clear', () => {
    const a = withTrim(DEFAULT_AVATAR, 'hat', '#123456');
    expect(trimOf(a, 'hat')).toBe('#123456');
    expect(withTrim(a, 'hat', null).trim).toBeUndefined();
    expect(withLens(DEFAULT_AVATAR, '#abc').lens).toBe('#AABBCC');
    expect(withLens(withLens(DEFAULT_AVATAR, 'clear'), null).lens).toBeUndefined();
  });

  it('ride tint is optional and round-trips', () => {
    expect(normalizeCar({ model: 'hotdog', color: '#E53935' }).tint).toBeUndefined();
    expect(normalizeCar({ model: 'hotdog', color: '#E53935', tint: true }).tint).toBe(true);
    expect(withCarTint(withCarTint(DEFAULT_CAR, true), false)).toEqual(DEFAULT_CAR);
  });
});

describe('eye colours (D157)', () => {
  const blue = { c: '#4A90D0' };
  const rainbow = { c: '#9B5DE5', fx: 'rainbow' as const };

  it('looks from before keep their key; brown is never stored', () => {
    expect(normalizeAvatar(DEFAULT_AVATAR)).toEqual(DEFAULT_AVATAR);
    expect('eyes' in normalizeAvatar({ ...DEFAULT_AVATAR, eyes: { c: EYE_BROWN } })).toBe(false);
    expect(eyesOf(DEFAULT_AVATAR)).toEqual([{ c: EYE_BROWN }, { c: EYE_BROWN }]);
    expect(withEye(withEye(DEFAULT_AVATAR, 'both', blue), 'both', { c: EYE_BROWN })).toEqual(DEFAULT_AVATAR);
  });

  it('one pick paints both eyes until the second gets its own', () => {
    const both = withEye(DEFAULT_AVATAR, 'both', rainbow);
    expect(eyesOf(both)).toEqual([rainbow, rainbow]);
    const two = withEye(both, 'other', blue);
    expect(eyesOf(two)).toEqual([rainbow, blue]);
    expect(eyesOf(withEye(two, 'first', { c: '#111111' }))).toEqual([{ c: '#111111' }, blue]);
    expect(eyesOf(withEye(DEFAULT_AVATAR, 'other', blue))).toEqual([{ c: EYE_BROWN }, blue]);
    expect(eyesOf(withEye(both, 'other', { c: EYE_BROWN }))).toEqual([rainbow, { c: EYE_BROWN }]);
    expect(eyesOf(withEye(DEFAULT_AVATAR, 'first', blue))).toEqual([blue, { c: EYE_BROWN }]);
    expect(eyesOf(withEye(withEye(two, 'first', blue), 'first', rainbow))).toEqual([rainbow, blue]);
    expect(matchEyes(two)).toEqual(both);
    for (const c of [both, two]) {
      expect(normalizeAvatar(JSON.parse(JSON.stringify(c)))).toEqual(c);
      expect(isAvatarConfig(c)).toBe(true); // older builds check only the palette slots
    }
    expect(new Set([DEFAULT_AVATAR, both, two].map(avatarKey)).size).toBe(3);
  });

  it('an effect or shape this build does not know falls back to the colour next to it, and the input is left alone', () => {
    const raw = { ...DEFAULT_AVATAR, eyes: { c: '#12d8ff', fx: 'laser', other: { c: 'red', fx: 'rgb' } } };
    expect(eyesOf(normalizeAvatar(raw))).toEqual([{ c: '#12D8FF' }, { c: '#12D8FF' }]);
    expect(raw.eyes.fx).toBe('laser');
    const kept = { ...DEFAULT_AVATAR, eyes: { c: '#12D8FF', fx: 'laser', other: { c: '#12D8FF' } } } as unknown as AvatarConfig;
    expect(eyesDiffer(kept)).toBe(true);
    expect(withEye(kept, 'other', blue).eyes).toEqual({ c: '#12D8FF', fx: 'laser', other: blue });
    expect(withEye(kept, 'first', blue).eyes).toEqual({ ...blue, other: { c: '#12D8FF' } });
    for (const eyes of [null, 7, 'blue', [], {}, { fx: 'rainbow' }]) expect(normalizeAvatar({ ...DEFAULT_AVATAR, eyes })).toEqual(DEFAULT_AVATAR);
  });

  it('presets are canonical, distinct and all reachable; shuffle gives valid eyes', () => {
    const plain = [...EYE_NATURAL, ...EYE_FUN];
    expect(new Set(plain).size).toBe(plain.length);
    for (const c of [...plain, ...EYE_SPECIALS.map((x) => x.c)]) expect(normalizeHex(c)).toBe(c);
    expect(new Set(EYE_SPECIALS.map((x) => x.fx)).size).toBe(EYE_FX.length - 1);
    for (const r of [0, 0.4, 0.8, 0.95]) {
      const a = randomAvatar(() => r);
      expect(normalizeAvatar(a)).toEqual(a);
    }
  });
});
