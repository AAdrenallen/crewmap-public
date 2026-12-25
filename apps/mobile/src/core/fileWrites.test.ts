import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(__dirname, '..');

describe('expo-file-system calls', () => {
  // D161: `write`, `copy` and `move` became async in SDK 58. Without `await` the next line sees an empty file, and a
  // full disk goes unnoticed. `*Sync` where a caller cannot wait.
  it('are awaited wherever a file is written, copied or moved', () => {
    const bad: string[] = [];
    for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) continue;
      const text = readFileSync(join(src, f), 'utf8');
      if (!text.includes("'expo-file-system'") && !f.endsWith('backupFile.ts')) continue;
      text.split('\n').forEach((l, i) => {
        if (/(?<!await )(?<![\w.)])(new File\(.*\)|[\w.]+(\(\))?)\.(write|copy|move)\(/.test(l) && !/^\s*(\*|\/\/)/.test(l)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
