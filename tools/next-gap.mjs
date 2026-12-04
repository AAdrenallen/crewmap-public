#!/usr/bin/env node
// Prints the next PRODUCT-GAPS item for the improvement loop: the first ranked row whose Status is "open".
// Rows marked "in progress", "done", "deferred" or "blocked" are skipped. `--all` prints every row with its status.
import { readFileSync } from 'node:fs';

const text = readFileSync(process.env.GAPS_PATH ?? 'docs/PRODUCT-GAPS.md', 'utf8');
const table = (text.split(/^## Ranked backlog/m)[1] ?? '').split(/^## /m)[0];
const rows = table
  .split(/\r?\n/)
  .filter((l) => l.startsWith('|'))
  .map((l) =>
    l
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim()),
  );
const header = rows.shift() ?? [];
rows.shift(); // |---|
const col = (name) => header.findIndex((h) => h.toLowerCase() === name);
const [iRank, iItem, iStatus, iSafe] = [col('#'), col('improvement'), col('status'), col('agent-safe')];
if (iStatus < 0) {
  console.error('next-gap: no "## Ranked backlog" table with a Status column in PRODUCT-GAPS.md');
  process.exit(1);
}
if (process.argv.includes('--all')) {
  for (const r of rows) console.log(`#${r[iRank]}\t${r[iStatus]}\t${r[iItem]}`);
  process.exit(0);
}
const open = rows.filter((r) => /^open\b/i.test(r[iStatus]));
const next = open[0];
const safe = open.find((r) => /^yes/i.test(r[iSafe] ?? ''));
// Research staleness (IMPROVEMENT-LOOP "Anticipate the owner", rule 3): the COMPETITIVE.md title date is > 90 days old.
try {
  const comp = readFileSync(process.env.COMPETITIVE_PATH ?? 'docs/COMPETITIVE.md', 'utf8');
  const d = /^# .*\((\d{4}-\d{2}-\d{2})\)/m.exec(comp)?.[1];
  const age = d ? (Date.now() - Date.parse(d)) / 86_400_000 : Infinity;
  if (age > 90) console.log(`next-gap: research due (docs/COMPETITIVE.md ${d ?? 'undated'}); make this a research iteration`);
} catch {
  console.log('next-gap: research due (no docs/COMPETITIVE.md); make this a research iteration');
}
if (!next) console.log('next-gap: no open item');
else {
  console.log(`next gap: #${next[iRank]} ${next[iItem]} (agent-safe: ${next[iSafe] ?? '?'})`);
  if (safe && safe !== next) console.log(`next agent-safe gap (no phone): #${safe[iRank]} ${safe[iItem]}`);
}
