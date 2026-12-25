#!/usr/bin/env node
// Static CPU/RAM/Battery hygiene guardrail for the improvement loop (tools/loop.sh).
// Catches resource regressions unit tests miss:
//   1. Raw `setInterval(` in UI components (should use `useActiveInterval` so backgrounded screens sleep).
//   2. Duplicate `<VectorSource url="...">` mounts of the same tileset inside one component (multiplies native VRAM).
//   3. Full-object `useApp((s) => s.nav)` subscriptions (re-renders the entire component at 1 Hz during nav).
// Usage: node tools/loop/perf-hygiene.mjs [--strict]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.[jt]sx?$/.test(name) && !/\.test\.[jt]sx?$/.test(name)) out.push(p);
  }
  return out;
}

export function scanFile(rel, text) {
  const issues = [];
  const lines = text.split(/\r?\n/);
  // 1. Raw setInterval in UI files (allow useActiveInterval.ts itself).
  // Files that stop their own timer when the app backgrounds (AppState listener) already sleep.
  if (/^apps\/mobile\/src\/(ui|app)\//.test(rel) && !rel.endsWith('useActiveInterval.ts') && !/AppState\.addEventListener/.test(text)) {
    lines.forEach((l, i) => {
      if (/\bsetInterval\s*\(/.test(l) && !/perf-hygiene-ok/.test(l))
        issues.push(`${rel}:${i + 1}: raw setInterval in UI (use useActiveInterval so backgrounded screens sleep)`);
    });
  }
  // 2. Duplicate VectorSource URLs in one file (e.g. mounting mapbox-streets-v8 in a loop/helper).
  const vecUrls = new Map();
  for (const m of text.matchAll(/<VectorSource\b[^>]*\burl=\{?['"]([^'"]+)['"]\}?/g)) {
    vecUrls.set(m[1], (vecUrls.get(m[1]) ?? 0) + 1);
  }
  for (const [url, n] of vecUrls) {
    if (n > 1) issues.push(`${rel}: ${n} duplicate <VectorSource url="${url}"> mounts (share one source to save native tile RAM)`);
  }
  // 3. Full-object useApp((s) => s.nav) selector in UI (changes at 1 Hz during nav).
  if (/^apps\/mobile\/src\/(ui|app)\//.test(rel)) {
    lines.forEach((l, i) => {
      if (/useApp\(\s*\(\s*\w+\s*\)\s*=>\s*\w+\.nav\s*\)/.test(l) && !/perf-hygiene-ok/.test(l))
        issues.push(`${rel}:${i + 1}: useApp(s => s.nav) subscribes to 1 Hz nav progress; select s.nav?.active or atomic fields`);
    });
  }
  // 4. SQLite kv table uses (key, value), never (k, v) — a column mismatch rolls back retention purge.
  lines.forEach((l, i) => {
    if (/FROM\s+kv\b.*\bWHERE\s+k\b|SELECT\s+k\b.*\bFROM\s+kv\b/i.test(l) && !/perf-hygiene-ok/.test(l))
      issues.push(`${rel}:${i + 1}: kv table columns are (key, value), not (k, v)`);
  });
  // 5. Three.js buildRide/buildAvatar clone materials that must be disposed on unmount.
  if (/^apps\/mobile\/src\/(ui|app)\//.test(rel) && /\bbuild(Ride|Avatar)\s*\(/.test(text) && !/\bdispose(Model)?\b/.test(text)) {
    issues.push(`${rel}: calls buildRide/buildAvatar without disposing cloned Three.js materials on unmount`);
  }
  // 6. Calling another setState inside a React state updater (concurrent-render / StrictMode bug).
  if (/^apps\/mobile\/src\/(ui|app)\//.test(rel)) {
    const nested = /\b(?!setTimeout\b|setInterval\b)set[A-Z]\w*\(\s*\([^)]*\)\s*=>\s*\{[^}]*\b(?!setTimeout\b|setInterval\b)set[A-Z]\w*\s*\(/g;
    for (const m of text.matchAll(nested)) {
      const line = text.slice(0, m.index).split(/\r?\n/).length;
      if (!/perf-hygiene-ok/.test(lines[line - 1] ?? ''))
        issues.push(`${rel}:${line}: nested setState inside a state updater (move side effect outside updater)`);
    }
  }
  return issues;
}

export function scanRepo(root) {
  const src = join(root, 'apps/mobile/src');
  const issues = [];
  for (const f of walk(src)) {
    const rel = relative(root, f).replace(/\\/g, '/');
    issues.push(...scanFile(rel, readFileSync(f, 'utf8')));
  }
  return issues;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const issues = scanRepo(root);
  if (!issues.length) {
    console.log('perf-hygiene: ok');
    process.exit(0);
  }
  for (const l of issues) console.log(`WARN perf-hygiene: ${l}`);
  console.log(`perf-hygiene: ${issues.length} issue(s)`);
  process.exit(process.argv.includes('--strict') ? 1 : 0);
}
