import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreFiles } from '../loop/predict-risks.mjs';

test('predict-risks skips low-risk doc/i18n edits (0 wasted tokens)', () => {
  const r = scoreFiles(['docs/PROGRESS.md', 'packages/shared/src/i18n/en.ts']);
  assert.equal(r.tier, 'skip');
  assert.equal(r.agents, 0);
});

test('predict-risks recommends 1 focused agent for single-domain db or native edit', () => {
  const r = scoreFiles(['apps/mobile/src/core/db.ts']);
  assert.equal(r.tier, 'focused');
  assert.equal(r.agents, 1);
  assert.ok(r.checks.some((c) => c.includes('kv uses key/value')));
});

test('predict-risks recommends 2 deep agents for multi-domain + hotspot edits', () => {
  const hotspots = new Set(['apps/mobile/src/core/db.ts']);
  const r = scoreFiles(
    ['apps/mobile/src/core/db.ts', 'packages/platform/android/src/main/java/app/crewmap/platform/AlertBubble.kt'],
    hotspots,
  );
  assert.equal(r.tier, 'deep');
  assert.equal(r.agents, 2);
  assert.deepEqual(r.hitHotspots, ['apps/mobile/src/core/db.ts']);
});
