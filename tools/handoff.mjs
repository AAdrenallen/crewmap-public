#!/usr/bin/env node
// Prints (never writes) a "## Status YYYY-MM-DD (handoff)" skeleton with the machine state, so handoffs and memory
// notes stop copying it by hand. Append it to the END of docs/PROGRESS.md and add prose (open items, owner prefs).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) {
    return (e.stdout ?? '').toString().trim() || '?';
  }
};
const node = (...a) => run(process.execPath, a);
const today = new Date().toISOString().slice(0, 10);
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' })
  .split(/\r?\n/)
  .filter(Boolean);
const ledger = (() => {
  try {
    return (readFileSync('docs/UNVERIFIED.md', 'utf8').match(/^- \[ \] /gm) ?? []).length;
  } catch {
    return '?';
  }
})();
const openTasks = (() => {
  try {
    const t = readFileSync('docs/LEARNINGS-TASKS.md', 'utf8');
    return [...t.matchAll(/^\| (\d+) \| \*\*not done\*\*/gm)].map((m) => m[1]).join(', ') || 'none';
  } catch {
    return '?';
  }
})();
const reservations = node('tools/decision-id.mjs', 'list');

const out = [
  `## Status ${today} (handoff)`,
  `- HEAD ${run('git', ['rev-parse', '--short', 'HEAD'])} on ${run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])}, ${run('git', ['rev-list', '--count', '@{u}..HEAD'])} unpushed.`,
  `- Dirty paths (${dirty.length}): ${dirty.map((l) => l.slice(3)).join(', ') || 'none'}.`,
  `- android/ prebuilt for: ${run('bash', ['tools/android-variant.sh'])}.`,
  `- Open ledger items (docs/UNVERIFIED.md): ${ledger}.`,
  `- Next gap: ${node('tools/next-gap.mjs').split(/\r?\n/).join(' ')}`,
  `- Open LEARNINGS-TASKS (status table): ${openTasks}.`,
  `- Open DECISIONS id reservations: ${reservations ? reservations.split(/\r?\n/).join('; ') : 'none'}.`,
  '',
];
console.log(out.join('\n'));
