// tools/device/failure-sig.mjs: one signature per device failure, precedence lock > driver > LogBox > network > timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { junitFailures, classify, knownFix, history, report } from '../device/failure-sig.mjs';

const fixes = readFileSync(join(import.meta.dirname, '..', 'device', 'known-fixes.tsv'), 'utf8');
const xml = `<testsuites><testsuite>
<testcase name="F2" file="apps\\mobile\\.maestro\\06_driving_emote.yaml" time="1"><failure>Assertion is false: id: emote-popup is visible</failure></testcase>
<testcase name="ok" file="apps/mobile/.maestro/01_x.yaml" status="SUCCESS"/>
<testcase name="F3" file="apps/mobile/.maestro/03_trip_detail.yaml"><failure>Element not found: Id matching regex: trip-row-0</failure></testcase>
</testsuite></testsuites>`;

test('junitFailures reads failed cases and the flow file name', () => {
  assert.deepEqual(junitFailures(xml), [
    { flow: '06_driving_emote', msg: 'Assertion is false: id: emote-popup is visible' },
    { flow: '03_trip_detail', msg: 'Element not found: Id matching regex: trip-row-0' },
  ]);
});

test('precedence: a locked phone wins over network errors (L1)', () => {
  const msg = 'Assertion is false: id: friend-card-Demo Alex is visible';
  const errors = 'W/ReactNativeJS: Network request failed';
  assert.equal(classify({ msg, abort: 'run-maestro: ABORT 09 phone lock screen is showing', errors }), 'locked');
  assert.equal(classify({ msg, errors }), 'network-suspect:friend-card-Demo_Alex');
  assert.equal(classify({ msg, errors: 'CMERRLOG {"kind":"console.error","msg":"Each child needs a key"}' }), 'logbox-overlay:friend-card-Demo_Alex');
  assert.equal(classify({ msg }), 'element-timeout:friend-card-Demo_Alex');
  assert.equal(classify({ msg, mlog: 'DeviceServerDied' }), 'maestro-driver');
  assert.equal(classify({ msg: 'Unknown error' }), 'maestro-unknown');
});

test('known fixes: longest prefix wins; recurrence after the fix date is flagged', () => {
  assert.match(knownFix('element-timeout:trip-map', fixes).fix, /30 s swipe/);
  assert.match(knownFix('element-timeout:other', fixes).fix, /really absent/);
  const hist = '2026-11-30T10:00:00Z\tabc\t03\telement-timeout:trip-map\tx\n2026-12-03T10:00:00Z\tdef\t03\telement-timeout:trip-map\tx\n';
  assert.deepEqual(history('element-timeout:trip-map', hist, '2026-12-01'), { n: 2, last: '2026-12-03', sinceFix: 1 });
  const out = report([{ flow: '03', sig: 'element-timeout:trip-map', msg: '' }], { histTsv: hist, fixesTsv: fixes })[0];
  assert.match(out, /seen before 2x/);
  assert.match(out, /did not hold/);
  assert.match(report([{ flow: '10', sig: 'unknown', msg: '' }], { fixesTsv: fixes })[0], /new signature.*no known fix/);
});
