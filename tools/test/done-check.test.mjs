// tools/done-check.mjs: a feature with tested shared logic but no app import fails "wired"; wiring it passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { doneCheck, exportedValues, importedNames, usedKeys, hasKey } from '../done-check.mjs';

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'done-fx-'));
  const g = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  g('init', '-q');
  g('config', 'user.email', 't@example.com');
  g('config', 'user.name', 't');
  g('config', 'commit.gpgsign', 'false');
  const w = (p, s) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), s);
  };
  for (const l of ['en', 'fr', 'ru']) w(`packages/shared/src/i18n/${l}.ts`, `export const ${l} = {\n  'x.old': 'Old',\n};\n`);
  w('apps/mobile/src/app/index.tsx', "import { t } from '@crewmap/shared/i18n';\nexport default () => t('x.old');\n");
  w('docs/DECISIONS.md', '# Decisions\n');
  w('docs/PROGRESS.md', '# Progress\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const commit = (msg) => (g('add', '.'), g('commit', '-qm', msg), g('rev-parse', '--short', 'HEAD').stdout.trim());
  return { root, w, commit, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('logic-only commit fails wired; the wiring commit passes (D5)', () => {
  const r = repo();
  try {
    r.w('packages/shared/src/feat/regroup.ts', 'export function openRegroup(n: number) { return n + 1; }\nexport type Gate = number;\n');
    r.w('packages/shared/test/regroup.test.ts', "import { openRegroup } from '../src/feat/regroup';\n");
    r.w('docs/DECISIONS.md', '# Decisions\n\n## D5 — Regroup (2026-12-02)\n');
    r.w('docs/PROGRESS.md', '# Progress\n\n## Regroup (D5)\n');
    const logicOnly = r.commit('Regroup gate: pure state and tests (D5)');
    r.w('apps/mobile/src/ui/Regroup.tsx', "import { openRegroup } from '@crewmap/shared/feat';\nimport { t } from '@crewmap/shared/i18n';\nexport const R = () => <Btn testID=\"regroup\" label={t('regroup.go')} n={openRegroup(1)} />;\n");
    for (const l of ['en', 'fr']) r.w(`packages/shared/src/i18n/${l}.ts`, `export const ${l} = {\n  'x.old': 'Old',\n  'regroup.go': 'Go',\n};\n`);
    const wiredMissingRu = r.commit('Regroup in the app (D5)');
    r.w('packages/shared/src/i18n/ru.ts', "export const ru = {\n  'x.old': 'Old',\n  'regroup.go': 'Go',\n};\n");
    const full = r.commit('Regroup ru strings (D5)');

    const a = doneCheck({ id: 'D5', cwd: r.root, at: logicOnly });
    assert.equal(a.pass, false);
    assert.deepEqual(a.results.filter((x) => x.level === 'FAIL').map((x) => x.check), ['wired']);

    const b = doneCheck({ id: 'D5', cwd: r.root, at: wiredMissingRu });
    assert.deepEqual(b.results.filter((x) => x.level === 'FAIL').map((x) => x.check), ['i18n']);
    assert.match(b.results.find((x) => x.check === 'i18n').detail, /ru:regroup\.go/);

    const c = doneCheck({ id: 'D5', cwd: r.root, at: full });
    assert.equal(c.pass, true, JSON.stringify(c.results));
    assert.equal(doneCheck({ id: 'D5', cwd: r.root }).pass, true); // working tree
  } finally {
    r.done();
  }
});

test('missing DECISIONS entry and PROGRESS section fail', () => {
  const r = repo();
  try {
    r.w('apps/mobile/src/core/x.ts', 'export const x = 1; // D6\n');
    r.commit('X (D6)');
    const out = doneCheck({ id: 'D6', cwd: r.root });
    const fails = out.results.filter((x) => x.level === 'FAIL').map((x) => x.check);
    assert.deepEqual(fails.sort(), ['decision', 'progress']);
  } finally {
    r.done();
  }
});

test('helpers: exports, imports, keys', () => {
  assert.deepEqual([...exportedValues('export function a() {}\nexport const b = 1;\nexport type C = 1;\nexport { d, e as f, type G };\n')], ['a', 'b', 'd', 'f']);
  const names = importedNames(["import { a, type B, c as d } from '@crewmap/shared';\nimport type { Z } from 'x';\nimport * as S from '@crewmap/p2p';\nS.plan(1);\n"]);
  assert.deepEqual([...names].sort(), ['a', 'c', 'plan']);
  assert.deepEqual([...usedKeys("t('a.b'); t(\"c.d\", { n }); tx('no')")], ['a.b', 'c.d']);
  assert.equal(hasKey("  'a.b': 'x',", 'a.b'), true);
  assert.equal(hasKey("  'a.bc': 'x',", 'a.b'), false);
});
