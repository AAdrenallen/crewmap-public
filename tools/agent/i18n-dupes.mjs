#!/usr/bin/env node
// Exit 1 when an i18n file (path matching /i18n/xx.ts) has the same key twice in one object literal, e.g. after a
// union merge of two agents that set one key differently. Other paths are ignored.
//   node tools/agent/i18n-dupes.mjs <files...>
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Keys that occur more than once at the same nesting depth (flat files: depth 1). */
export function duplicateKeys(text) {
  const stack = [new Set()]; // one key set per open object literal
  const dupes = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/.exec(line);
    if (m && stack.length > 1) {
      const k = m[1] ?? m[2] ?? m[3];
      const top = stack.at(-1);
      if (top.has(k)) dupes.push(k);
      else top.add(k);
    }
    const code = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|\/\/.*$/g, '');
    for (const ch of code) {
      if (ch === '{') stack.push(new Set());
      else if (ch === '}' && stack.length > 1) stack.pop();
    }
  }
  return dupes;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let bad = 0;
  for (const f of process.argv.slice(2)) {
    if (!/(^|\/)i18n\/[a-z]{2}\.ts$/.test(f) || !existsSync(f)) continue;
    const d = duplicateKeys(readFileSync(f, 'utf8'));
    if (d.length) {
      bad++;
      console.log(`i18n-dupes: ${f}: ${d.join(', ')}`);
    }
  }
  process.exit(bad ? 1 : 0);
}
