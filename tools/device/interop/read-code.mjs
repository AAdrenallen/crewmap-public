#!/usr/bin/env node
// Prints the join code shown on the invite screen, from a `maestro hierarchy` dump: node read-code.mjs dump.txt
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Log lines can precede the JSON tree. The code card reads "ABC 234"; null when it is not on screen. */
export function readCode(dump) {
  const start = dump.search(/^\{/m);
  if (start < 0) return null;
  const find = (n) => {
    const a = n.attributes ?? {};
    if (/(^|\/)invite-code$/.test(a['resource-id'] ?? '')) return a.text ?? null;
    for (const c of n.children ?? []) {
      const r = find(c);
      if (r) return r;
    }
    return null;
  };
  const code = (find(JSON.parse(dump.slice(start, dump.lastIndexOf('}') + 1))) ?? '').replace(/\s/g, '');
  return /^[2-9A-HJKMNP-Z]{6}$/.test(code) ? code : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = readCode(readFileSync(process.argv[2], 'utf8'));
  if (!code) process.exit(1);
  console.log(code);
}
