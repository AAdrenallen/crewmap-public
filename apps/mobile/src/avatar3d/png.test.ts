import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePng } from './png';

// RGBA sha256 of each embedded texture as decoded by Pillow (reference decoder); together they use all 5 PNG filters.
const PIL_RGBA_SHA256: Record<string, string> = {
  top_knit: '8f69b89f5afb67aa865b8db53399e326866380ae18d98596320780fe62dd6a4c',
  knit_jersey: 'e2faaecdbaace3ee296ea537c982125346a8ef69032ce29382775f3b29da2dcd',
  denim_twill: '777e627d8542d61ac6fa77cab2d5d8541732166808703ce846f22e2564ac23b6',
  chino_twill: '30a9dd4e77a11f1ce4b5410ff70ebec0b33777806c932d028614a543442786aa',
  ripstop: '249fd2d2d82f155a4ec125b3f843b0dd025f1b19a5a1e944e3b3e12b0bab7fa6',
  tartan: '35795581ebcd35a955157b51c12c5e8528ba9a5ac895b35ed967d04d6b2e8825',
};

describe('decodePng', () => {
  it('decodes every fabric texture in avatar.glb exactly like a reference decoder', () => {
    const b = readFileSync(new URL('../../assets/models/avatar.glb', import.meta.url));
    const jsonLen = b.readUInt32LE(12);
    const j = JSON.parse(b.subarray(20, 20 + jsonLen).toString('utf8')) as {
      images: { name: string; bufferView: number }[];
      bufferViews: { byteOffset?: number; byteLength: number }[];
    };
    const bin = 20 + jsonLen + 8;
    expect(j.images.map((i) => i.name).sort()).toEqual(Object.keys(PIL_RGBA_SHA256).sort());
    for (const im of j.images) {
      const bv = j.bufferViews[im.bufferView]!;
      const png = decodePng(new Uint8Array(b.subarray(bin + (bv.byteOffset ?? 0), bin + (bv.byteOffset ?? 0) + bv.byteLength)));
      expect(png, im.name).not.toBeNull();
      expect(png!.data.length).toBe(png!.width * png!.height * 4);
      expect(createHash('sha256').update(png!.data).digest('hex'), im.name).toBe(PIL_RGBA_SHA256[im.name]);
    }
  });

  it('rejects non-PNG bytes', () => {
    expect(decodePng(new Uint8Array(64))).toBeNull();
  });
});
