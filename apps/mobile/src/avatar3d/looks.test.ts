import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR, DEFAULT_CAR, EYE_FX, EYE_SPECIALS, withCarAccent, withCarTint, withEye, withFinish, withLens, withTrim } from '@crewmap/shared/avatar';
import { autoAccent, avatarFinishes, avatarLook, BOTTOM_FABRICS, carFinish, carLook, CLEAR_OPACITY, EYE_GAIN, FINISH_MATERIALS, IRIS, LENS_TINT, SCOUT_OPACITY, TINTED_OPACITY } from './looks';
import { readPart } from './partFile';

/** Material names used by the shipped kit files of a slot group. */
function kitMaterials(cars: boolean): string[] {
  const dir = new URL('../../assets/models/kit/', import.meta.url);
  const names = new Set<string>();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.glb') || f.startsWith('car_') !== cars) continue;
    for (const m of readPart(new Uint8Array(readFileSync(new URL(f, dir)))).materials) names.add(m.name);
  }
  return [...names];
}

describe('avatar looks', () => {
  const mats = kitMaterials(false);

  it('every finish and primary material exists in the kit', () => {
    for (const names of Object.values(FINISH_MATERIALS)) for (const n of names) expect(mats, n).toContain(n);
    const look = avatarLook(DEFAULT_AVATAR);
    for (const n of ['skin', 'hair', 'top', 'bottom', 'shoe', 'shoe2', 'hat', 'frame', 'extra']) {
      expect(mats).toContain(n);
      expect(look(n)?.color).toBeTruthy();
    }
  });

  it('bottom fabrics take the chosen bottom colour', () => {
    const look = avatarLook(DEFAULT_AVATAR);
    for (const n of BOTTOM_FABRICS) {
      expect(mats, n).toContain(n);
      expect(look(n)?.color).toBe(look('bottom')?.color);
    }
  });

  it('trims keep built-in colours until chosen; ties and bands default to the auto accent', () => {
    const look = avatarLook(DEFAULT_AVATAR);
    expect(look('hat2_white')).toBeUndefined();
    expect(look('hat2_accent')?.color).toBe(autoAccent(DEFAULT_AVATAR));
    expect(look('white')).toBeUndefined();
    const trimmed = avatarLook(withTrim(DEFAULT_AVATAR, 'hat', '#123456'));
    expect(trimmed('hat2_white')?.color).toBe('#123456');
    expect(trimmed('hat2_accent')?.color).toBe('#123456');
    expect(trimmed('top2_white')).toBeUndefined();
  });

  it('lenses: dark ones strongly recoloured, clear ones softly tinted and see-through', () => {
    const none = avatarLook(DEFAULT_AVATAR);
    expect(none('lens_dark')).toBeUndefined();
    expect(none('lens_clear')?.opacity).toBe(CLEAR_OPACITY);
    const red = avatarLook(withLens(DEFAULT_AVATAR, '#FF0000'));
    expect(red('lens_dark')).toEqual({ color: '#FF0000', tint: LENS_TINT.dark });
    expect(red('lens_pink')?.tint).toBe(LENS_TINT.tinted);
    for (const n of ['lens_pink', 'lens_amber', 'lens_tint', 'lens_red3d', 'lens_blue3d']) {
      expect(none(n)?.opacity, n).toBe(TINTED_OPACITY); // eyes show through tinted lenses
      expect(red(n)?.opacity, n).toBe(TINTED_OPACITY);
    }
    expect(red('lens_dark')?.opacity).toBeUndefined();
    expect(mats).toContain('lens_scout');
    expect(none('lens_scout')?.opacity).toBe(SCOUT_OPACITY); // scouter: only lightly see-through
    expect(red('lens_clear')?.tint).toBe(LENS_TINT.clear);
    expect(red('lens_clear')!.opacity!).toBeLessThan(1);
    const clear = avatarLook(withLens(DEFAULT_AVATAR, 'clear'));
    for (const n of mats.filter((m) => m.startsWith('lens_'))) expect(clear(n)?.opacity, n).toBe(CLEAR_OPACITY);
    expect(clear('lens_neon')?.glow).toBe(false);
  });

  it('eyes: the kit brown is left as built; each iris takes its own paint (D157)', () => {
    for (const n of IRIS) {
      expect(mats).toContain(n);
      expect(avatarLook(DEFAULT_AVATAR)(n)).toBeUndefined();
    }
    const look = avatarLook(withEye(withEye(DEFAULT_AVATAR, 'first', { c: '#4A90D0' }), 'other', { c: '#39FF14', fx: 'neon' }));
    expect(look('iris')).toEqual({ color: '#4A90D0', gain: EYE_GAIN });
    expect(look('iris_2')).toMatchObject({ color: '#39FF14', eye: EYE_FX.indexOf('neon') });
    expect(look('iris_2')!.emit).toBeGreaterThan(0);
  });

  it('every open-eyed face has two irises where the shader centres its effects, and the shader draws every effect', () => {
    const dir = new URL('../../assets/models/kit/', import.meta.url);
    const [ex, ey, er] = (JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8')) as { rig: { eye: [number, number, number] } }).rig.eye;
    let seen = 0;
    for (const f of readdirSync(dir).filter((x) => /^face_/.test(x))) {
      const p = readPart(new Uint8Array(readFileSync(new URL(f, dir))));
      const want = /^face_(grin|calm)/.test(f) ? [] : /^face_wink/.test(f) ? ['iris'] : [...IRIS]; // closed eyes have none
      expect(p.materials.map((m) => m.name).filter((n) => n.startsWith('iris')).sort(), f).toEqual(want);
      for (const n of want) {
        const m = p.materials.findIndex((x) => x.name === n);
        const box = [Infinity, -Infinity, Infinity, -Infinity];
        for (let i = 0; i < p.pos.length / 4; i++) {
          if (p.color[i * 4 + 3] !== m) continue;
          const [x, y] = [0, 1].map((k) => (p.pos[i * 4 + k]! / 32767) * p.quant[3] + p.quant[k]!) as [number, number];
          [box[0], box[1], box[2], box[3]] = [Math.min(box[0]!, x), Math.max(box[1]!, x), Math.min(box[2]!, y), Math.max(box[3]!, y)];
        }
        expect(Math.abs((box[0]! + box[1]!) / 2), f).toBeCloseTo(ex, 3);
        expect((box[2]! + box[3]!) / 2, f).toBeCloseTo(ey, 3);
        expect((box[1]! - box[0]!) / 2, f).toBeLessThan(er * 1.05);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(9);
    const shader = readFileSync(new URL('./shader.ts', import.meta.url), 'utf8');
    for (const { fx } of EYE_SPECIALS) if (fx !== 'neon') expect(shader, fx).toContain(`fx == ${EYE_FX.indexOf(fx)})`);
  });

  it('glasses finish paints the frame', () => {
    expect(avatarFinishes(withFinish(DEFAULT_AVATAR, 'glasses', 'gold'))).toEqual({ frame: 'gold' });
  });
});

describe('ride looks', () => {
  const mats = kitMaterials(true);

  it('natural materials keep their look until tinted; accents only when chosen', () => {
    expect(mats).toContain('paint_bun');
    const plain = carLook(DEFAULT_CAR);
    expect(plain('paint')?.color).toBe(DEFAULT_CAR.color);
    expect(plain('paint_bun')).toBeUndefined();
    expect(plain('accent_rim')).toBeUndefined();
    const tinted = carLook(withCarAccent(withCarTint(DEFAULT_CAR, true), '#00FF00'));
    expect(tinted('paint_bun')?.tint).toBeLessThan(1);
    expect(tinted('accent_rim')?.color).toBe('#00FF00');
    expect(tinted('accent')?.color).toBe('#00FF00');
  });

  it('finish covers natural materials only when tinted', () => {
    const car = { ...DEFAULT_CAR, finish: 'gold' as const };
    expect(carFinish(car, 'paint')).toBe('gold');
    expect(carFinish(car, 'paint_wood')).toBeUndefined();
    expect(carFinish(withCarTint(car, true), 'paint_wood')).toBe('gold');
  });
});
