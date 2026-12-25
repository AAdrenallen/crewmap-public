#!/usr/bin/env node
// Small decisions of tools/ci/ios-sim-run.sh, kept in JS so they are tested without a Mac (tools/test/ios-sim.test.mjs).
//   simctl list devices available -j | node ios-sim-report.mjs device   -> UDID of the iPhone to use
//   node ios-sim-report.mjs errors crewmap-errors.json                  -> prints the log, exit 1 on render/JS errors
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ver = (runtime) => /iOS-(\d+)-(\d+)/.exec(runtime)?.slice(1).map(Number);

/** Newest iOS runtime, then the newest plain iPhone model on it (any iPhone when there is no plain one). */
export function pickDevice(list) {
  const phones = Object.entries(list.devices ?? {}).flatMap(([rt, ds]) => {
    const v = ver(rt);
    if (!v) return [];
    return ds
      .filter((d) => d.isAvailable !== false && d.name.startsWith('iPhone'))
      .map((d) => ({ udid: d.udid, rank: [v[0], v[1], Number(/^iPhone (\d+)$/.exec(d.name)?.[1] ?? 0)] }));
  });
  phones.sort((a, b) => b.rank[0] - a.rank[0] || b.rank[1] - a.rank[1] || b.rank[2] - a.rank[2]);
  return phones[0]?.udid ?? null;
}

/** Kinds that mean a broken screen or a crash. Rejected promises and Mapbox lines can come from the network: shown only. */
const FATAL = new Set(['render', 'fatal', 'js']);

export function judgeErrors(entries) {
  const count = new Map();
  let fatal = false;
  for (const e of entries) {
    if (FATAL.has(e.kind)) fatal = true;
    const line = `${FATAL.has(e.kind) ? 'FAIL' : 'note'} [${e.kind}] (${e.route ?? '-'}) ${e.msg}${FATAL.has(e.kind) && e.stack ? `\n  ${e.stack.replace(/\n/g, '\n  ')}` : ''}`;
    count.set(line, (count.get(line) ?? 0) + 1);
  }
  const lines = [...count].map(([l, n]) => (n > 1 ? `${l} (x${n})` : l));
  return { fatal, text: lines.length ? lines.join('\n') : 'app error log: empty' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'device') {
    const id = pickDevice(JSON.parse(readFileSync(0, 'utf8')));
    if (!id) process.exit(1);
    console.log(id);
  } else {
    const r = judgeErrors(file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []);
    console.log(r.text);
    process.exit(r.fatal ? 1 : 0);
  }
}
