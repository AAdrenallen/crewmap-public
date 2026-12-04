#!/usr/bin/env node
// Read-only: counts Co-Authored-By trailers and Claude-Session presence. Never fails the build.
import { execFileSync } from 'node:child_process';

try {
  const since = process.argv[2];
  const range = since ? [`${since}..HEAD`] : ['-50'];
  const out = execFileSync('git', ['log', '--first-parent', ...range, '--format=%H%x1f%B%x1e'], {
    encoding: 'utf8',
  });
  const counts = new Map();
  let none = 0;
  let withSession = 0;
  let withoutSession = 0;
  let total = 0;
  for (const rec of out.split('\x1e')) {
    if (!rec.trim()) continue;
    total++;
    const body = rec.split('\x1f')[1] ?? '';
    const authors = [...body.matchAll(/^Co-Authored-By:\s*(.+)$/gim)].map((x) => x[1].trim());
    if (authors.length === 0) none++;
    const key = authors.length ? [...new Set(authors)].join(' + ') : null;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    if (/^Claude-Session:/im.test(body)) withSession++;
    else withoutSession++;
  }
  console.log(`commits: ${total}`);
  for (const [k, v] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${v}\t${k}`);
  console.log(`${none}\t(no Co-Authored-By trailer)`);
  console.log(`Claude-Session: ${withSession} with, ${withoutSession} without`);
} catch (e) {
  console.log(`trailer-report: ${e instanceof Error ? e.message : String(e)}`);
}
process.exit(0);
