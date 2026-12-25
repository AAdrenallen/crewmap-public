#!/usr/bin/env node
// Fails when an arm64 native library in an APK is not aligned for 16 KB memory pages.
//   node tools/release/check-page-size.mjs <app.apk>
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const PAGE = 16384;

/** Smallest PT_LOAD alignment of a 64-bit little-endian ELF file. */
export function loadAlign(b) {
  const off = Number(b.readBigUInt64LE(32));
  const size = b.readUInt16LE(54);
  let min = Infinity;
  for (let i = 0; i < b.readUInt16LE(56); i++) {
    const p = off + i * size;
    if (b.readUInt32LE(p) === 1) min = Math.min(min, Number(b.readBigUInt64LE(p + 48)));
  }
  return min;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const apk = process.argv[2];
  const unzip = (args) => execFileSync('unzip', [...args], { maxBuffer: 1 << 28 });
  const libs = unzip(['-Z1', apk]).toString().split('\n').map((l) => l.trim()).filter((l) => /^lib\/arm64-v8a\/.+\.so$/.test(l));
  const bad = libs.filter((l) => loadAlign(unzip(['-p', apk, l])) < PAGE);
  if (!libs.length || bad.length) {
    console.error(libs.length ? `check-page-size: not 16 KB aligned:\n${bad.join('\n')}` : 'check-page-size: no arm64 libraries');
    process.exit(1);
  }
  console.log(`check-page-size: ok (${libs.length} libraries)`);
}
