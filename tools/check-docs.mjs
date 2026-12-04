#!/usr/bin/env node
// Doc-consistency gate for parallel agents. Fails (exit 1) with one line per problem:
//  - duplicate DECISIONS ids (two "## Dnn" headings with the same number);
//  - a D-number cited in apps/ or packages/ source that has no DECISIONS heading;
//  - a DECISIONS entry dated on/after CHECK_DOCS_SINCE that docs/PROGRESS.md never mentions (no progress/unverified record);
//  - docs/UNVERIFIED.md differs from what tools/unverified.mjs would generate (hand-edited or stale);
//  - an IMPROVEMENT-LOOP iteration marked "unverified" whose D-number has no line in docs/UNVERIFIED.md;
//  - fewer PRODUCT-GAPS re-rank log lines than IMPROVEMENT-LOOP iterations (step 7 skipped).
//  - a ticked "- [x]" ledger item without "(evidence: <sha|device-runs row|test file>)".
//  - fewer than 5 "open" rows in the PRODUCT-GAPS ranked backlog (the loop must restock without prompting).
// Read-only except for a temp copy. Env overrides: CHECK_DOCS_SINCE (YYYY-MM-DD, default 2026-12-01); DOCS_ROOT (a dir
// holding docs/ and optionally apps/mobile/src and packages/; used by tools/test/check-docs.test.mjs).
import { existsSync, readFileSync, readdirSync, statSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const repo = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const root = process.env.DOCS_ROOT ?? repo;
const read = (p) => readFileSync(join(root, p), 'utf8');
const since = process.env.CHECK_DOCS_SINCE ?? '2026-12-01';
const problems = [];

// 1. DECISIONS ids unique.
const decisions = read('docs/DECISIONS.md');
// Two heading styles exist: "## D72 — title (date)" and, in older entries, "**D45 — title.**" at line start.
const heads = [...decisions.matchAll(/^(?:## |\*\*)D(\d+) [—-](.*)$/gm)].map((m) => ({
  id: Number(m[1]),
  rest: m[2],
}));
const seen = new Map();
for (const h of heads) {
  if (seen.has(h.id))
    problems.push(`DECISIONS: D${h.id} used twice ("${seen.get(h.id).trim()}" and "${h.rest.trim()}")`);
  else seen.set(h.id, h.rest);
}

// 2. D-numbers cited in source exist.
const srcIds = new Map();
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'android' || name === 'ios' || name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) {
      for (const m of readFileSync(p, 'utf8').matchAll(/\bD(\d{2,3})\b/g)) {
        const id = Number(m[1]);
        if (!srcIds.has(id)) srcIds.set(id, p.slice(root.length).replace(/\\/g, '/'));
      }
    }
  }
};
for (const d of ['apps/mobile/src', 'packages']) if (existsSync(join(root, d))) walk(join(root, d));
// An id with a fresh reservation (tools/decision-id.mjs reserve, < 7 days) is work in progress, not an error: parallel
// agents cite it before the entry lands. done-check fails a feature whose entry never arrives.
const reservedFresh = (id) => {
  try {
    const dir =
      process.env.DECISION_IDS_DIR ??
      join(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'crewmap-decision-ids');
    const who = readFileSync(join(dir, `D${id}`, 'who'), 'utf8');
    return Date.now() - Date.parse(who.split('\t')[0]) < 7 * 86400e3;
  } catch {
    return false;
  }
};
for (const [id, file] of srcIds)
  if (seen.has(id)) continue;
  else if (reservedFresh(id)) console.log(`check-docs: pending: D${id} is reserved and cited (${file}); write its DECISIONS entry before the feature is done`);
  else problems.push(`source cites D${id} (${file}) but DECISIONS has no D${id}`);

// 3. Recent decisions have a PROGRESS record.
const progress = read('docs/PROGRESS.md');
for (const h of heads) {
  const date = /\((\d{4}-\d{2}-\d{2})\)/.exec(h.rest)?.[1];
  if (date && date >= since && !new RegExp(`\\bD${h.id}\\b`).test(progress))
    problems.push(
      `PROGRESS.md never mentions D${h.id} (${date}); add a section with Done/Unverified bullets`,
    );
}

// 4. UNVERIFIED.md matches the generator.
const tmp = mkdtempSync(join(tmpdir(), 'check-docs-'));
try {
  const out = join(tmp, 'UNVERIFIED.md');
  copyFileSync(join(root, 'docs/UNVERIFIED.md'), out);
  execFileSync(process.execPath, [join(repo, 'tools/unverified.mjs')], {
    cwd: root,
    env: { ...process.env, UNVERIFIED_PATH: out, PROGRESS_PATH: join(root, 'docs/PROGRESS.md') },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  if (readFileSync(out, 'utf8') !== read('docs/UNVERIFIED.md'))
    problems.push(
      'docs/UNVERIFIED.md is stale or hand-edited; run `node tools/unverified.mjs` (edit PROGRESS.md, not the ledger)',
    );
  const manual = (read('docs/UNVERIFIED.md').split(/^## Manual \(not from PROGRESS\.md\)/m)[1] ?? '').match(
    /^- \[ \] /gm,
  );
  if (manual)
    problems.push(
      `docs/UNVERIFIED.md has ${manual.length} open "Manual" item(s); record them in PROGRESS.md instead`,
    );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// 5 + 6. Loop iterations: unverified ones are in the ledger; every iteration re-ranked.
const loop = read('docs/IMPROVEMENT-LOOP.md');
const unverified = read('docs/UNVERIFIED.md');
const rows = [...loop.matchAll(/^\| (\d+) \| \d{4}-\d{2}-\d{2} \|([^|]*)\|([^|]*)\|/gm)];
for (const r of rows) {
  if (!/^\s*unverified/i.test(r[3])) continue;
  for (const d of r[2].matchAll(/\bD(\d+)\b/g))
    if (!new RegExp(`\\bD${d[1]}\\b`).test(unverified))
      problems.push(`loop iteration ${r[1]} is unverified but docs/UNVERIFIED.md has no D${d[1]} item`);
}
const gaps = read('docs/PRODUCT-GAPS.md');
const rerank = (gaps.split(/^## Re-rank log/m)[1] ?? '')
  .split(/\r?\n/)
  .filter((l) => /^- \d{4}-\d{2}-\d{2}/.test(l)).length;
if (rerank < rows.length)
  problems.push(
    `PRODUCT-GAPS re-rank log has ${rerank} lines for ${rows.length} loop iterations (loop step 7 skipped)`,
  );

// 6b. The ranked backlog never runs dry (IMPROVEMENT-LOOP "Anticipate the owner", rule 3). Skipped when no Status column.
const backlog = (gaps.split(/^## Ranked backlog/m)[1] ?? '').split(/^## /m)[0];
const bRows = backlog.split(/\r?\n/).filter((l) => l.startsWith('|')).map((l) => l.split('|').map((c) => c.trim()));
const iSt = (bRows[0] ?? []).findIndex((h) => h.toLowerCase() === 'status');
const openRows = iSt < 0 ? null : bRows.slice(2).filter((r) => /^open\b/i.test(r[iSt] ?? '')).length;
if (openRows !== null && openRows < 5)
  problems.push(
    `PRODUCT-GAPS has ${openRows} open row(s) (< 5); restock from docs/COMPETITIVE.md (IMPROVEMENT-LOOP "Anticipate the owner")`,
  );

// 7. Ledger ticks carry evidence.
for (const l of unverified.split(/\r?\n/))
  if (l.startsWith('- [x] ') && !/ \(evidence: [^)]+\)/.test(l))
    problems.push(
      `docs/UNVERIFIED.md tick without (evidence: <sha|device-runs row|test file>): ${l.slice(6, 86)}`,
    );

for (const p of problems) console.log(`check-docs: ${p}`);
console.log(`check-docs: ${problems.length ? `${problems.length} problem(s)` : 'ok'}`);
process.exit(problems.length ? 1 : 0);
