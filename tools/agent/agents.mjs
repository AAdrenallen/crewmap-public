#!/usr/bin/env node
// The lead's subagent registry and prompt generator (docs/IMPROVEMENT-LOOP.md "Agent mechanisms").
//   start <id> --task "<feature>" [--type feature|fix|tooling|docs|device] [--model sonnet] [--effort low]
//         [--decision D97 | --reserve "<title>"] [--owns a,b] [--worktree]
//         registers the agent and prints its prompt preamble (definition of done, commit rule, other agents' files,
//         current lessons, the most common first-pass failures). Paste it above the task text.
//   prompt <id>             print the preamble again
//   check <id>              run done-check for its decision and record the result (first result = first pass)
//   resend <id> [reason]    record a re-send that done-check did not catch
//   end <id>                close it (agents also lapse after OPEN_HOURS)
//   active                  open agents, their mode and owned files
//   stats                   first-pass rate and re-sends per type/model/effort
//   suggest [--type feature] cheapest model/effort with >= 80 % first pass over >= 3 agents
//   guard [--agent <id>] -- <paths>   exit 1 when committing these paths could sweep another open agent's hunks
//         (used by tools/commit-own.sh)
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { agents, readEvents, record, stats, suggest, HOT } from './ledger.mjs';

const repo = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const readDoc = (p) => (existsSync(join(repo, p)) ? readFileSync(join(repo, p), 'utf8') : '');

/** The lesson cell of each "| Ln | **...** ... | evidence |" row in docs/LEARNINGS.md, markdown bold removed. */
export function lessons(text) {
  return [...text.matchAll(/^\| (L\d+) \| (\*\*[^|]+?)\s*\|/gm)].map((m) => `${m[1]}: ${m[2].replace(/\*\*/g, '').trim()}`);
}

/** Failed checks that most often sank a first pass, newest `window` agents. */
export function commonFailures(list, window = 20) {
  const counts = new Map();
  const recent = list.filter((a) => a.checks.length).slice(-window);
  for (const a of recent) {
    const first = a.checks[0];
    if (first.result === 'pass') continue;
    for (const c of first.detail.split(',').filter(Boolean)) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts.entries()].sort((x, y) => y[1] - x[1]);
}

const HINT = {
  wired: 'the app imported none of the new shared exports: wire UI, strings and the trigger before reporting',
  i18n: 'a t() key was missing in en, fr or ru',
  test: 'shared logic had no test',
  decision: 'the DECISIONS entry was missing (reserve the id, then write the entry)',
  progress: 'PROGRESS.md had no section for the id',
  code: 'no source file cited the id',
};

export function preamble(a, { all = [], lessonText = readDoc('docs/LEARNINGS.md'), fixes = readDoc('tools/device/known-fixes.tsv') } = {}) {
  const others = all.filter((o) => o.open && o.id !== a.id);
  const d = a.decision ?? 'Dnn';
  const L = [];
  L.push(`## Agent ${a.id}: ${a.task ?? ''}`.trim());
  L.push(`Model ${a.model ?? '?'} / effort ${a.effort ?? '?'}; type ${a.type}. Run \`source tools/env.sh\` first.`);
  if (a.mode === 'worktree')
    L.push('Fresh worktree: run `pnpm i --frozen-lockfile --prefer-offline` once (about 7 s) before any test or verify; env.sh and the privacy hook use the main checkout\'s .tools/ and .secrets/.');
  if (a.type === 'feature' || a.type === 'fix') {
    L.push('', '### Definition of done (a script checks it; saying so is not enough)');
    L.push('- Wired end-to-end in the app: UI, strings (en/fr/ru), the trigger that makes it happen. A tested logic layer alone is not done.');
    L.push(`- \`node tools/done-check.mjs ${d} -- <your paths>\` prints \`done-check ${d}: pass\`. Paste that line in your report.`);
    L.push(`- ${d} has its DECISIONS entry before any code cites it; PROGRESS.md section with "Unverified on a phone:" bullets, then \`node tools/unverified.mjs\`; one PRODUCT-GAPS re-rank line; \`node tools/check-docs.mjs\` ok.`);
    L.push('- `pnpm verify` green.');
  }
  L.push('', '### Commit');
  if (a.mode === 'worktree')
    L.push('- You are in your own git worktree: commit there with `bash tools/commit-own.sh -m "...\\n\\nVerified: ..." -- <paths>`. The lead lands your branch with `bash tools/agent/land.sh <branch>` (union merge for i18n/PROGRESS/DECISIONS).');
  else {
    L.push(`- Shared checkout: \`CREWMAP_AGENT=${a.id} bash tools/commit-own.sh -m "...\\n\\nVerified: ..." -- <paths>\`. It refuses shared hot files (i18n, store.ts, companions.ts, engine.ts, PROGRESS/DECISIONS/UNVERIFIED/PRODUCT-GAPS) while other agents are open: leave those edits uncommitted and list them in your report; the lead commits them.`);
  }
  L.push('- Device work (adb, Maestro, Metro) only if this task says so, and only in the main checkout.');
  if (others.length) {
    L.push('', '### Other running agents (do not edit their files)');
    for (const o of others) L.push(`- ${o.id} (${o.decision ?? o.type}, ${o.mode}): ${o.owns.length ? o.owns.join(', ') : 'files not declared'}`);
  }
  const fails = commonFailures(all);
  if (fails.length) {
    L.push('', '### Most common first-pass failures of recent agents (check these before reporting)');
    for (const [c, n] of fails.slice(0, 3)) L.push(`- ${c} (${n}x): ${HINT[c] ?? c}`);
  }
  const ls = lessons(lessonText);
  if (ls.length) {
    L.push('', '### Lessons (docs/LEARNINGS.md)');
    for (const l of ls) L.push(`- ${l}`);
  }
  if (a.type === 'device' && fixes.trim()) {
    L.push('', '### Known device failure signatures (tools/device/known-fixes.tsv)');
    for (const line of fixes.split(/\r?\n/).filter((l) => l && !l.startsWith('#'))) {
      const [sig, , fix] = line.split('\t');
      if (sig && fix) L.push(`- ${sig}: ${fix}`);
    }
  }
  L.push('', '### When a command or build fails (error protocol)');
  L.push('- Look the error up first: the Recurring errors section of docs/LEARNINGS.md and tools/device/known-fixes.tsv. Apply the recorded fix before debugging from scratch.');
  L.push('- If you have no recorded knowledge of it: diagnose the cause, fix it in a script where you can, and add a LEARNINGS row plus a known-fixes line in the same commit, so the next agent does not rediscover it.');
  L.push('', `### Report (short): the done-check line, commit sha(s), Verified:/Unverified: lines, files left uncommitted.`);
  return L.join('\n');
}

/** Problems with committing `paths` as agent `self` (null: the lead or an unregistered committer). */
export function guard(list, self, paths, { linkedWorktree = false } = {}) {
  if (linkedWorktree) return []; // a worktree's files are its own
  const others = list.filter((o) => o.open && o.id !== self && o.mode !== 'worktree');
  const out = [];
  for (const p of paths) {
    const owner = others.find((o) => o.owns.includes(p));
    if (owner) out.push(`${p} is declared by open agent ${owner.id}; leave it to them or the lead`);
    else if (self && HOT.test(p) && others.length)
      out.push(`${p} is a shared hot file and ${others.length} other agent(s) are open (${others.map((o) => o.id).join(', ')}): leave it uncommitted for the lead, or work in a worktree`);
  }
  return out;
}

function main(argv) {
  const [cmd, id, ...rest] = argv;
  const dd = argv.indexOf('--');
  const opts = dd >= 0 ? argv.slice(0, dd) : argv;
  const opt = (k) => (opts.includes(k) ? opts[opts.indexOf(k) + 1] : undefined);
  const list = () => agents(readEvents());
  const find = (x) => list().find((a) => a.id === x);
  switch (cmd) {
    case 'start': {
      if (!id || id.startsWith('--')) return usage();
      let decision = opt('--decision');
      if (opt('--reserve'))
        decision = execFileSync(process.execPath, [join(repo, 'tools/decision-id.mjs'), 'reserve', opt('--reserve')], { encoding: 'utf8' }).trim().match(/D\d+/)?.[0];
      record({
        event: 'start', agent: id, task: opt('--task') ?? '', type: opt('--type') ?? 'feature', model: opt('--model') ?? '?', effort: opt('--effort') ?? '?',
        decision, owns: (opt('--owns') ?? '').split(',').filter(Boolean), mode: opts.includes('--worktree') ? 'worktree' : 'shared',
      });
      const s = suggest(stats(list()), opt('--type') ?? 'feature');
      if (s && `${opt('--model')}/${opt('--effort')}` !== s.config)
        console.error(`agents: note: ${s.config} reaches ${(100 * s.rate).toFixed(0)}% first pass on ${s.n} ${s.type} agents (cheapest that clears 80%)`);
      console.log(preamble(find(id), { all: list() }));
      return 0;
    }
    case 'prompt': {
      const a = find(id);
      if (!a) return console.error(`agents: no agent ${id}`), 1;
      console.log(preamble(a, { all: list() }));
      return 0;
    }
    case 'check': {
      const a = find(id);
      if (!a?.decision) return console.error(`agents: ${id} has no decision id; run done-check by hand`), 1;
      // L7: a worktree agent is judged after it lands; checking before land.sh records a landing conflict as a
      // first-pass failure. Landed = its DECISIONS entry is on the main checkout's HEAD.
      if (a.mode === 'worktree') {
        const d = spawnSync('git', ['show', 'HEAD:docs/DECISIONS.md'], { cwd: repo, encoding: 'utf8' });
        if (!new RegExp(`\\b${a.decision}\\b`).test(d.stdout ?? '')) {
          return console.error(`agents: ${id} (${a.decision}) is not on HEAD yet; land it with tools/agent/land.sh first`), 1;
        }
      }
      const r =spawnSync(process.execPath, [join(repo, 'tools/done-check.mjs'), a.decision, '--agent', id, ...(dd >= 0 ? argv.slice(dd) : [])], { stdio: 'inherit' });
      return r.status ?? 1;
    }
    case 'resend':
      record({ event: 'resend', agent: id, reason: rest.join(' ') });
      return 0;
    case 'end':
      record({ event: 'end', agent: id });
      return 0;
    case 'active':
      for (const a of list().filter((x) => x.open)) console.log(`${a.id}\t${a.mode}\t${a.decision ?? a.type}\t${a.model}/${a.effort}\t${a.owns.join(',')}`);
      return 0;
    case 'stats': {
      const rows = stats(list());
      if (!rows.length) return console.log('agents: no checked agents yet (record with `agents.mjs check <id>`)'), 0;
      console.log('type | model/effort | agents | first-pass | mean re-sends');
      for (const s of rows) console.log(`${s.type} | ${s.model}/${s.effort} | ${s.n} | ${(100 * s.rate).toFixed(0)}% | ${s.meanResends.toFixed(1)}`);
      return 0;
    }
    case 'suggest': {
      const type = (id && !id.startsWith('--') ? id : opt('--type')) ?? 'feature';
      const s = suggest(stats(list()), type);
      console.log(s ? `suggest ${type}: ${s.config} (${(100 * s.rate).toFixed(0)}% first pass over ${s.n})` : `suggest ${type}: not enough data (need >= 3 checked agents per config); use CLAUDE.md defaults`);
      return 0;
    }
    case 'guard': {
      const paths = dd >= 0 ? argv.slice(dd + 1) : [];
      const self = opt('--agent') ?? process.env.CREWMAP_AGENT ?? null;
      let linked = false;
      try {
        const g = (a) => execFileSync('git', ['rev-parse', '--path-format=absolute', a], { encoding: 'utf8' }).trim();
        linked = g('--git-dir') !== g('--git-common-dir');
      } catch {
        /* not a repo: no guard */
      }
      const out = guard(list(), self, paths, { linkedWorktree: linked });
      for (const l of out) console.error(`commit-own: refusing, ${l}`);
      return out.length ? 1 : 0;
    }
    default:
      return usage();
  }
}
function usage() {
  console.error('usage: agents.mjs start|prompt|check|resend|end|active|stats|suggest|guard ... (see header)');
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(process.argv.slice(2)));
