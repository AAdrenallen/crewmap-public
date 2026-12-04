#!/usr/bin/env node
// Hands out DECISIONS ids without collisions between parallel agents and worktrees.
//   node tools/decision-id.mjs next                 print the next free id (DECISIONS in the tree + HEAD + reservations)
//   node tools/decision-id.mjs reserve "<title>"    atomically claim it, print e.g. D76
//   node tools/decision-id.mjs list                 show open reservations
//   node tools/decision-id.mjs release D76          drop a reservation you no longer need
//   node tools/decision-id.mjs prune                delete reservations older than 7 days (next/reserve already ignore them)
// Reservations live in <git common dir>/crewmap-decision-ids/, shared by every worktree of this clone, and lapse once
// DECISIONS.md (working tree or HEAD) has that heading. Claim the id BEFORE writing code comments or docs that cite it.
import { readFileSync, mkdirSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const top = git('rev-parse', '--show-toplevel');
const dir =
  process.env.DECISION_IDS_DIR ??
  join(resolve(top, git('rev-parse', '--git-common-dir')), 'crewmap-decision-ids');
mkdirSync(dir, { recursive: true });

const ids = (text) => [...text.matchAll(/^(?:## |\*\*)D(\d+) [—-]/gm)].map((m) => Number(m[1]));
const used = () => {
  const s = new Set(ids(readFileSync(join(top, 'docs/DECISIONS.md'), 'utf8')));
  try {
    for (const i of ids(git('show', 'HEAD:docs/DECISIONS.md'))) s.add(i);
  } catch {
    // no HEAD copy yet
  }
  // Ids already cited in source (an agent that skipped `reserve`) count as taken too.
  try {
    const cited = execFileSync(
      'git',
      ['grep', '--untracked', '-ohE', '\\bD[0-9]{2,3}\\b', '--', 'apps/mobile/src', 'packages'],
      {
        cwd: top,
        encoding: 'utf8',
      },
    );
    for (const m of cited.matchAll(/D(\d+)/g)) s.add(Number(m[1]));
  } catch {
    // no matches
  }
  return s;
};
const STALE_MS = 7 * 86400e3; // older reservations are ignored by next/reserve and deleted by prune
const reserved = () =>
  readdirSync(dir)
    .filter((n) => /^D\d+$/.test(n))
    .map((n) => {
      const info = existsSync(join(dir, n, 'who')) ? readFileSync(join(dir, n, 'who'), 'utf8') : '';
      const t = Date.parse(info.split('\t')[0]);
      const ageMs = Number.isNaN(t) ? 0 : Date.now() - t;
      return { id: Number(n.slice(1)), name: n, info, ageMs, stale: ageMs > STALE_MS };
    });

const [cmd = 'next', arg = ''] = process.argv.slice(2);
const taken = used();
const all = reserved();
const open = all.filter((r) => !taken.has(r.id) && !r.stale);
const max = Math.max(0, ...taken, ...open.map((r) => r.id));

if (cmd === 'next') console.log(`D${max + 1}`);
else if (cmd === 'list')
  for (const r of open) console.log(`D${r.id}\t${(r.ageMs / 86400e3).toFixed(1)}d\t${r.info}`);
else if (cmd === 'prune')
  for (const r of all.filter((x) => x.stale)) {
    rmSync(join(dir, r.name), { recursive: true, force: true });
    console.log(`pruned D${r.id}`);
  }
else if (cmd === 'release') rmSync(join(dir, arg.replace(/^D?/, 'D')), { recursive: true, force: true });
else if (cmd === 'reserve') {
  for (let id = max + 1; id < max + 50; id++) {
    try {
      mkdirSync(join(dir, `D${id}`)); // atomic: fails if another agent got there first
    } catch {
      continue;
    }
    writeFileSync(
      join(dir, `D${id}`, 'who'),
      `${new Date().toISOString()}\t${process.env.DEVICE_LOCK_OWNER ?? process.env.USERNAME ?? process.env.USER ?? '?'}\t${arg}`,
    );
    console.log(`D${id}`);
    process.exit(0);
  }
  console.error('decision-id: could not reserve an id');
  process.exit(1);
} else {
  console.error('usage: decision-id.mjs next | reserve "<title>" | list | release Dnn | prune');
  process.exit(2);
}
