#!/usr/bin/env node
// Report-only commit-message check. For commits in <range> (a ref means <ref>..HEAD; default HEAD~10), prints one line per
// commit that touches apps/ or packages/ without a `Verified:` or `Unverified:` line, or whose subject cites a Dnn that
// docs/DECISIONS.md at that commit lacks. Exit 0 always; `--strict` exits 1 when anything was printed.
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const arg = args.find((a) => !a.startsWith('--')) ?? 'HEAD~10';
const range = arg.includes('..') ? arg : `${arg}..HEAD`;
const git = (...a) => {
  try {
    return execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 << 20 });
  } catch {
    return '';
  }
};

let printed = 0;
for (const sha of git('rev-list', range).split(/\s+/).filter(Boolean)) {
  const body = git('show', '-s', '--format=%B', sha);
  const subject = body.split(/\r?\n/)[0];
  const files = git('show', '--name-only', '--format=', sha).split(/\r?\n/);
  const short = sha.slice(0, 7);
  if (files.some((f) => /^(apps|packages)\//.test(f)) && !/^(Verified|Unverified):/m.test(body)) {
    console.log(`${short} no Verified:/Unverified: line: ${subject}`);
    printed++;
  }
  const decisions = git('show', `${sha}:docs/DECISIONS.md`);
  const have = new Set([...decisions.matchAll(/^(?:## |\*\*)D(\d+) [—-]/gm)].map((m) => m[1]));
  for (const m of subject.matchAll(/\bD(\d{2,3})\b/g))
    if (!have.has(m[1])) {
      console.log(`${short} cites D${m[1]} but DECISIONS.md at that commit lacks it: ${subject}`);
      printed++;
    }
}
console.log(`check-commits: ${printed ? `${printed} problem(s)` : 'ok'} in ${range}`);
process.exit(strict && printed ? 1 : 0);
