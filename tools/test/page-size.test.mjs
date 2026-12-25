import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadAlign } from '../release/check-page-size.mjs';

test('the ONNX JSI library is built for 16 KB pages', () => {
  assert.match(readFileSync('apps/mobile/plugins/withOrtGradle9Fix.js', 'utf8'), /ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON/);
});

test('loadAlign reads the smallest PT_LOAD alignment', () => {
  const b = Buffer.alloc(64 + 56 * 2);
  b.writeBigUInt64LE(64n, 32);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(2, 56);
  for (const [i, align] of [16384n, 4096n].entries()) {
    b.writeUInt32LE(1, 64 + 56 * i);
    b.writeBigUInt64LE(align, 64 + 56 * i + 48);
  }
  assert.equal(loadAlign(b), 4096);
});
