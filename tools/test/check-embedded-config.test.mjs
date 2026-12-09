import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(import.meta.dirname, '..', 'release', 'check-embedded-config.mjs');
const dir = mkdtempSync(join(tmpdir(), 'cfgcheck-'));
const TOKEN = 'pk.' + 'a'.repeat(40);

function run(cfg, variant = 'preview') {
  const f = join(dir, `${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(f, JSON.stringify(cfg));
  return spawnSync(process.execPath, [script, f, '--variant', variant], { encoding: 'utf8' });
}

const preview = {
  name: 'CrewMap Preview',
  scheme: 'crewmap',
  android: { package: 'app.crewmap.preview' },
  ios: { bundleIdentifier: 'app.crewmap.preview' },
  extra: { mapboxPublicToken: TOKEN },
};

test('a correct preview config passes', () => {
  assert.equal(run(preview).status, 0);
});

test('an empty Mapbox token fails (grey map, iOS 1.0.11)', () => {
  const r = run({ ...preview, extra: { mapboxPublicToken: '' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /mapboxPublicToken/);
});

test('a dev-variant identity in a preview build fails', () => {
  const r = run({ ...preview, name: 'CrewMap', scheme: ['crewmapdev', 'crewmap'], android: { package: 'app.crewmap' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /android\.package/);
  assert.match(r.stderr, /scheme/);
});

test('the dev variant passes with its own identity', () => {
  const dev = { ...preview, name: 'CrewMap', scheme: ['crewmapdev', 'crewmap'], android: { package: 'app.crewmap' }, ios: { bundleIdentifier: 'app.crewmap' } };
  assert.equal(run(dev, 'dev').status, 0);
});
