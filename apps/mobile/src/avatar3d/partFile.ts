/**
 * Reads one kit part (tools/blender/kit2 `pack`). The file is a valid GLB, but instead of a general glTF loader this
 * maps typed arrays straight onto the file's bytes: no per-vertex JavaScript, which Hermes (no JIT) is slow at.
 *
 * Vertex layout, 16 bytes: aPos int16×4 (normalized; xyz scaled by `quant`, w = transparency), aNormal int8×4 (w = joint index),
 * aColor uint8×4 (w = material index). Pure: no three.js, no Expo, so it is unit-tested.
 */
export interface PartMaterial {
  name: string;
  /** Linear RGB and opacity. */
  color: [number, number, number, number];
  /** gloss, metal, coat, fuzz (shader.ts). */
  studio: [number, number, number, number];
  /** Skin glow, own light. */
  sss: number;
  emit: number;
}

export interface PartData {
  pos: Int16Array;
  normal: Int8Array;
  color: Uint8Array;
  index: Uint16Array | Uint32Array;
  /** Index count of the opaque range; the rest is glass and lenses. */
  opaque: number;
  /** Offset xyz and scale back to kit units. */
  quant: [number, number, number, number];
  materials: PartMaterial[];
  /** Kit-space bounds: min xyz, max xyz. */
  box: [number, number, number, number, number, number];
}

interface GlbJson {
  bufferViews: { byteOffset?: number; byteLength: number }[];
  extras: { opaque: number; quant: PartData['quant']; box: PartData['box']; materials: { n: string; c: PartMaterial['color']; s: PartMaterial['studio']; g: number; e: number }[]; wide?: boolean };
}

const MAGIC = 0x46546c67;

export function readPart(bytes: Uint8Array): PartData {
  // Typed arrays need aligned offsets: copy only when the native side handed over a shifted view.
  const src = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  if (src.byteLength < 28 || dv.getUint32(0, true) !== MAGIC) throw new Error('not a kit part');
  const len = dv.getUint32(12, true);
  let text = '';
  for (let i = 0; i < len; i += 4096) text += String.fromCharCode(...src.subarray(20 + i, 20 + Math.min(len, i + 4096)));
  const json = JSON.parse(text) as GlbJson;
  const bin = src.byteOffset + 28 + len;
  const at = (i: number): [ArrayBuffer, number, number] => {
    const v = json.bufferViews[i];
    if (!v || bin + (v.byteOffset ?? 0) + v.byteLength > src.byteOffset + src.byteLength) throw new Error('kit part is cut short');
    return [src.buffer as ArrayBuffer, bin + (v.byteOffset ?? 0), v.byteLength];
  };
  const [b0, o0, l0] = at(0);
  const [b1, o1, l1] = at(1);
  const [b2, o2, l2] = at(2);
  const [b3, o3, l3] = at(3);
  const x = json.extras;
  return {
    pos: new Int16Array(b0, o0, l0 / 2),
    normal: new Int8Array(b1, o1, l1),
    color: new Uint8Array(b2, o2, l2),
    index: x.wide ? new Uint32Array(b3, o3, l3 / 4) : new Uint16Array(b3, o3, l3 / 2),
    opaque: x.opaque,
    quant: x.quant,
    box: x.box,
    materials: x.materials.map((m) => ({ name: m.n, color: m.c, studio: m.s, sss: m.g, emit: m.e })),
  };
}
