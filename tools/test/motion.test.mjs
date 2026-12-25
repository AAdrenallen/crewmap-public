import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/mobile/src');

test('every Reanimated entering animation goes through appear() (ui/motion.ts)', () => {
  const bad = readdirSync(src, { recursive: true })
    .filter((f) => String(f).endsWith('.tsx'))
    .flatMap((f) =>
      readFileSync(path.join(src, String(f)), 'utf8')
        .split('\n')
        .flatMap((line, i) => (/entering=\{(?!appear\()/.test(line) ? [`${f}:${i + 1}`] : [])),
    );
  assert.deepEqual(bad, []);
});

test('no hook call hides behind a short circuit (the hook order changes and the screen crashes)', () => {
  const bad = readdirSync(src, { recursive: true })
    .filter((f) => /\.tsx?$/.test(String(f)))
    .flatMap((f) =>
      readFileSync(path.join(src, String(f)), 'utf8')
        .split('\n')
        .flatMap((line, i) => (!/^\s*(\/\/|\/?\*)/.test(line) && /(\|\||&&|\?\?)\s*!?use[A-Z]\w*\(/.test(line) ? [`${f}:${i + 1}`] : [])),
    );
  assert.deepEqual(bad, []);
});
