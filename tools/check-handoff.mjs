#!/usr/bin/env node
// Fails unless the last "## " section of docs/PROGRESS.md is a dated handoff no older than the latest code commit.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const path = process.env.PROGRESS_PATH ?? 'docs/PROGRESS.md';
const headings = readFileSync(path, 'utf8')
  .split(/\r?\n/)
  .filter((l) => l.startsWith('## '));
const last = headings.at(-1) ?? '';
const m = /^## Status (\d{4}-\d{2}-\d{2}).*\(handoff\)/.exec(last);
if (!m) {
  console.error(`check-handoff: last section is not a handoff: "${last}"`);
  process.exit(1);
}
const codeDate = execFileSync('git', ['log', '-1', '--format=%cs', '--', 'apps', 'packages', 'tools'], {
  encoding: 'utf8',
}).trim();
if (codeDate && m[1] < codeDate) {
  console.error(`check-handoff: handoff ${m[1]} is older than the last code commit ${codeDate}`);
  process.exit(1);
}
console.log(`check-handoff: ok (${m[1]})`);
