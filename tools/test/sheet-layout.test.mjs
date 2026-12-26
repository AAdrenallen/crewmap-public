// iOS form sheets have no bottom edge: a flex:1 root collapses to nothing (the friend sheet opened blank on iPhone).
// The library sizes only a ScrollView that is the screen's first view, so sheet routes must not wrap or flex:1 it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../../apps/mobile/src/app/', import.meta.url));
const layout = readFileSync(`${app}_layout.tsx`, 'utf8');
const sheets = [...layout.matchAll(/name="([^"]+)" options=\{\{ presentation: 'formSheet'/g)].map((m) => m[1]);
const collapsing = /<(View|ScrollView)\b[^>]*?style=\{\{\s*flex:\s*1\b/;
const styleSheetRef = /<(View|ScrollView)\b[^>]*?styles\.(\w+)/;

test('form sheet routes are found', () => assert.ok(sheets.length >= 8, sheets.join(' ')));

for (const name of sheets) {
  test(`${name}: no flex:1 wrapper or ScrollView as the sheet root`, () => {
    const src = readFileSync(`${app}${name}.tsx`, 'utf8');
    for (const m of src.matchAll(/return \(\s*(?:<>\s*)?(<(?:View|ScrollView)\b[^>]*>)/g)) {
      assert.doesNotMatch(m[1], collapsing);
      const ref = m[1].match(styleSheetRef);
      if (ref) {
        const styleDef = new RegExp(`\\b${ref[2]}\\s*:\\s*\\{[^}]*\\bflex\\s*:\\s*1\\b`);
        assert.doesNotMatch(src, styleDef, `${name}: styles.${ref[2]} uses flex: 1 on a formSheet root`);
      }
    }
  });
}
