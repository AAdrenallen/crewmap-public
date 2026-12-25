import test from 'node:test';
import assert from 'node:assert/strict';
import { scanFile } from '../loop/perf-hygiene.mjs';

test('perf-hygiene flags raw setInterval in UI, duplicate VectorSource, and full s.nav selector', () => {
  const issues = scanFile(
    'apps/mobile/src/ui/map/Example.tsx',
    [
      'const nav = useApp((s) => s.nav);',
      'const id = setInterval(() => {}, 1000);',
      '<VectorSource id="a" url="mapbox://mapbox.mapbox-streets-v8" />',
      '<VectorSource id="b" url="mapbox://mapbox.mapbox-streets-v8" />',
    ].join('\n'),
  );
  assert.equal(issues.length, 3);
  assert.match(issues[0], /raw setInterval/);
  assert.match(issues[1], /duplicate <VectorSource/);
  assert.match(issues[2], /useApp\(s => s\.nav\)/);
});

test('perf-hygiene accepts setInterval in files that stop it on AppState background', () => {
  assert.deepEqual(
    scanFile(
      'apps/mobile/src/ui/map/Example.ts',
      "AppState.addEventListener('change', (st) => { if (st !== 'active') stop(); });\nconst id = setInterval(tick, 100);",
    ),
    [],
  );
});

test('perf-hygiene counts the kit disposeModel as disposal of built models', () => {
  const file = 'apps/mobile/src/ui/avatar/Example.tsx';
  assert.deepEqual(scanFile(file, 'const m = await buildRide(a, car);\ndisposeModel(m.root);'), []);
  assert.equal(scanFile(file, 'const m = await buildAvatar(a);').length, 1);
});

test('perf-hygiene allows opt-out comment and ignores non-UI setInterval', () => {
  assert.deepEqual(
    scanFile('apps/mobile/src/ui/Example.tsx', 'setInterval(() => {}, 1000); // perf-hygiene-ok\nconst active = useApp((s) => s.nav?.active === true);'),
    [],
  );
  assert.deepEqual(scanFile('apps/mobile/src/core/service.ts', 'setInterval(() => {}, 1000);'), []);
});
