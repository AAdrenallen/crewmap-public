// Self-tests for run-maestro's deduped error summary (tools/device/summarize-errors.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { format, summarize } from '../device/summarize-errors.mjs';

test('app-log and logcat copies of one error count once; repeats are counted', () => {
  const lines = [
    'I/ReactNativeJS(1): CMERRLOG {"t":1,"kind":"console.warn","msg":"retry 1 failed\\nstack"}',
    'I/ReactNativeJS(1): CMERRLOG {"t":2,"kind":"console.warn","msg":"retry 2 failed"}',
    'W/ReactNativeJS(1): retry 3 failed',
    'E/Mapbox(1): [error] style load failed',
    '',
  ];
  const s = summarize(lines);
  assert.equal(s.length, 2);
  assert.deepEqual(s[0], { kind: 'console.warn', msg: 'retry 1 failed\nstack', n: 3 });
  assert.equal(s[1].kind, 'E/Mapbox');
  assert.deepEqual(format(s), ['  [x3] console.warn: retry 1 failed', '  E/Mapbox: [error] style load failed']);
});

test('long messages are truncated to one line', () => {
  const [l] = format(summarize([`E/ReactNativeJS(2): ${'x'.repeat(300)}`]), 50);
  assert.equal(l.length, '  E/ReactNativeJS: '.length + 50);
  assert.ok(l.endsWith('…'));
});
