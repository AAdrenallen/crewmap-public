// Agent ledger: one JSON line per event, shared by every worktree of this clone (<git common dir>/crewmap-agents/).
// Events: start (lead registers a subagent), check (done-check result), resend, end. Read by tools/agent/agents.mjs,
// tools/done-check.mjs --agent and tools/loop/metrics.mjs (first-pass, re-send and per-model rates).
// AGENT_LEDGER=<file> overrides the location (tests).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

export function ledgerPath() {
  if (process.env.AGENT_LEDGER) return process.env.AGENT_LEDGER;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return join(common, 'crewmap-agents', 'ledger.jsonl');
  } catch {
    return join('.cache', 'agents', 'ledger.jsonl');
  }
}

export function record(ev, path = ledgerPath()) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ ts: new Date().toISOString(), ...ev }) + '\n');
}

export function readEvents(path = ledgerPath()) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

export const OPEN_HOURS = 6; // an agent with no end event lapses after this long

/** Fold events into one record per agent. firstPass: result of the first check (null: never checked). */
export function agents(events, now = Date.now()) {
  const by = new Map();
  for (const e of events) {
    if (!e.agent) continue;
    const a = by.get(e.agent) ?? { id: e.agent, checks: [], resends: 0, ended: false, owns: [] };
    if (e.event === 'start') Object.assign(a, { task: e.task, type: e.type ?? 'feature', model: e.model, effort: e.effort, decision: e.decision, owns: e.owns ?? [], mode: e.mode ?? 'shared', startedAt: e.ts });
    if (e.event === 'check') a.checks.push({ ts: e.ts, result: e.result, detail: e.detail ?? '' });
    if (e.event === 'resend') a.resends++;
    if (e.event === 'end') a.ended = true;
    by.set(e.agent, a);
  }
  for (const a of by.values()) {
    const firstOk = a.checks.findIndex((c) => c.result === 'pass');
    // A failing check before the first pass OR an explicit resend after a pass means the agent needed a re-send.
    a.firstPass = a.checks.length ? a.checks[0].result === 'pass' && a.resends === 0 : null;
    a.resends = Math.max(a.resends, firstOk < 0 ? a.checks.length : firstOk);
    a.open = !a.ended && a.startedAt != null && now - Date.parse(a.startedAt) < OPEN_HOURS * 3600e3;
  }
  return [...by.values()];
}

/** First-pass rate and mean re-sends per model/effort/type (agents with at least one check). */
export function stats(list) {
  const g = new Map();
  for (const a of list) {
    if (a.firstPass == null) continue;
    const k = `${a.type}\t${a.model ?? '?'}\t${a.effort ?? '?'}`;
    const s = g.get(k) ?? { type: a.type, model: a.model ?? '?', effort: a.effort ?? '?', n: 0, pass: 0, resends: 0 };
    s.n++;
    if (a.firstPass) s.pass++;
    s.resends += a.resends;
    g.set(k, s);
  }
  return [...g.values()].map((s) => ({ ...s, rate: s.pass / s.n, meanResends: s.resends / s.n }));
}

// Cheapest first across Claude and Gemini. The suggestion is the first config with enough samples and >= bar first-pass rate.
export const COST_ORDER = ['haiku/low', 'gemini/low', 'sonnet/low', 'gemini/medium', 'sonnet/medium', 'opus/low', 'gemini/high', 'sonnet/high', 'opus/medium', 'opus/high'];
export function suggest(statRows, type, { minN = 3, bar = 0.8 } = {}) {
  const rows = statRows.filter((s) => s.type === type);
  for (const c of COST_ORDER) {
    const s = rows.find((r) => `${r.model}/${r.effort}` === c);
    if (s && s.n >= minN && s.rate >= bar) return { config: c, ...s };
  }
  return null;
}

// Files several agents edit at once in one checkout: whole-file commits there sweep other agents' hunks.
export const HOT = /(^|\/)i18n\/[a-z]{2}\.ts$|(^|\/)(store|companions|engine)\.tsx?$|^docs\/(PROGRESS|UNVERIFIED|DECISIONS|PRODUCT-GAPS)\.md$/;
