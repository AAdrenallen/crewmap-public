// Self-tests for tools/device/target-guard.sh, with a fake adb.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASH = process.platform === 'win32' ? (process.env.SHELL || 'bash') : 'bash';

function run(devices, serial) {
  const dir = mkdtempSync(join(tmpdir(), 'tg-'));
  const adb = join(dir, 'adb').replace(/\\/g, '/');
  const list = Object.keys(devices).map((s) => `${s}\\tdevice`).join('\\n');
  const cases = Object.entries(devices).map(([s, c]) => `  ${s}) echo "${c}" ;;`).join('\n');
  writeFileSync(adb, `#!/usr/bin/env bash\nif [ "$1" = devices ]; then printf 'List of devices attached\\n${list}\\n'; exit 0; fi\ncase "$2" in\n${cases}\nesac\n`);
  chmodSync(adb, 0o755);
  const env = { ...process.env, ADB: adb };
  delete env.ANDROID_SERIAL;
  if (serial) env.ANDROID_SERIAL = serial;
  const r = spawnSync(BASH, ['-c', 'source tools/device/target-guard.sh && echo "$ANDROID_SERIAL"'], { env, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout ?? '').trim() };
}

test('skips a TV and picks the only phone', () => {
  assert.deepEqual(run({ tv1: 'tv,nosdcard', phone1: 'nosdcard' }), { code: 0, out: 'phone1' });
});

test('refuses a TV alone, a TV asked for by serial, and two phones', () => {
  assert.equal(run({ tv1: 'tv' }).code, 1);
  assert.equal(run({ tv1: 'tv' }, 'tv1').code, 1);
  assert.equal(run({ a: 'phone', b: 'phone' }).code, 1);
});

test('every device script that drives adb sources the guard', () => {
  for (const f of ['device/run-maestro.sh', 'device/dev-link.sh', 'device/voice-bench.sh', 'device/battery-window.sh', 'device/collect-errors.sh', 'device/perf-snapshot.sh', 'dev-relaunch.sh', 'android-dev.sh']) {
    assert.match(readFileSync(`tools/${f}`, 'utf8'), /target-guard\.sh/, f);
  }
});

test('Maestro is always told which device', () => {
  const s = readFileSync('tools/device/run-maestro.sh', 'utf8');
  for (const l of s.split('\n').filter((l) => /\bmaestro\b.*\btest "?[$-]/.test(l) && !l.trim().startsWith('#'))) assert.match(l, /--udid "\$ANDROID_SERIAL"/, l);
  assert.equal(s.match(/maestro --udid "\$ANDROID_SERIAL" test/g)?.length, 2);
});
