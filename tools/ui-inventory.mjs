#!/usr/bin/env node
// docs/UI-INVENTORY.md proof (D152): every row's anchor (a testID or a fixed part of one) must exist in the file it
// names. Fails (exit 1) with one line per missing anchor, so a redesign cannot drop a listed feature unnoticed.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function parseRows(md) {
  const rows = [];
  for (const line of md.split(/\r?\n/)) {
    const c = line.split('|').map((x) => x.trim());
    // | feature | before | after | `anchor` | file |
    if (c.length !== 7 || !/^`.+`$/.test(c[4])) continue;
    rows.push({ feature: c[1], after: c[3], anchor: c[4].slice(1, -1), file: c[5] });
  }
  return rows;
}

export function missing(rows, read) {
  return rows.filter((r) => {
    const src = read(r.file);
    return src === null || !r.after || !src.includes(r.anchor);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const rows = parseRows(readFileSync(join(root, 'docs/UI-INVENTORY.md'), 'utf8'));
  const bad = missing(rows, (f) => {
    const p = join(root, 'apps/mobile/src', f);
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  });
  for (const r of bad) console.log(`ui-inventory: "${r.feature}" → ${r.anchor} not in ${r.file}`);
  console.log(`ui-inventory: ${rows.length} rows, ${bad.length} missing`);
  process.exit(bad.length || !rows.length ? 1 : 0);
}
