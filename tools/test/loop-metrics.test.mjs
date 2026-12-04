// loop metrics: parsing git numstat log and the rework / sweep / trailer heuristics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLog, compute, worst, withAgents } from '../loop/metrics.mjs';

const entry = (hash, at, date, subject, body, files) =>
  `\x01${hash}\x02${at}\x02${date}\x02${subject}\x02${body}\x03\n\n${files.map(([a, p]) => `${a}\t0\t${p}`).join('\n')}\n`;
const H = 3600;
const log =
  entry('a1', 1000 * H, '2026-12-01', 'Add widget', 'Verified: pnpm verify', [[10, 'src/a.ts']]) +
  entry('a2', 1002 * H, '2026-12-01', 'Fix widget lint', '', [[2, 'src/a.ts']]) +
  entry('a3', 1003 * H, '2026-12-01', 'Big i18n sweep', '', [[200, 'i18n/en.ts'], [1, 'x'], [1, 'y'], [1, 'z']]) +
  entry('a4', 1100 * H, '2026-12-05', 'Later work', 'Unverified: x', [[1, 'src/b.ts']]);

test('parseLog reads commits and numstat', () => {
  const c = parseLog(log);
  assert.equal(c.length, 4);
  assert.deepEqual(c[0].files, [{ path: 'src/a.ts', lines: 10 }]);
  assert.equal(c[1].subject, 'Fix widget lint');
});

test('compute: rework, gate-fix, sweep, trailers, immaturity', () => {
  const rows = compute(parseLog(log));
  const d = rows.find((r) => r.date === '2026-12-01');
  assert.equal(d.commits, 3);
  assert.equal(d.rework, 1); // a1 followed by a fix to src/a.ts within 24 h; the fix itself is not counted
  assert.equal(d.gate, 1);
  assert.equal(d.sweep, 1);
  assert.equal(d.trailer, 1);
  const last = rows.find((r) => r.date === '2026-12-05');
  assert.equal(last.trailerRate, 1);
  assert.equal(last.reworkRate, null); // newest commit has no follow-up window
});

test('a fix that shares only a doc with the commit is not rework; docs-only commits leave the denominator', () => {
  const l =
    entry('b1', 1000 * H, '2026-12-01', 'Feature', '', [[10, 'src/a.ts'], [5, 'docs/PROGRESS.md']]) +
    entry('b2', 1001 * H, '2026-12-01', 'Docs only', '', [[3, 'docs/PROGRESS.md']]) +
    entry('b3', 1002 * H, '2026-12-01', 'Fix other thing', '', [[2, 'src/b.ts'], [1, 'docs/PROGRESS.md']]) +
    entry('b4', 1100 * H, '2026-12-05', 'Later', '', [[1, 'src/c.ts']]);
  const d = compute(parseLog(l)).find((r) => r.date === '2026-12-01');
  assert.equal(d.rework, 0);
  assert.equal(d.codeMature, 2); // b1 and b3; b2 is docs-only
});

test('withAgents adds first-pass and re-sends by day; worst can pick firstPassRate', () => {
  const rows = withAgents([{ date: '2026-12-02', commits: 3, reworkRate: 0, gateFixRate: 0, sweepRate: 0, trailerRate: 1, resend: 0, resendKnown: false }], [
    { checks: [{ ts: '2026-12-02T10:00:00Z' }], firstPass: false, resends: 1 },
    { checks: [{ ts: '2026-12-02T11:00:00Z' }], firstPass: true, resends: 0 },
    { checks: [], firstPass: null, resends: 0 },
  ]);
  assert.equal(rows[0].firstPassRate, 0.5);
  assert.equal(rows[0].resend, 1);
  assert.equal(worst(rows).metric, 'firstPassRate');
});

test('worst picks the metric furthest from target', () => {
  const w = worst([{ reworkRate: 0.5, gateFixRate: 0, sweepRate: 0, trailerRate: 1 }]);
  assert.equal(w.metric, 'reworkRate');
  assert.equal(worst([{ reworkRate: 0, gateFixRate: 0, sweepRate: 0, trailerRate: 1 }]), null);
});
