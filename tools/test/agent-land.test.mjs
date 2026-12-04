// tools/agent/land.sh: lands a worktree agent's branch with union merges for i18n/PROGRESS, refuses everything else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { duplicateKeys } from '../agent/i18n-dupes.mjs';

const land = join(import.meta.dirname, '..', 'agent', 'land.sh');
const EN = 'packages/shared/src/i18n/en.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'land-fx-'));
  const g = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.com');
  g('config', 'user.name', 't');
  g('config', 'commit.gpgsign', 'false');
  mkdirSync(join(root, 'packages/shared/src/i18n'), { recursive: true });
  mkdirSync(join(root, 'docs'));
  mkdirSync(join(root, 'src'));
  const w = (p, s) => writeFileSync(join(root, p), s);
  w(EN, "export const en = {\n  'a.one': 'A',\n};\n");
  w('docs/PROGRESS.md', '# Progress\n\n## D1\n- done\n');
  w('src/x.ts', 'export const x = 1;\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const commit = (msg) => {
    g('add', '.');
    g('commit', '-qm', msg);
  };
  return { root, g, w, commit, read: (p) => readFileSync(join(root, p), 'utf8'), done: () => rmSync(root, { recursive: true, force: true }) };
}
const run = (root, ...a) => spawnSync('bash', [land, ...a], { cwd: root, encoding: 'utf8' });

test('union-merges i18n and PROGRESS appends from two agents', () => {
  const f = fixture();
  try {
    f.g('branch', 'agent1');
    f.w(EN, "export const en = {\n  'a.one': 'A',\n  'c.main': 'C',\n};\n");
    f.w('docs/PROGRESS.md', '# Progress\n\n## D1\n- done\n\n## D3\n- main\n');
    f.commit('main work (D3)');
    f.g('checkout', '-q', 'agent1');
    f.w(EN, "export const en = {\n  'a.one': 'A',\n  'b.agent': 'B',\n};\n");
    f.w('docs/PROGRESS.md', '# Progress\n\n## D1\n- done\n\n## D2\n- agent\n');
    f.commit('agent work (D2)\n\nVerified: x');
    f.g('checkout', '-q', 'main');
    const r = run(f.root, 'agent1');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /union-merged packages\/shared\/src\/i18n\/en\.ts/);
    const en = f.read(EN);
    assert.match(en, /'b\.agent'/);
    assert.match(en, /'c\.main'/);
    const progress = f.read('docs/PROGRESS.md');
    assert.match(progress, /## D2\n/);
    assert.match(progress, /## D3\n/);
    assert.match(f.g('log', '-1', '--format=%B').stdout, /Verified: x/);
    assert.equal(f.g('status', '--porcelain').stdout, '');
  } finally {
    f.done();
  }
});

test('refuses one key with two values and restores HEAD', () => {
  const f = fixture();
  try {
    f.g('branch', 'agent1');
    f.w(EN, "export const en = {\n  'a.one': 'A',\n  'b.key': 'Main',\n};\n");
    f.commit('main');
    const head = f.g('rev-parse', 'HEAD').stdout;
    f.g('checkout', '-q', 'agent1');
    f.w(EN, "export const en = {\n  'a.one': 'A',\n  'b.key': 'Agent',\n};\n");
    f.commit('agent');
    f.g('checkout', '-q', 'main');
    const r = run(f.root, 'agent1');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /duplicate i18n keys/);
    assert.equal(f.g('rev-parse', 'HEAD').stdout, head);
    assert.equal(f.g('status', '--porcelain').stdout, '');
  } finally {
    f.done();
  }
});

test('a real conflict outside the allowlist aborts cleanly', () => {
  const f = fixture();
  try {
    f.g('branch', 'agent1');
    f.w('src/x.ts', 'export const x = 2;\n');
    f.commit('main');
    const head = f.g('rev-parse', 'HEAD').stdout;
    f.g('checkout', '-q', 'agent1');
    f.w('src/x.ts', 'export const x = 3;\n');
    f.commit('agent');
    f.g('checkout', '-q', 'main');
    const r = run(f.root, 'agent1');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /real conflict in src\/x\.ts/);
    assert.equal(f.g('rev-parse', 'HEAD').stdout, head);
    assert.equal(f.g('status', '--porcelain').stdout, '');
  } finally {
    f.done();
  }
});

test('never lands over a dirty file in the main checkout', () => {
  const f = fixture();
  try {
    f.g('checkout', '-q', '-b', 'agent1');
    f.w('src/x.ts', 'export const x = 3;\n');
    f.commit('agent');
    f.g('checkout', '-q', 'main');
    f.w('src/x.ts', 'export const x = 9; // lead, uncommitted\n');
    const r = run(f.root, 'agent1');
    assert.equal(r.status, 1);
    assert.match(f.read('src/x.ts'), /lead, uncommitted/);
  } finally {
    f.done();
  }
});

test('duplicateKeys: per object literal, strings and comments ignored', () => {
  assert.deepEqual(duplicateKeys("export const en = {\n  'a': 'x { y',\n  'b': 'z', // {\n  'a': 'q',\n};\n"), ['a']);
  assert.deepEqual(duplicateKeys('const o = {\n  one: {\n    title: 1,\n  },\n  two: {\n    title: 2,\n  },\n};\n'), []);
});
