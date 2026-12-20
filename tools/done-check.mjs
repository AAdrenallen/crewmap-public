#!/usr/bin/env node
// Definition of done for a feature, by decision id: is it decided, tested, WIRED INTO THE APP and recorded?
//   node tools/done-check.mjs D97 [-- <paths...>]      working tree (+ commits whose message cites D97, + files citing D97)
//   node tools/done-check.mjs D90 --at 31f7442          the tree at a commit (calibration: logic-only commits fail)
//   node tools/done-check.mjs D97 --agent <id>          also record the result in the agent ledger (tools/agent/ledger.mjs)
// Feature files = files changed by commits whose message cites the id + files whose text cites it + the given paths.
// FAIL lines: no DECISIONS entry; shared logic without a test; new shared exports that no file under apps/mobile/src
// references (the "stopped at a tested logic layer" failure); i18n keys used by feature files missing in en/fr/ru;
// PROGRESS.md never mentions the id. WARN lines: no testID in the feature's .tsx files, no ledger item, no PRODUCT-GAPS line.
// Exit 0 when nothing FAILs. Last line: "done-check Dnn: pass" or "done-check Dnn: FAIL (n)".
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const I18N = ['en', 'fr', 'ru'].map((l) => `packages/shared/src/i18n/${l}.ts`);
const isTest = (p) => /(^|\/)(test|__tests__)\/|\.test\.[mc]?[jt]sx?$/.test(p);
const isLogic = (p) => /^packages\/[^/]+\/src\/.+\.tsx?$/.test(p) && !isTest(p) && !/\/i18n\//.test(p);
const isApp = (p) => /^apps\/mobile\/src\/.+\.[jt]sx?$/.test(p);
/** Build/config files: a decision may be config-only (declared in its DECISIONS entry) and then needs no app wiring. */
const isConfig = (p) => /^(apps\/mobile\/app\.config\.ts|apps\/mobile\/plugins\/.+|\.github\/workflows\/.+)$/.test(p);

/** Exported runtime symbols (types/interfaces excluded: importing only a type wires nothing). */
export function exportedValues(text) {
  const out = new Set();
  for (const m of text.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class|enum)\s+([A-Za-z_$][\w$]*)/gm))
    out.add(m[1]);
  for (const m of text.matchAll(/^export\s*\{([^}]*)\}/gm))
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name && !/^type\s/.test(part.trim())) out.add(name);
    }
  return out;
}

/** i18n keys passed literally to t(...). */
export function usedKeys(text) {
  return new Set([...text.matchAll(/\bt\(\s*['"]([\w.-]+)['"]/g)].map((m) => m[1]));
}

export function hasKey(i18nText, key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*(?:'${k}'|"${k}"|${k})\\s*:`, 'm').test(i18nText);
}

function makeRepo(cwd, at) {
  const git = (...a) => {
    try {
      return execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      return e.status === 1 ? '' : null; // git grep exits 1 on "no match"
    }
  };
  const read = (p, rev = at) =>
    rev ? git('show', `${rev}:${p}`) ?? '' : existsSync(join(cwd, p)) ? readFileSync(join(cwd, p), 'utf8') : '';
  // Paths containing any of the words (whole word, fixed string) under the given dirs, at `at` or in the working tree.
  const grepFiles = (words, dirs) => {
    if (!words.length) return [];
    const args = ['grep', '-l', '-w', '-F', ...words.flatMap((w) => ['-e', w])];
    const out = at ? git(...args, at, '--', ...dirs) : git(...args, '--untracked', '--', ...dirs);
    return (out ?? '').split('\n').filter(Boolean).map((l) => (at ? l.slice(l.indexOf(':') + 1) : l));
  };
  const grepWords = (words, dirs) => {
    if (!words.length) return new Set();
    const args = ['grep', '-o', '-h', '-w', '-F', ...words.flatMap((w) => ['-e', w])];
    const out = at ? git(...args, at, '--', ...dirs) : git(...args, '--untracked', '--', ...dirs);
    return new Set((out ?? '').split('\n').map((l) => (at ? l.slice(l.indexOf(':') + 1) : l).trim()).filter(Boolean));
  };
  // Many files at once (one `git cat-file --batch` at a commit).
  const readMany = (paths) => {
    if (!at) return paths.map((p) => [p, read(p)]);
    const out = execFileSync('git', ['cat-file', '--batch'], { cwd, input: paths.map((p) => `${at}:${p}`).join('\n') + '\n', maxBuffer: 1 << 28 });
    const res = [];
    let i = 0;
    for (const p of paths) {
      const nl = out.indexOf(10, i);
      const head = out.subarray(i, nl).toString();
      const size = Number(head.split(' ')[2]);
      if (Number.isNaN(size)) { i = nl + 1; res.push([p, '']); continue; }
      res.push([p, out.subarray(nl + 1, nl + 1 + size).toString('utf8')]);
      i = nl + 1 + size + 1;
    }
    return res;
  };
  const list = (dir) =>
    (at ? git('ls-tree', '-r', '--name-only', at, '--', dir) : git('ls-files', '--cached', '--others', '--exclude-standard', '--', dir) ?? '')
      .split('\n').filter(Boolean);
  return { git, read, readMany, list, grepFiles, grepWords };
}

/** Runtime names the app imports from anywhere (named, default, and `ns.name` uses of namespace imports). */
export function importedNames(texts) {
  const names = new Set();
  for (const text of texts) {
    for (const m of text.matchAll(/import\s+(?!type\s)(?:([\w$]+)\s*,\s*)?\{([^}]*)\}\s*from\s*['"][^'"]+['"]/g)) {
      if (m[1]) names.add(m[1]);
      for (const part of m[2].split(',')) {
        const p = part.trim();
        if (!p || /^type\s/.test(p)) continue;
        names.add(p.split(/\s+as\s+/)[0].trim());
      }
    }
    for (const m of text.matchAll(/import\s+(?!type\s)([\w$]+)\s+from\s*['"][^'"]+['"]/g)) names.add(m[1]);
    for (const m of text.matchAll(/import\s+\*\s+as\s+([\w$]+)\s+from/g))
      for (const u of text.matchAll(new RegExp(`\\b${m[1]}\\.([\\w$]+)`, 'g'))) names.add(u[1]);
  }
  return names;
}

export function doneCheck({ id, cwd = process.cwd(), at = null, paths = [] }) {
  const r = makeRepo(cwd, at);
  const res = [];
  const add = (level, check, detail) => res.push({ level, check, detail });
  const idRe = new RegExp(`\\b${id}\\b`);

  // Feature files.
  const log = r.git('log', at ?? 'HEAD', '--no-merges', '--name-only', `--grep=${id}`, '--format=%x01%H%x02%B%x03') ?? '';
  const commits = [];
  for (const chunk of log.split('\x01').slice(1)) {
    const [head, files = ''] = chunk.split('\x03');
    const [sha, body = ''] = head.split('\x02');
    if (idRe.test(body)) commits.push({ sha, files: files.split('\n').map((s) => s.trim()).filter(Boolean) });
  }
  const files = new Set(paths);
  for (const c of commits) for (const f of c.files) files.add(f);
  for (const f of r.grepFiles([id], ['apps/mobile/src', 'packages'])) files.add(f);
  const base = commits.length ? `${commits.at(-1).sha}~1` : at ?? 'HEAD';
  const exists = (p) => (at ? r.git('cat-file', '-e', `${at}:${p}`) !== null : existsSync(join(cwd, p)));
  const all = [...files].filter(exists);
  const logic = all.filter(isLogic);
  const tests = all.filter(isTest);
  const app = all.filter(isApp);
  const config = all.filter(isConfig);

  // 1. Decided.
  const decisions = r.read('docs/DECISIONS.md');
  if (new RegExp(`^(?:## |\\*\\*)${id} [—-]`, 'm').test(decisions)) add('PASS', 'decision', `${id} has a DECISIONS entry`);
  else add('FAIL', 'decision', `docs/DECISIONS.md has no "## ${id} — …" entry (reserve with tools/decision-id.mjs, then write it)`);

  // 2. Logic + test. A config-only decision (declared as such in its DECISIONS entry, and touching nothing but config files) skips both.
  const entry = decisions.split(/^(?=## )/m).find((b) => new RegExp(`^## ${id} [—-]`).test(b)) ?? "";
  const configOnly = !logic.length && !app.length && config.length > 0 && /config-only/i.test(entry);
  if (configOnly) add("PASS", "code", `config-only change declared in DECISIONS: ${config.slice(0, 3).join(", ")}`);
  else if (!logic.length && !app.length) add('FAIL', 'code', `no source file found for ${id} (cite ${id} in a commit message or pass -- <paths>)`);
  else if (!logic.length) add('WARN', 'logic', 'no shared logic file (app-only feature?)');
  else {
    const names = logic.map((p) => p.split('/').pop().replace(/\.tsx?$/, ''));
    const tested = tests.length ? tests : r.grepFiles(names, ['packages']).filter(isTest);
    if (tested.length) add('PASS', 'test', tested.slice(0, 3).join(', '));
    else add('FAIL', 'test', `no test covers ${logic.join(', ')}`);
  }

  // 3. Wired: a new runtime export of the feature's logic is referenced under apps/mobile/src.
  const fresh = new Map();
  for (const p of logic) {
    const now = exportedValues(r.read(p));
    const before = exportedValues(r.read(p, base) || '');
    for (const s of now) if (!before.has(s) && s.length > 2) fresh.set(s, p);
  }
  if (configOnly) add('PASS', 'wired', 'config-only: no app wiring needed');
  else if (!logic.length) add(app.length ? 'PASS' : 'FAIL', 'wired', app.length ? `app files: ${app.slice(0, 3).join(', ')}` : 'nothing in apps/mobile/src');
  else if (!fresh.size) add('WARN', 'wired', 'no new exports in the shared logic; wiring not checked');
  else {
    // Wired = the app imports the new export, or a package source file calls it and that file has an export the app
    // imports (one hop: a helper called by an already-wired function). A bare word match is not enough ("spots").
    const appNames = importedNames(r.readMany(r.list('apps/mobile/src').filter((p) => /\.[jt]sx?$/.test(p))).map(([, t]) => t));
    const used = [];
    for (const s of fresh.keys()) {
      if (appNames.has(s)) { used.push(s); continue; }
      const callers = r.grepFiles([s], ['packages']).filter((p) => isLogic(p));
      const ref = new RegExp(`(?<!(?:function|const|let|var|class|export)\\s+)\\b${s.replace(/\$/g, '\\$')}\\b`);
      for (const [p, text] of r.readMany(callers)) {
        const sameSymbol = p === fresh.get(s) || importedNames([text]).has(s); // not an unrelated function of the same name
        if (sameSymbol && ref.test(text) && [...exportedValues(text)].some((e) => e !== s && appNames.has(e))) { used.push(`${s} (via caller)`); break; }
      }
    }
    const unwired = [...fresh.keys()].filter((s) => !used.some((u) => u.split(' ')[0] === s));
    if (!used.length)
      add('FAIL', 'wired', `the app imports none of the new exports (${[...fresh.keys()].slice(0, 6).join(', ')}): wire it into the app (UI, strings, trigger)`);
    else add('PASS', 'wired', `app uses ${used.slice(0, 4).join(', ')}${unwired.length ? `; not imported: ${unwired.slice(0, 4).join(', ')}` : ''}`);
  }

  // 4. Strings exist in every language.
  const keys = new Set();
  for (const p of [...app, ...logic]) for (const k of usedKeys(r.read(p))) keys.add(k);
  if (keys.size) {
    const missing = [];
    for (const f of I18N) {
      const text = r.read(f);
      const lang = f.match(/(\w+)\.ts$/)[1];
      for (const k of keys) if (!hasKey(text, k)) missing.push(`${lang}:${k}`);
    }
    if (missing.length) add('FAIL', 'i18n', `missing ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` (+${missing.length - 8})` : ''}`);
    else add('PASS', 'i18n', `${keys.size} key(s) in en/fr/ru`);
  }

  // 5. Testable UI.
  const tsx = app.filter((p) => p.endsWith('.tsx'));
  if (tsx.length) {
    if (tsx.some((p) => /\btestID=/.test(r.read(p)))) add('PASS', 'testID', 'present');
    else add('WARN', 'testID', `no testID in ${tsx.slice(0, 3).join(', ')} (Maestro cannot address it)`);
  }

  // 6. Recorded.
  if (idRe.test(r.read('docs/PROGRESS.md'))) add('PASS', 'progress', 'PROGRESS.md mentions it');
  else add('FAIL', 'progress', `docs/PROGRESS.md never mentions ${id}`);
  if (!idRe.test(r.read('docs/UNVERIFIED.md'))) add('WARN', 'ledger', `no ${id} item in docs/UNVERIFIED.md (fine only if verified on the phone)`);
  if (!idRe.test(r.read('docs/PRODUCT-GAPS.md'))) add('WARN', 'gaps', `docs/PRODUCT-GAPS.md has no ${id} line (re-rank)`);

  const fails = res.filter((x) => x.level === 'FAIL').length;
  return { id, at, pass: fails === 0, fails, results: res, files: all };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const dd = argv.indexOf('--');
  const paths = dd >= 0 ? argv.slice(dd + 1) : [];
  const opts = dd >= 0 ? argv.slice(0, dd) : argv;
  const opt = (k) => (opts.includes(k) ? opts[opts.indexOf(k) + 1] : null);
  const id = opts.find((a) => /^D\d+$/.test(a));
  if (!id) {
    console.error('usage: done-check.mjs Dnn [--at <sha>] [--agent <id>] [-- <paths...>]');
    process.exit(2);
  }
  const out = doneCheck({ id, at: opt('--at'), paths });
  for (const x of out.results) if (x.level !== 'PASS' || opts.includes('-v')) console.log(`${x.level} ${x.check}: ${x.detail}`);
  console.log(`done-check ${id}${out.at ? ` @${out.at}` : ''}: ${out.pass ? 'pass' : `FAIL (${out.fails})`}`);
  const agent = opt('--agent');
  if (agent) {
    const { record } = await import('./agent/ledger.mjs');
    record({ event: 'check', agent, decision: id, result: out.pass ? 'pass' : 'fail', detail: out.results.filter((x) => x.level === 'FAIL').map((x) => x.check).join(',') });
  }
  process.exit(out.pass ? 0 : 1);
}
