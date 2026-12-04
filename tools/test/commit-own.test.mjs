// commit-own warns when a shared hot file (i18n, store, PROGRESS) has a large diff, and stays quiet for small ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const script = join(import.meta.dirname, '..', 'commit-own.sh');

function run(extraLines) {
  const root = mkdtempSync(join(tmpdir(), 'commit-own-fx-'));
  try {
    const g = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
    g('init', '-q');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
    mkdirSync(join(root, 'docs'));
    mkdirSync(join(root, 'tools'));
    writeFileSync(join(root, 'docs', 'PROGRESS.md'), 'a\n');
    g('add', '.');
    g('commit', '-qm', 'init');
    writeFileSync(join(root, 'docs', 'PROGRESS.md'), 'a\n' + 'x\n'.repeat(extraLines));
    // tools/check-docs.mjs is absent in the fixture: the script tolerates that with its own warning.
    return spawnSync('bash', [script, '-m', 'fx\nUnverified: test', '--', 'docs/PROGRESS.md'], { cwd: root, encoding: 'utf8' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('warns on a big diff of a shared hot file and still commits', () => {
  const r = run(200);
  assert.match(r.stderr, /shared file docs\/PROGRESS\.md has 200 changed lines/);
  assert.equal(r.status, 0);
});

test('quiet for a small diff', () => {
  const r = run(5);
  assert.doesNotMatch(r.stderr, /shared file/);
  assert.equal(r.status, 0);
});
