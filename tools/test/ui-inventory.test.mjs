import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { missing, parseRows } from '../ui-inventory.mjs';

const MD = '| Feature | Before | After | Anchor | File |\n|---|---|---|---|---|\n| Search | bar | same | `open-search` | a.tsx |\n| SOS | header |  | `sos` | a.tsx |\n';

test('reads rows, skips the header', () => assert.equal(parseRows(MD).length, 2));
test('a dropped anchor, a missing file or an empty destination fails', () => {
  const rows = parseRows(MD);
  assert.deepEqual(missing(rows, () => 'open-search sos').map((r) => r.feature), ['SOS']);
  assert.equal(missing(rows, () => 'nothing').length, 2);
  assert.equal(missing(rows, () => null).length, 2);
});
test('docs/UI-INVENTORY.md matches the app', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../ui-inventory.mjs', import.meta.url))], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout);
});
