// The iOS simulator run and the Android <-> iPhone flows (docs/wip/ios-sim.md): everything that can be checked without
// a Mac or a device. Run: node --test tools/test/ios-sim.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeErrors, pickDevice } from '../ci/ios-sim-report.mjs';
import { readCode } from '../device/interop/read-code.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const files = (dir, re) => readdirSync(join(ROOT, dir), { recursive: true }).map(String).filter((f) => re.test(f)).map((f) => join(ROOT, dir, f));
const flows = [...files('apps/mobile/.maestro/ios', /\.yaml$/), ...files('tools/device/interop', /\.yaml$/)];

test('every id the flows wait for exists in the app source', () => {
  const src = files('apps/mobile/src', /\.tsx$/).map((f) => readFileSync(f, 'utf8')).join('\n');
  // Ids built from a prefix and a value: the prefix must be in the source.
  const built = [/^onb-(car|tab)-/, /^avatar-(tab|opt|car)-/, /^avatar-eye2?(-fx)?-/, /^near-(hit|chip)-/, /^search-hit-/, /^route-alt-/, /^member-Test /, /^code-ttl-/];
  const suffix = [/-tab-\$\{/, /-opt-\$\{/, /-car-\$\{/, /-eye`/, /-eye2`/, /-fx-\$\{/, /near-hit-\$\{/, /near-chip-/, /search-hit-\$\{/, /route-alt-\$\{/, /member-\$\{/, /code-ttl-/];
  for (const re of suffix) assert.match(src, re);
  const missing = new Set();
  for (const f of flows) {
    const y = readFileSync(f, 'utf8').replace(/^#.*$/gm, '');
    const ids = [...y.matchAll(/^\s*id: (.+)$/gm)].map((m) => m[1].trim());
    ids.push(...[...y.matchAll(/\b(?:ITEM|BACK|ROW|PROOF): ([\w-]+)/g)].map((m) => m[1]));
    for (const id of ids) {
      if (id.startsWith('${') || id === 'interop-hold' || built.some((re) => re.test(id))) continue;
      if (!new RegExp(`['"\`]${id.replace('.*', '')}['"\`]`).test(src)) missing.add(`${f.slice(ROOT.length + 1)}: ${id}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test('both sides of the interop run use the same names, texts and distance', () => {
  const y = (n) => readFileSync(join(ROOT, 'tools/device/interop', n), 'utf8');
  const [ios, create, exchange] = ['ios_join.yaml', 'android_create.yaml', 'android_exchange.yaml'].map(y);
  assert.match(ios, /inputText: Test iPhone/);
  assert.match(create, /inputText: Test Android/);
  assert.match(ios, /id: member-Test Android/);
  assert.match(exchange, /id: member-Test iPhone/);
  for (const [from, to, text] of [[ios, exchange, 'hello from apple'], [exchange, ios, 'hello from android']]) {
    assert.ok(from.includes(`inputText: ${text}`) && to.includes(`visible: ".*${text}.*"`), text);
  }
  const iosAt = /HERE="([\d.-]+),([\d.-]+)"/.exec(readFileSync(join(ROOT, 'tools/ci/ios-sim-run.sh'), 'utf8')).slice(1).map(Number);
  const [lng, lat] = /geo fix ([\d.-]+) ([\d.-]+)/.exec(y('run.sh')).slice(1).map(Number);
  const rad = Math.PI / 180;
  const h = Math.sin(((lat - iosAt[0]) * rad) / 2) ** 2 + Math.cos(lat * rad) * Math.cos(iosAt[0] * rad) * Math.sin(((lng - iosAt[1]) * rad) / 2) ** 2;
  const shown = `${((2 * 6371000 * Math.asin(Math.sqrt(h))) / 1000).toFixed(1)} km away`;
  for (const f of [ios, exchange]) assert.match(shown, new RegExp(`^${/text: "(.*km.*)"/.exec(f)[1]}$`));
});

test('picks the newest iOS runtime and the plain model on it', () => {
  const d = (udid, name, isAvailable = true) => ({ udid, name, isAvailable });
  const list = { devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-6': [d('old', 'iPhone 16')],
    'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [d('pro', 'iPhone 17 Pro Max'), d('plain', 'iPhone 17'), d('gone', 'iPhone 18', false), d('pad', 'iPad Air')],
    'com.apple.CoreSimulator.SimRuntime.tvOS-26-5': [d('tv', 'Apple TV')],
  } };
  assert.equal(pickDevice(list), 'plain');
  assert.equal(pickDevice({ devices: {} }), null);
});

test('render, js and fatal entries fail the run; network-shaped ones are only shown', () => {
  assert.equal(judgeErrors([]).fatal, false);
  const soft = judgeErrors([{ kind: 'promise', msg: 'Network request failed' }, { kind: 'promise', msg: 'Network request failed' }, { kind: 'mapbox', msg: 'tile' }]);
  assert.equal(soft.fatal, false);
  assert.match(soft.text, /x2/);
  for (const kind of ['render', 'js', 'fatal']) assert.equal(judgeErrors([{ kind, msg: 'x' }]).fatal, true);
});

test('reads the join code from a hierarchy dump', () => {
  const dump = (text) => `Running on emulator\n${JSON.stringify({ attributes: {}, children: [{ attributes: { 'resource-id': 'invite-code', text } }] }, null, 2)}\n`;
  assert.equal(readCode(dump('ABC 234')), 'ABC234');
  assert.equal(readCode(dump('nope')), null);
  assert.equal(readCode('no tree'), null);
});
