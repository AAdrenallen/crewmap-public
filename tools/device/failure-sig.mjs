#!/usr/bin/env node
// Failure-signature memory for device runs (run by run-maestro.sh after a failing run).
// Classifies each failed flow from junit + abort.txt + maestro.log + the collected app errors into ONE signature, in a
// fixed precedence (lock screen and driver death before LogBox, LogBox before network, network before "element
// timeout") so a failure is not blamed on the network when the phone was locked (LEARNINGS L1/L2). Appends one row per
// failure to .cache/device-failures.tsv and prints "seen before (N x)" plus the fix from tools/device/known-fixes.tsv.
// A signature seen again AFTER its fix line's date is flagged: the recorded fix did not hold.
//   node tools/device/failure-sig.mjs [--outdir .cache/maestro] [--errors .cache/test-errors.txt] [--no-record]
import { readFileSync, existsSync, readdirSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const read = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8') : '');

/** Failed testcases in a junit report: [{ flow, msg }]. */
export function junitFailures(xml, fallbackFlow = '') {
  const out = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const f = /<failure[^>]*?(?:message="([^"]*)")?[^>]*>([\s\S]*?)<\/failure>|<failure[^>]*message="([^"]*)"[^>]*\/>/.exec(m[2] ?? '');
    if (!f) continue;
    const file = /file="([^"]*)"/.exec(m[1])?.[1] ?? '';
    const flow = file ? file.split(/[\\/]/).pop().replace(/\.ya?ml$/, '') : fallbackFlow;
    out.push({ flow, msg: (f[2] || f[1] || f[3] || '').trim() });
  }
  return out;
}

const ELEMENT = /(?:id: ([\w-]+(?: [\w-]+)*) is visible|Id matching regex: ([\w-]+)|Element not found: Text matching regex: (.+)$)/m;

/** One signature for a failure given the run's shared evidence. */
export function classify({ msg = '', abort = '', mlog = '', errors = '' }) {
  const all = `${msg}\n${abort}`;
  if (/lock screen|phone is locked|keyguard/i.test(all)) return 'locked';
  if (/DeviceServerDied|StatusRuntimeException: UNAVAILABLE|device server died/i.test(`${all}\n${mlog}`)) return 'maestro-driver';
  if (/FATAL EXCEPTION|app process died|Invariant Violation|red box|JS render error/i.test(`${all}\n${errors}`)) return 'app-crash';
  if (/Unable to load script|Could not connect to development server|dev launcher|dev menu in front/i.test(all)) return 'metro-bundle';
  if (/home launcher/i.test(all)) return 'app-left';
  const el = ELEMENT.exec(msg);
  const id = el ? (el[1] ?? el[2] ?? el[3]).trim().replace(/\s+/g, '_') : null;
  const appErrors = errors.split('\n').filter((l) => /CMERRLOG|ReactNativeJS|LogBox/.test(l));
  const net = /UnknownHost|Network request failed|SocketTimeout|ENOTFOUND|ECONNRESET|timed out/i;
  if (id && appErrors.some((l) => !net.test(l))) return `logbox-overlay:${id}`;
  if (id && net.test(errors)) return `network-suspect:${id}`;
  if (id) return `element-timeout:${id}`;
  return /Unknown error/i.test(msg) ? 'maestro-unknown' : 'unknown';
}

/** known-fixes.tsv: "signature-prefix<TAB>YYYY-MM-DD<TAB>fix". Longest matching prefix wins. */
export function knownFix(sig, tsv) {
  let best = null;
  for (const line of tsv.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [prefix, date, fix] = line.split('\t');
    if (sig.startsWith(prefix) && (!best || prefix.length > best.prefix.length)) best = { prefix, date, fix };
  }
  return best;
}

/** History rows "ts<TAB>commit<TAB>flow<TAB>signature<TAB>detail" → { n, last, sinceFix }. */
export function history(sig, tsv, fixDate) {
  const rows = tsv.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')).filter((r) => r[3] === sig);
  return { n: rows.length, last: rows.at(-1)?.[0]?.slice(0, 10) ?? null, sinceFix: fixDate ? rows.filter((r) => r[0].slice(0, 10) > fixDate).length : 0 };
}

export function report(failures, { histTsv = '', fixesTsv = '', today = new Date().toISOString().slice(0, 10) } = {}) {
  return failures.map(({ flow, sig, msg }) => {
    const fix = knownFix(sig, fixesTsv);
    const h = history(sig, histTsv, fix?.date);
    const seen = h.n ? `seen before ${h.n}x, last ${h.last}` : 'new signature';
    const recurred = fix?.date ? h.sinceFix + (today > fix.date ? 1 : 0) : 0;
    const tail = fix
      ? `known fix: ${fix.fix}${recurred ? ` (WARNING: recurred ${recurred}x after that fix was recorded on ${fix.date}; the fix did not hold)` : ''}`
      : 'no known fix: once diagnosed, add "<signature>\\t<date>\\t<fix>" to tools/device/known-fixes.tsv';
    return `failure-sig: ${flow || 'run'} -> ${sig} (${seen}); ${tail}${msg ? `\n  message: ${msg.slice(0, 140)}` : ''}`;
  });
}

function main() {
  const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
  const root = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  if (process.argv.includes('--top')) {
    // pnpm loop: the most frequent signatures of the last 30 days with their fixes.
    const since = new Date(Date.now() - 30 * 86400e3).toISOString();
    const counts = new Map();
    for (const r of read(join(root, '.cache/device-failures.tsv')).split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')))
      if (r[0] >= since) counts.set(r[3], (counts.get(r[3]) ?? 0) + 1);
    const fixes = read(join(root, 'tools/device/known-fixes.tsv'));
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, Number(arg('--top', '3')) || 3);
    if (!top.length) console.log('failure-sig: no device failures recorded in 30 days');
    for (const [sig, n] of top) console.log(`failure-sig: ${sig} ${n}x in 30 d; ${knownFix(sig, fixes)?.fix ?? 'no known fix yet'}`);
    return;
  }
  const outdir = arg('--outdir', join(root, '.cache/maestro'));
  const abort = read(join(outdir, 'abort.txt'));
  const mlog = read(join(outdir, 'maestro.log')).split('\n').slice(-200).join('\n');
  const errors = read(arg('--errors', join(root, '.cache/test-errors.txt')));
  const fails = [];
  if (existsSync(outdir))
    for (const f of readdirSync(outdir).filter((n) => /^report.*\.xml$/.test(n)))
      fails.push(...junitFailures(read(join(outdir, f)), f.replace(/^report-?|\.xml$/g, '')));
  // Aborted or not-run flows leave no junit failure: one entry per "ABORT/FAIL <label>" line.
  for (const m of abort.matchAll(/^run-maestro: (?:ABORT|FAIL) (\S+) (.*)$/gm))
    if (!fails.some((f) => f.flow === m[1])) fails.push({ flow: m[1], msg: m[2] });
  if (!fails.length) return;
  const sigs = fails.map((f) => ({ ...f, sig: classify({ msg: f.msg, abort, mlog, errors }) }));
  const histPath = join(root, '.cache/device-failures.tsv');
  console.log(report(sigs, { histTsv: read(histPath), fixesTsv: read(join(root, 'tools/device/known-fixes.tsv')) }).join('\n'));
  if (process.argv.includes('--no-record')) return;
  let commit = '';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', cwd: root }).trim();
  } catch {
    /* not a repo */
  }
  mkdirSync(dirname(histPath), { recursive: true });
  const ts = new Date().toISOString();
  for (const s of sigs) appendFileSync(histPath, [ts, commit, s.flow, s.sig, s.msg.replace(/\s+/g, ' ').slice(0, 200)].join('\t') + '\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
