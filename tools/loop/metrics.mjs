#!/usr/bin/env node
// Coding-quality trend from git history (docs/IMPROVEMENT-LOOP.md "Metrics"). Batch = calendar day (author date).
// Usage: node tools/loop/metrics.mjs [--batches 5] [--json]. Writes .cache/loop-metrics.tsv.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const HOT = /(i18n|store|PROGRESS\.md)/i;
export const FIX = /\b(fix(es|ed)?|hotfix|revert|repair|oops|regress|correct(ion)?)\b/i;
export const GATE = /\b(lint|typecheck|tsc|verify|format|prettier|test(s)?\b.*\b(fail|red|broken)|ci\b|check-docs|handoff)\b/i;
export const HOT_LINES = 150;
// Docs (PROGRESS, ledger, gaps) are touched by nearly every commit: sharing one is not evidence of rework.
export const isCode = (p) => !/^docs\//.test(p) && !/\.md$/i.test(p);
const DAY = 24 * 3600;

// Input: `git log --numstat --format=%x01%h%x02%at%x02%ad%x02%s%x02%b%x03 --date=short`
export function parseLog(text) {
  const out = [];
  for (const chunk of text.split('\x01').slice(1)) {
    const [head, rest = ''] = chunk.split('\x03');
    const [hash, at, date, subject, body = ''] = head.split('\x02');
    const files = [];
    for (const l of rest.split(/\r?\n/)) {
      const m = l.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (m) files.push({ path: m[3], lines: (+m[1] || 0) + (+m[2] || 0) });
    }
    out.push({ hash, at: +at, date, subject, body, files });
  }
  return out.sort((a, b) => a.at - b.at);
}

export function compute(commits) {
  const byDay = new Map();
  const lastAt = commits.at(-1)?.at ?? 0; // commits younger than 24 h have no full follow-up window: excluded from rework/gate denominators
  commits.forEach((c, i) => {
    const later = commits.slice(i + 1).filter((d) => d.at - c.at <= DAY);
    const paths = new Set(c.files.map((f) => f.path));
    const codePaths = new Set([...paths].filter(isCode));
    const fixer = later.find((d) => FIX.test(d.subject) && d.files.some((f) => codePaths.has(f.path)));
    const gate = later.find((d) => FIX.test(d.subject) && GATE.test(d.subject) && d.files.some((f) => paths.has(f.path)));
    const hot = c.files.filter((f) => HOT.test(f.path)).reduce((n, f) => n + f.lines, 0);
    const d = byDay.get(c.date) ?? { date: c.date, commits: 0, mature: 0, codeMature: 0, rework: 0, gate: 0, sweep: 0, trailer: 0, docsRed: 0, resend: 0, resendKnown: false };
    d.commits++;
    const mature = lastAt - c.at > DAY;
    if (mature) d.mature++;
    if (mature && codePaths.size) d.codeMature++; // docs-only commits are outside the rework denominator
    if (mature && fixer && !FIX.test(c.subject)) d.rework++;
    if (mature && gate) d.gate++;
    if (hot >= HOT_LINES && c.files.length > 3) d.sweep++;
    if (/^(Verified|Unverified):/im.test(c.body)) d.trailer++;
    if (FIX.test(c.subject) && /check-docs|docs (red|fail)|handoff/i.test(c.subject)) d.docsRed++;
    const rs = c.body.match(/^Resends?:\s*(\d+)/im);
    if (rs) { d.resend += +rs[1]; d.resendKnown = true; }
    byDay.set(c.date, d);
  });
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({
    ...d,
    reworkRate: d.codeMature ? d.rework / d.codeMature : null,
    gateFixRate: d.mature ? d.gate / d.mature : null,
    sweepRate: d.commits ? d.sweep / d.commits : 0,
    trailerRate: d.commits ? d.trailer / d.commits : 0,
  }));
}

/** Local calendar day YYYY-MM-DD (matches `git log --date=short`), falling back to ISO slice on invalid input. */
export function localDay(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts).slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Adds agent-ledger columns (tools/agent/ledger.mjs) by the local day of each agent's first done-check. */
export function withAgents(rows, list) {
  const byDay = new Map();
  for (const a of list) {
    if (!a.checks?.length) continue;
    const day = localDay(a.checks[0].ts);
    const d = byDay.get(day) ?? { checked: 0, firstPass: 0, resends: 0 };
    d.checked++;
    if (a.firstPass) d.firstPass++;
    d.resends += a.resends;
    byDay.set(day, d);
  }
  const out = rows.map((r) => ({ ...r }));
  for (const [day, d] of byDay) {
    let r = out.find((x) => x.date === day);
    if (!r) out.push((r = { date: day, commits: 0, reworkRate: null, gateFixRate: null, sweepRate: 0, trailerRate: null, docsRed: 0, resend: 0, resendKnown: false }));
    r.checked = d.checked;
    r.firstPassRate = d.firstPass / d.checked;
    // Prefer ledger resends without double-counting legacy commit-body `Resends: N` trailers for the same day.
    r.resend = Math.max(r.resend, d.resends);
    r.resendKnown = true;
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// Lower is better except the HIGHER ones. Returns the metric whose latest batch is worst against its target.
export const TARGETS = { reworkRate: 0.15, gateFixRate: 0.05, sweepRate: 0.05, trailerRate: 0.8, firstPassRate: 0.8 };
const HIGHER = new Set(['trailerRate', 'firstPassRate']);
export function worst(rows) {
  const last = rows.at(-1);
  if (!last) return null;
  let pick = null;
  for (const [k, t] of Object.entries(TARGETS)) {
    if (last[k] == null) continue;
    const gap = HIGHER.has(k) ? (t - last[k]) / t : (last[k] - t) / Math.max(t, 0.01);
    if (!pick || gap > pick.gap) pick = { metric: k, value: last[k], target: t, gap };
  }
  return pick && pick.gap > 0 ? pick : null;
}

const pct = (x) => x == null ? 'n/a' : (100 * x).toFixed(0) + '%';
export function table(rows) {
  const h = ['day', 'commits', 'rework', 'gate-fix', 'sweep', 'trailers', 'docs-red', 'first-pass', 'resends'];
  const lines = rows.map((r) => [r.date, r.commits, pct(r.reworkRate), pct(r.gateFixRate), pct(r.sweepRate), pct(r.trailerRate), r.docsRed, r.checked ? `${pct(r.firstPassRate)} of ${r.checked}` : 'n/a', r.resendKnown ? r.resend : 'n/a'].join('\t'));
  return [h.join('\t'), ...lines].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const bi = argv.indexOf('--batches');
  const pos = argv.find((a) => /^\d+$/.test(a));
  const n = +(bi >= 0 ? argv[bi + 1] : pos) || 5;
  const raw = execFileSync('git', ['log', '--numstat', '--no-merges', '--date=short', '--format=%x01%h%x02%at%x02%ad%x02%s%x02%b%x03'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const { agents, readEvents, stats, suggest } = await import('../agent/ledger.mjs');
  const list = agents(readEvents());
  const all = withAgents(compute(parseLog(raw)), list);
  const rows = all.slice(-n);
  mkdirSync('.cache', { recursive: true });
  writeFileSync(join('.cache', 'loop-metrics.tsv'), table(all) + '\n');
  const w = worst(rows);
  const st = stats(list);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ rows, worst: w, agents: st }, null, 2));
  } else {
    console.log(table(rows).replace(/\t/g, ' | '));
    console.log(w ? `worst metric: ${w.metric} ${pct(w.value)} (target ${HIGHER.has(w.metric) ? '>=' : '<='}${pct(w.target)}) -> next self-improvement task` : 'worst metric: none (all within target)');
    if (st.length) {
      console.log('agents (type model/effort: first-pass of n, mean re-sends): ' + st.map((s) => `${s.type} ${s.model}/${s.effort}: ${pct(s.rate)} of ${s.n}, ${s.meanResends.toFixed(1)}`).join('; '));
      for (const type of new Set(st.map((s) => s.type))) {
        const s = suggest(st, type);
        if (s) console.log(`model pick for ${type}: ${s.config} (cheapest with >= 80% first pass over >= 3)`);
      }
    } else console.log('agents: no ledger yet (register with tools/agent/agents.mjs start; check with agents.mjs check)');
  }
}
