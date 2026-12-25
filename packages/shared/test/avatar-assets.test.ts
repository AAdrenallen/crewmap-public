import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AVATAR_PARTS, CAR_COLORS, CARS, DEFAULT_AVATAR, DEFAULT_CAR, HAIR_MORE, hairOf, hairStyles, headingFrame, normalizeAvatar, normalizeCar, randomAvatar, withHair } from '../src/avatar';
import { en } from '../src/i18n/en';

interface Ride {
  scale: number;
  seat: [number, number, number];
  rider: number;
  pose: Record<'legL' | 'legR' | 'armL' | 'armR', [number, number]> & { lean: number; yaw: number };
  room?: [number, number, number, number];
}

const manifest = JSON.parse(readFileSync(new URL('../../../apps/mobile/assets/models/kit/manifest.json', import.meta.url), 'utf8')) as {
  avatar: Record<string, string[]>;
  fits: Record<string, Record<string, string>>;
  rides: Record<string, Ride>;
};
/** Written next to the kit by tools/blender/kit2 (pack.py), not bundled: sizes, materials and fit checks. */
const report = JSON.parse(readFileSync(new URL('../../../tools/blender/kit2/report.json', import.meta.url), 'utf8')) as {
  parts: Record<string, { tris: number; verts: number; bytes: number; materials: string[] }>;
  rides: Record<string, { gap: number; head: number; parts: { n: string; min: number[]; max: number[] }[] }>;
};
const kitFiles = readdirSync(new URL('../../../apps/mobile/assets/models/kit/', import.meta.url)).filter((f) => f.endsWith('.glb'));

describe('F8a Blender pipeline output matches the app', () => {
  it('every avatar part id in the config exists in the kit', () => {
    for (const key of ['body', 'hair', 'face', 'top', 'bottom', 'shoes', 'hat', 'glasses', 'accessory'] as const) {
      expect(manifest.avatar[key]!.sort()).toEqual([...(key === 'hair' ? hairStyles() : AVATAR_PARTS[key])].sort());
    }
  });
  it('every body has a fitted file for every cut-to-fit part, and the report matches the shipped files', () => {
    for (const [part, fit] of Object.entries(manifest.fits)) for (const b of AVATAR_PARTS.body) expect(kitFiles, `${part} on ${b}`).toContain(`${fit[b]}.glb`);
    expect(kitFiles.map((f) => f.slice(0, -4)).sort()).toEqual(Object.keys(report.parts).sort());
    for (const f of kitFiles) expect(statSync(new URL(`../../../apps/mobile/assets/models/kit/${f}`, import.meta.url)).size, f).toBe(report.parts[f.slice(0, -4)]!.bytes);
  });
  it('≥ 8 rides incl. something silly; within the OnePlus 8 envelope (D150)', () => {
    expect(Object.keys(manifest.rides).sort()).toEqual([...CARS].sort());
    expect(CARS).toContain('hotdog');
    // Measured there: 2.3M triangles bake in under 35 ms of GPU time, so triangles are cheap; what costs is files,
    // bytes read and vertices uploaded per character. Heaviest variant of every slot at once:
    const slots: Record<string, number> = {};
    for (const [k, p] of Object.entries(report.parts)) {
      const slot = k.split('_')[0]!;
      slots[slot] = Math.max(slots[slot] ?? 0, p.bytes);
      expect(p.tris, k).toBeLessThanOrEqual(slot === 'car' ? 40_000 : 24_000);
      expect(p.verts, k).toBeLessThan(65_536); // 16-bit indices
    }
    const { car, ...worn } = slots;
    expect(car).toBeLessThanOrEqual(700_000);
    expect(Object.values(worn).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2_000_000);
  });
  it('every ride has a seat, sane scales and a full rider pose', () => {
    expect(Object.keys(manifest.rides).sort()).toEqual([...CARS].sort());
    for (const r of Object.values(manifest.rides)) {
      expect(r.seat).toHaveLength(3);
      expect(r.scale).toBeGreaterThan(0);
      // the rider never outgrows the walking avatar and stays recognisable at map size
      expect(r.rider).toBeGreaterThan(0.25);
      expect(r.rider).toBeLessThanOrEqual(1);
      for (const limb of ['legL', 'legR', 'armL', 'armR'] as const) {
        expect(r.pose[limb]).toHaveLength(2);
        for (const a of r.pose[limb]) expect(Math.abs(a)).toBeLessThanOrEqual(Math.PI);
      }
      expect(Number.isFinite(r.pose.lean) && Number.isFinite(r.pose.yaw)).toBe(true);
    }
  });
  it('every avatar part has a name', () => {
    for (const key of ['body', 'hair', 'face', 'top', 'bottom', 'shoes', 'hat', 'glasses', 'accessory'] as const) {
      for (const id of key === 'hair' ? hairStyles() : AVATAR_PARTS[key]) expect(en).toHaveProperty([`part.${key}.${id}`]);
    }
  });
  it('has the wardrobe the editor promises', () => {
    expect(AVATAR_PARTS.hair.length).toBeGreaterThanOrEqual(20);
    expect(AVATAR_PARTS.hat.length).toBeGreaterThanOrEqual(16);
    expect(AVATAR_PARTS.glasses.length).toBeGreaterThanOrEqual(16);
    expect(AVATAR_PARTS.accessory.length).toBeGreaterThanOrEqual(20);
    // part ids are matched by name prefix (`hair_<id>_...`): no underscores
    for (const ids of Object.values(AVATAR_PARTS)) for (const id of ids) expect(id).not.toContain('_');
  });
  it('every ride has a name', () => {
    for (const m of CARS) expect(en).toHaveProperty(`vehicle.${m}`);
  });
  it('maps headings to 16 sprite frames relative to map bearing', () => {
    expect(headingFrame(0)).toBe(0);
    expect(headingFrame(90)).toBe(4);
    expect(headingFrame(90, 90)).toBe(0);
    expect(headingFrame(359)).toBe(0);
    expect(headingFrame(null)).toBe(0);
  });
});

describe('normalizeCar (rides from peers on other versions)', () => {
  it('keeps a known ride', () => {
    expect(normalizeCar({ model: 'rocket', color: CAR_COLORS[0] })).toEqual({ model: 'rocket', color: CAR_COLORS[0] });
  });
  it('falls back on missing or garbage values', () => {
    for (const v of [undefined, null, 42, 'hotdog', [], {}]) expect(normalizeCar(v)).toEqual(DEFAULT_CAR);
  });
  it('replaces an unknown model but keeps a valid colour', () => {
    expect(normalizeCar({ model: 'hovercraft', color: '#43A047' })).toEqual({ model: DEFAULT_CAR.model, color: '#43A047' });
  });
  it('replaces a bad colour but keeps the model', () => {
    expect(normalizeCar({ model: 'skateboard', color: 'red' })).toEqual({ model: 'skateboard', color: DEFAULT_CAR.color });
  });
  it('drops unknown fields', () => {
    expect(normalizeCar({ model: 'van', color: '#212121', extra: 1 })).toEqual({ model: 'van', color: '#212121' });
  });
});

describe('riders fit their rides (checks written by the asset build)', () => {
  it('closed vehicles leave room for hats: no roof straight above, and never less than the bare head', () => {
    // half sizes round the skull: side, front, back, up (kit.ts squeezes hats and big hair into them)
    for (const [model, r] of Object.entries(manifest.rides)) {
      if (!r.room) continue;
      [0.165, 0.205, 0.185, 0.25].forEach((min, i) => expect(r.room![i], `${model}: room ${i}`).toBeGreaterThan(min));
    }
  });
  it('the skull never touches the vehicle', () => {
    for (const [model, r] of Object.entries(report.rides)) expect(r.head, `${model}: nearest solid part, in skull radii`).toBeGreaterThan(1);
  });
  it('hands and feet reach the controls', () => {
    // vehicle units; a hand is about 0.1 units across on the cars and 0.05 on the small rides
    for (const [model, r] of Object.entries(report.rides)) expect(r.gap, model).toBeLessThan(0.02);
  });
  it('every wheel is attached to the body (part boxes touch, transitively)', () => {
    const tol = 0.006;
    for (const [model, g] of Object.entries(report.rides)) {
      const touch = (a: (typeof g.parts)[0], b: (typeof g.parts)[0]) => [0, 1, 2].every((i) => a.min[i]! - tol <= b.max[i]! && b.min[i]! - tol <= a.max[i]!);
      const vol = (p: (typeof g.parts)[0]) => p.max.reduce((s, v, i) => s * (v - p.min[i]!), 1);
      const start = g.parts.reduce((a, b) => (vol(b) > vol(a) ? b : a));
      const seen = new Set([start]);
      const queue = [start];
      while (queue.length) {
        const a = queue.pop()!;
        for (const b of g.parts) {
          if (seen.has(b) || !touch(a, b)) continue;
          seen.add(b);
          queue.push(b);
        }
      }
      const loose = g.parts.filter((p) => !seen.has(p)).map((p) => p.n);
      expect(loose.filter((n) => n.includes('tyre')), `${model}: floating wheels`).toEqual([]);
      expect(loose, `${model}: floating parts`).toEqual([]);
    }
  });
});

describe('normalizeAvatar (looks from peers on other versions)', () => {
  it('keeps an older look that predates the shoe/hat/glasses/extra colours', () => {
    const old = { body: 'broad', skin: '#5E3A26', hair: 'afro', hairColor: '#1F1A17', face: 'grin', top: 'tank', topColor: '#FF6B6B', bottom: 'cargo', bottomColor: '#1F2937', shoes: 'boots', hat: 'cap', glasses: 'shades', accessory: 'cape' };
    const n = normalizeAvatar(old);
    expect(n).toMatchObject(old);
    expect(n.shoeColor).toBe(DEFAULT_AVATAR.shoeColor);
    expect(n.extraColor).toBe(DEFAULT_AVATAR.extraColor);
  });
  it('maps part ids this build does not know to the default, field by field', () => {
    const n = normalizeAvatar({ ...DEFAULT_AVATAR, hair: 'hologram', hat: 'wizard' });
    expect(n.hair).toBe(DEFAULT_AVATAR.hair);
    expect(n.hat).toBe('wizard');
  });
});

describe('later hair styles (hairStyle + closest original cut for older builds)', () => {
  it('a later style stores its closest original cut in `hair`, which older builds read', () => {
    const cfg = withHair(DEFAULT_AVATAR, 'messyBun');
    expect(cfg.hair).toBe('bun');
    expect(cfg.hairStyle).toBe('messyBun');
    expect(hairOf(cfg)).toBe('messyBun');
    for (const [id, base] of Object.entries(HAIR_MORE)) expect(AVATAR_PARTS.hair as readonly string[], id).toContain(base);
  });

  it('round-trips through normalizeAvatar, and an original style clears it', () => {
    const cfg = withHair(DEFAULT_AVATAR, 'curtainBangs');
    expect(hairOf(normalizeAvatar(JSON.parse(JSON.stringify(cfg))))).toBe('curtainBangs');
    const back = withHair(cfg, 'afro');
    expect(back.hairStyle).toBeUndefined();
    expect(hairOf(back)).toBe('afro');
  });

  it('drops a stale or unknown hairStyle', () => {
    expect(normalizeAvatar({ ...DEFAULT_AVATAR, hair: 'afro', hairStyle: 'messyBun' }).hairStyle).toBeUndefined();
    expect(normalizeAvatar({ ...DEFAULT_AVATAR, hair: 'bun', hairStyle: 'hologram' }).hairStyle).toBeUndefined();
    expect(withHair(DEFAULT_AVATAR, 'hologram')).toBe(DEFAULT_AVATAR);
  });

  it('randomAvatar includes HAIR_MORE cuts with valid wire fallback', () => {
    const all = hairStyles();
    const moreIdx = all.indexOf('messyBun');
    expect(moreIdx).toBeGreaterThanOrEqual(AVATAR_PARTS.hair.length);
    let call = 0;
    const cfg = randomAvatar(() => (call++ === 0 ? moreIdx / all.length : 0.1));
    expect(cfg.hairStyle).toBe('messyBun');
    expect(cfg.hair).toBe(HAIR_MORE.messyBun);
    expect(hairOf(normalizeAvatar(cfg))).toBe('messyBun');
  });
});
