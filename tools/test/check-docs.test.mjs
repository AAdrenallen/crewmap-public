// Self-tests for the doc gates: each fixture breaks one rule and must give exactly its one problem line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const tools = join(import.meta.dirname, '..');

function fixture(edit = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-docs-fx-'));
  const docs = join(root, 'docs');
  mkdirSync(docs);
  const w = (n, s) => writeFileSync(join(docs, n), s);
  w('DECISIONS.md', '# Decisions\n\n## D5 — first thing (2026-11-01)\nBody.\n');
  w('PROGRESS.md', '# Progress\n\n## Phase A\n- Done: thing.\n- Unverified: D5 alpha on device\n');
  w(
    'IMPROVEMENT-LOOP.md',
    '| # | Date | Gap | Result |\n|---|---|---|---|\n| 1 | 2026-12-01 | D5 thing | unverified |\n',
  );
  w('PRODUCT-GAPS.md', '# Gaps\n\n## Re-rank log\n- 2026-12-01 re-ranked after iteration 1\n');
  execFileSync(process.execPath, [join(tools, 'unverified.mjs')], {
    env: {
      ...process.env,
      PROGRESS_PATH: join(docs, 'PROGRESS.md'),
      UNVERIFIED_PATH: join(docs, 'UNVERIFIED.md'),
    },
  });
  const file = (n) => join(docs, n);
  edit({ file, read: (n) => readFileSync(file(n), 'utf8'), write: w });
  return root;
}

function run(root) {
  const r = spawnSync(process.execPath, [join(tools, 'check-docs.mjs')], {
    env: { ...process.env, DOCS_ROOT: root },
    encoding: 'utf8',
  });
  rmSync(root, { recursive: true, force: true });
  const lines = r.stdout.split(/\r?\n/).filter((l) => l && !/^check-docs: (ok|\d+ problem)/.test(l));
  return { code: r.status, lines, out: r.stdout };
}

test('clean fixture is ok', () => {
  const r = run(fixture());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /check-docs: ok/);
});

const cases = {
  'duplicate id': [
    ({ read, write }) => write('DECISIONS.md', read('DECISIONS.md') + '\n## D5 — again (2026-11-02)\n'),
    /D5 used twice/,
  ],
  'hand-added ledger line': [
    ({ read, write }) => write('UNVERIFIED.md', read('UNVERIFIED.md') + '- [ ] hand item (Phase A)\n'),
    /stale or hand-edited/,
  ],
  'missing re-rank line': [
    ({ write }) => write('PRODUCT-GAPS.md', '# Gaps\n\n## Re-rank log\n'),
    /re-rank log has 0 lines/,
  ],
  'unverified loop row without ledger item': [
    ({ read, write }) =>
      write('IMPROVEMENT-LOOP.md', read('IMPROVEMENT-LOOP.md').replace('D5 thing', 'D6 thing')),
    /iteration 1 is unverified but docs\/UNVERIFIED.md has no D6/,
  ],
  'backlog with too few open rows': [
    ({ read, write }) =>
      write(
        'PRODUCT-GAPS.md',
        read('PRODUCT-GAPS.md').replace(
          '## Re-rank log',
          '## Ranked backlog\n| # | Improvement | Status |\n|---|---|---|\n| 1 | a | open |\n| 2 | b | done |\n\n## Re-rank log',
        ),
      ),
    /1 open row\(s\) \(< 5\)/,
  ],
  'tick without evidence': [
    ({ read, write }) => write('UNVERIFIED.md', read('UNVERIFIED.md').replace('- [ ]', '- [x]')),
    /tick without \(evidence/,
  ],
};
for (const [name, [edit, re]] of Object.entries(cases))
  test(name, () => {
    const r = run(fixture(edit));
    assert.equal(r.code, 1, r.out);
    assert.equal(r.lines.length, 1, r.out);
    assert.match(r.lines[0], re);
  });

test('tick with evidence is ok and survives regeneration', () => {
  const r = run(
    fixture(({ read, write }) =>
      write(
        'UNVERIFIED.md',
        read('UNVERIFIED.md').replace(
          '- [ ] Unverified: D5 alpha on device',
          '- [x] Unverified: D5 alpha on device (evidence: 2b844f1)',
        ),
      ),
    ),
  );
  assert.equal(r.code, 0, r.out);
});

test('a cited id with a fresh reservation is pending, not a problem', () => {
  const ids = mkdtempSync(join(tmpdir(), 'decision-ids-'));
  const cite = () =>
    fixture(({ file }) => {
      mkdirSync(join(file('..'), 'apps/mobile/src'), { recursive: true });
      writeFileSync(join(file('..'), 'apps/mobile/src/x.ts'), 'export const x = 1; // D77\n');
    });
  const runWith = (root) => {
    const r = spawnSync(process.execPath, [join(tools, 'check-docs.mjs')], {
      env: { ...process.env, DOCS_ROOT: root, DECISION_IDS_DIR: ids },
      encoding: 'utf8',
    });
    rmSync(root, { recursive: true, force: true });
    return r;
  };
  try {
    const missing = runWith(cite());
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /source cites D77/);
    mkdirSync(join(ids, 'D77'));
    writeFileSync(join(ids, 'D77', 'who'), `${new Date().toISOString()}\tagent\tseven`);
    const pending = runWith(cite());
    assert.equal(pending.status, 0, pending.stdout);
    assert.match(pending.stdout, /pending: D77 is reserved/);
  } finally {
    rmSync(ids, { recursive: true, force: true });
  }
});

test('decision-id reserve twice gives two different ids', () => {
  const dir = mkdtempSync(join(tmpdir(), 'decision-ids-'));
  const reserve = () =>
    execFileSync(process.execPath, [join(tools, 'decision-id.mjs'), 'reserve', 'test'], {
      env: { ...process.env, DECISION_IDS_DIR: dir },
      encoding: 'utf8',
    }).trim();
  const a = reserve();
  const b = reserve();
  assert.match(a, /^D\d+$/);
  assert.notEqual(a, b);
  assert.equal(readdirSync(dir).length, 2);
  rmSync(dir, { recursive: true, force: true });
});
