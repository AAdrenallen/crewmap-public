import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readPart } from './partFile';

const dir = new URL('../../assets/models/kit/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.glb'));

describe('kit part files', () => {
  it('every part reads back whole, with indices, materials and joints in range', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const p = readPart(new Uint8Array(readFileSync(new URL(f, dir))));
      const verts = p.pos.length / 4;
      expect(p.normal.length / 4, f).toBe(verts);
      expect(p.color.length / 4, f).toBe(verts);
      expect(p.index.length % 3, f).toBe(0);
      expect(p.opaque, f).toBeLessThanOrEqual(p.index.length);
      let top = 0;
      for (const i of p.index) if (i > top) top = i;
      expect(top, f).toBeLessThan(verts);
      expect(p.materials.length, f).toBeLessThanOrEqual(28); // shader.ts MAX_MATERIALS
      for (let i = 3; i < p.color.length; i += 4) if (p.color[i]! >= p.materials.length || p.normal[i]! < 0 || p.normal[i]! > 6) throw new Error(`${f}: vertex ${i >> 2} has a bad material or joint`);
    }
  });
  it('reads a shifted view and rejects damaged files', () => {
    const raw = readFileSync(new URL(files[0]!, dir));
    const shifted = new Uint8Array(raw.length + 1);
    shifted.set(raw, 1);
    expect(readPart(shifted.subarray(1)).index.length).toBeGreaterThan(0);
    expect(() => readPart(new Uint8Array(raw.subarray(0, raw.length - 64)))).toThrow();
    expect(() => readPart(new Uint8Array(40))).toThrow();
  });
  it('file names stay distinct as Android resource names', () => {
    const names = files.map((f) => f.slice(0, -4).toLowerCase().replace(/[^a-z0-9_]/g, ''));
    expect(new Set(names).size).toBe(names.length);
  });
});
