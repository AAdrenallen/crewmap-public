// Renders glare-proof daylight map hazard pins (dark outer rim + white halo ring + vivid fill + outlined white glyph) to PNG @3x.
// Run: node generate.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const W = 96;
const H = 120;
const CX = 48;
const CY = 46;
const R = 38;
const OUTER_RIM = 3.5;
const WHITE_RING = 4.5;
const FILL_R = R - OUTER_RIM - WHITE_RING;
const SS = 4;

const DARK = [11, 15, 23];
const WHITE = [255, 255, 255];

const TYPES = {
  police: ['#1D5EFF', star(5, 0.96, 0.44)],
  speedTrap: ['#6D28D9', gauge],
  camera: ['#6D28D9', camera],
  accident: ['#DC2626', star(8, 1.0, 0.56)],
  hazard: ['#D97706', warning],
  closure: ['#B91C1C', (u, v) => Math.abs(v) < 0.25 && Math.abs(u) < 0.82],
  construction: ['#EA580C', cone],
  jam: ['#991B1B', (u, v) => [-0.62, 0, 0.62].some((c) => (u - c) ** 2 + v * v < 0.09)],
  pothole: ['#7C3A1D', pothole],
};

function star(n, ro, ri) {
  return (u, v) => {
    const a = Math.atan2(u, -v);
    const r = Math.hypot(u, v);
    const seg = (2 * Math.PI) / n;
    const t = Math.abs((((a % seg) + seg) % seg) / seg - 0.5) * 2;
    return r < ri + (ro - ri) * t;
  };
}
function gauge(u, v) {
  const r = Math.hypot(u, v + 0.28);
  const ring = v < 0.34 && r > 0.62 && r < 0.92;
  const needle = v + 0.28 <= 0.08 && Math.abs(u * 0.7 + (v + 0.28) * 0.7) < 0.11 && r < 0.72 && u > -0.12;
  return ring || needle || r < 0.2;
}
function camera(u, v) {
  const body = Math.abs(u) < 0.86 && v > -0.46 && v < 0.62;
  const top = Math.abs(u + 0.25) < 0.32 && v > -0.68 && v <= -0.46;
  const lens = Math.hypot(u, v - 0.08) < 0.32;
  return ((body || top) && !lens) || Math.hypot(u, v - 0.08) < 0.17;
}
function warning(u, v) {
  const tri = v < 0.78 && v > -0.86 && Math.abs(u) < (v + 0.86) * 0.64;
  const bar = Math.abs(u) < 0.11 && v > -0.36 && v < 0.3;
  const dot = Math.hypot(u, v - 0.5) < 0.12;
  return tri && !bar && !dot;
}
function cone(u, v) {
  const body = v < 0.6 && v > -0.86 && Math.abs(u) < 0.14 + (v + 0.86) * 0.38;
  const base = v >= 0.6 && v < 0.84 && Math.abs(u) < 0.86;
  const stripe = (v > -0.3 && v < -0.08) || (v > 0.18 && v < 0.4);
  return (body && !stripe) || base;
}
function pothole(u, v) {
  const e = (u / 0.86) ** 2 + ((v - 0.15) / 0.52) ** 2;
  const crack = Math.abs(u - 0.15 * Math.sin(v * 9)) < 0.09 && v < -0.18 && v > -0.86;
  return (e < 1 && e > 0.44) || e < 0.15 || crack;
}

function hex(c) {
  return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
}
function inPin(x, y, grow) {
  if (Math.hypot(x - CX, y - CY) < R + grow) return true;
  const tipY = CY + R + 22 + grow;
  const dy = tipY - y;
  return y > CY && dy > 0 && Math.abs(x - CX) < dy * 0.55;
}

function glyphHalo(glyph, u, v) {
  const d = 0.085;
  return glyph(u + d, v) || glyph(u - d, v) || glyph(u, v + d) || glyph(u, v - d);
}

function render(colorHex, glyph) {
  const col = hex(colorHex);
  const px = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = x + (sx + 0.5) / SS;
          const fy = y + (sy + 0.5) / SS;
          let c = null;
          let al = 0;
          if (inPin(fx, fy, 0)) {
            const dCenter = Math.hypot(fx - CX, fy - CY);
            const inWhitePin = inPin(fx, fy, -OUTER_RIM);
            const inInnerCircle = dCenter < FILL_R;
            const inInnerTail = fy > CY + FILL_R && inPin(fx, fy, -(OUTER_RIM + WHITE_RING));
            if (!inWhitePin) {
              c = DARK;
            } else if (!inInnerCircle && !inInnerTail) {
              c = WHITE;
            } else if (inInnerTail && dCenter >= FILL_R) {
              c = col;
            } else {
              const u = (fx - CX) / (FILL_R * 0.62);
              const v = (fy - CY) / (FILL_R * 0.62);
              if (glyph(u, v)) c = WHITE;
              else if (glyphHalo(glyph, u, v)) c = DARK;
              else c = col;
            }
            al = 1;
          } else if (inPin(fx - 1, fy - 3, 2)) {
            c = DARK;
            al = 0.28;
          }
          if (c) {
            r += c[0] * al;
            g += c[1] * al;
            b += c[2] * al;
            a += al;
          }
        }
      }
      const n = SS * SS;
      const i = (y * W + x) * 4;
      px[i] = a ? Math.round(r / a) : 0;
      px[i + 1] = a ? Math.round(g / a) : 0;
      px[i + 2] = a ? Math.round(b / a) : 0;
      px[i + 3] = Math.round((a / n) * 255);
    }
  }
  return png(px);
}

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(px) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((W * 4 + 1) * H);
  for (let y = 0; y < H; y++) px.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const out = dirname(fileURLToPath(import.meta.url));
for (const [name, [color, glyph]] of Object.entries(TYPES)) writeFileSync(join(out, `${name}@3x.png`), render(color, glyph));
