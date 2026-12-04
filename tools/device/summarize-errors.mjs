#!/usr/bin/env node
// Prints each distinct error in .cache/test-errors.txt once (deduped, truncated) so every dev LogBox popup a run
// raised is visible in run-maestro's short report. Lines are CMERRLOG {json} entries from the app's error log or raw
// logcat lines; the same message from both sources counts once.
//   node summarize-errors.mjs <test-errors.txt> [maxLen]
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** { kind, msg } for one collected line. */
export function parseLine(line) {
  const i = line.indexOf('CMERRLOG {');
  if (i >= 0) {
    try {
      const e = JSON.parse(line.slice(i + 'CMERRLOG '.length));
      return { kind: String(e.kind ?? 'app'), msg: String(e.msg ?? '') };
    } catch {
      // Truncated JSON: fall through to the raw form.
    }
  }
  const m = /^([A-Z])\/([^(]*)\(\s*\d+\):\s?(.*)$/.exec(line);
  return m ? { kind: `${m[1]}/${m[2].trim()}`, msg: m[3] } : { kind: 'log', msg: line };
}

/** Dedup key: first line, ids/numbers folded so repeats with different values merge. */
export function keyOf(msg) {
  return msg.split(/\\n|\n/)[0].replace(/0x[0-9a-f]+|\d+/gi, '#').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Distinct errors in first-seen order: [{ kind, msg, n }]. */
export function summarize(lines) {
  const seen = new Map();
  for (const l of lines) {
    if (!l.trim()) continue;
    const p = parseLine(l.trim());
    const k = keyOf(p.msg);
    const prev = seen.get(k);
    if (prev) prev.n++;
    else seen.set(k, { ...p, n: 1 });
  }
  return [...seen.values()];
}

export function format(list, maxLen = 160) {
  return list.map(({ kind, msg, n }) => {
    const one = msg.split(/\\n|\n/)[0].replace(/\s+/g, ' ').trim();
    const cut = one.length > maxLen ? `${one.slice(0, maxLen - 1)}…` : one;
    return `  ${n > 1 ? `[x${n}] ` : ''}${kind}: ${cut}`;
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const f = process.argv[2];
  if (!f || !existsSync(f)) process.exit(0);
  const list = summarize(readFileSync(f, 'utf8').split('\n'));
  console.log(`run-maestro: ${list.length} distinct error(s):`);
  for (const l of format(list, Number(process.argv[3] ?? 160))) console.log(l);
}
