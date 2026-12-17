// tools/agent/{ledger,agents}.mjs: first-pass / re-send accounting, model suggestion, prompt preamble, commit guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { agents, stats, suggest } from '../agent/ledger.mjs';
import { readFileSync } from 'node:fs';
import { preamble, guard, lessons, commonFailures } from '../agent/agents.mjs';

const now = Date.parse('2026-12-02T12:00:00Z');
const ev = (agent, event, extra = {}, ts = '2026-12-02T10:00:00Z') => ({ ts, agent, event, ...extra });
const start = (id, model, effort, extra = {}) => ev(id, 'start', { type: 'feature', model, effort, decision: 'D9', owns: [], mode: 'shared', ...extra });

test('first pass, re-sends and lapse', () => {
  const list = agents([
    start('a', 'sonnet', 'low'),
    ev('a', 'check', { result: 'fail', detail: 'wired' }),
    ev('a', 'check', { result: 'fail', detail: 'i18n' }),
    ev('a', 'check', { result: 'pass' }),
    start('b', 'opus', 'low'),
    ev('b', 'check', { result: 'pass' }),
    ev('b', 'end'),
    start('old', 'opus', 'low', {}, ),
  ].map((e) => (e.agent === 'old' ? { ...e, ts: '2026-12-01T00:00:00Z' } : e)), now);
  const a = list.find((x) => x.id === 'a');
  assert.equal(a.firstPass, false);
  assert.equal(a.resends, 2);
  assert.equal(a.open, true);
  assert.equal(list.find((x) => x.id === 'b').open, false);
  assert.equal(list.find((x) => x.id === 'old').open, false); // lapsed after OPEN_HOURS
  assert.deepEqual(commonFailures(list), [['wired', 1]]);
});

test('suggest picks the cheapest config with >= 80 % first pass over >= 3', () => {
  const evs = [];
  for (let i = 0; i < 4; i++) {
    evs.push(start(`s${i}`, 'sonnet', 'low'), ev(`s${i}`, 'check', { result: i < 2 ? 'pass' : 'fail', detail: 'wired' }));
    evs.push(start(`o${i}`, 'opus', 'low'), ev(`o${i}`, 'check', { result: 'pass' }));
  }
  const st = stats(agents(evs, now));
  assert.equal(st.find((s) => s.model === 'sonnet').rate, 0.5);
  assert.equal(suggest(st, 'feature').config, 'opus/low');
  assert.equal(suggest(st, 'docs'), null);
});

test('preamble: definition of done, other agents, common failures, lessons', () => {
  const list = agents([start('a', 'sonnet', 'low', { owns: ['apps/mobile/src/ui/A.tsx'] }), ev('a', 'check', { result: 'fail', detail: 'wired' }), start('b', 'opus', 'low', { decision: 'D10' })], now);
  const text = preamble(list.find((x) => x.id === 'b'), { all: list, lessonText: '| L5 | **Wire it end-to-end.** x |\n', fixes: '' });
  assert.match(text, /done-check\.mjs D10 -- <your paths>/);
  assert.match(text, /a \(D9, shared\): apps\/mobile\/src\/ui\/A\.tsx/);
  assert.match(text, /wired \(1x\)/);
  assert.match(text, /L5: Wire it end-to-end\./);
  assert.match(text, /CREWMAP_AGENT=b/);
  // Error protocol: every agent is told to look errors up first and to record the ones it has no knowledge of.
  assert.match(text, /error protocol/);
  assert.match(text, /known-fixes\.tsv/);
  assert.match(text, /add a LEARNINGS row/);
  const wt = preamble({ ...list.find((x) => x.id === 'b'), mode: 'worktree' }, { all: list, lessonText: '', fixes: '' });
  assert.match(wt, /pnpm i --frozen-lockfile --prefer-offline/);
  assert.match(wt, /tools\/agent\/land\.sh/);
  assert.deepEqual(lessons('| L1 | **One.** a |\n| x | **no** |\n'), ['L1: One. a']);
});

test('the real LEARNINGS file carries the recurring-error rows the agents are pointed at', () => {
  const all = lessons(readFileSync(new URL('../../docs/LEARNINGS.md', import.meta.url), 'utf8'));
  for (const id of ['L13', 'L14', 'L15', 'L16', 'L17']) assert.ok(all.some((l) => l.startsWith(id + ':')), id + ' missing');
  assert.ok(all.some((l) => /adb server/.test(l)));
});

test('guard: hot files wait for the lead while other shared agents are open; worktrees are exempt', () => {
  const list = agents([start('a', 's', 'l', { owns: ['src/a.ts'] }), start('b', 's', 'l'), start('w', 's', 'l', { mode: 'worktree' })], now);
  assert.deepEqual(guard(list, 'b', ['src/b.ts']), []);
  assert.match(guard(list, 'b', ['src/a.ts'])[0], /declared by open agent a/);
  assert.match(guard(list, 'b', ['packages/shared/src/i18n/en.ts'])[0], /shared hot file/);
  assert.deepEqual(guard(list, null, ['packages/shared/src/i18n/en.ts']), []); // the lead commits hot files
  assert.deepEqual(guard(list, 'b', ['docs/PROGRESS.md'], { linkedWorktree: true }), []);
});

test('commit-own refuses a hot file for a registered agent while another is open', () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-fx-'));
  try {
    const g = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
    g('init', '-q');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs', 'PROGRESS.md'), 'a\n');
    g('add', '.');
    g('commit', '-qm', 'init');
    writeFileSync(join(root, 'docs', 'PROGRESS.md'), 'a\nb\n');
    const ledger = join(root, 'ledger.jsonl');
    const ts = new Date().toISOString();
    writeFileSync(ledger, [start('me', 's', 'l'), start('other', 's', 'l')].map((e) => JSON.stringify({ ...e, ts })).join('\n') + '\n');
    const run = (agent) =>
      spawnSync('bash', [join(import.meta.dirname, '..', 'commit-own.sh'), '-m', 'x\nUnverified: t', '--', 'docs/PROGRESS.md'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, AGENT_LEDGER: ledger, CREWMAP_AGENT: agent },
      });
    const r = run('me');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /shared hot file/);
    assert.equal(run('').status, 0); // the lead
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
