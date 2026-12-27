import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ASSETS_DIR = join(import.meta.dirname, '..', '..', 'apps', 'mobile', 'assets');
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const LAUNCHER_PNGS = [
  'icon.png',
  'splash-icon.png',
  'android-icon-foreground.png',
  'android-icon-background.png',
  'android-icon-monochrome.png',
];

function walkPngs(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkPngs(full, out);
    else if (entry.name.toLowerCase().endsWith('.png')) out.push(full);
  }
  return out;
}

function readPngHeader(filePath) {
  const buf = readFileSync(filePath);
  assert.ok(buf.length >= 26, `${filePath}: truncated PNG`);
  assert.ok(buf.subarray(0, 8).equals(PNG_SIG), `${filePath}: invalid PNG signature`);
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `${filePath}: missing IHDR chunk`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
  };
}

test('all mobile PNG assets are 8-bit RGBA (never indexed-palette colorType 3)', () => {
  const pngs = walkPngs(ASSETS_DIR);
  assert.ok(pngs.length > 0, 'expected PNG assets in apps/mobile/assets');
  for (const p of pngs) {
    const h = readPngHeader(p);
    assert.equal(h.bitDepth, 8, `${p}: expected 8-bit depth, got ${h.bitDepth}`);
    assert.equal(
      h.colorType,
      6,
      `${p}: expected RGBA colorType 6, got ${h.colorType} (do not use sharp palette:true)`,
    );
  }
});

test('launcher and splash icons are 1024x1024 RGBA', () => {
  for (const name of LAUNCHER_PNGS) {
    const p = join(ASSETS_DIR, name);
    const h = readPngHeader(p);
    assert.equal(h.width, 1024, `${name}: expected width 1024, got ${h.width}`);
    assert.equal(h.height, 1024, `${name}: expected height 1024, got ${h.height}`);
    assert.equal(h.colorType, 6, `${name}: expected RGBA colorType 6, got ${h.colorType}`);
  }
});
