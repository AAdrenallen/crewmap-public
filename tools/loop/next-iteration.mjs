#!/usr/bin/env node
// Autonomous next-iteration selector for Claude & Gemini self-improvement loops.
// Reads docs/metrics/hygiene/ledger/gaps and outputs ONE prioritized, ready-to-run iteration directive.
// Usage: node tools/loop/next-iteration.mjs [--json]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanRepo } from './perf-hygiene.mjs';
import { compute, parseLog, withAgents, worst } from './metrics.mjs';
import { agents, readEvents, stats, suggest } from '../agent/ledger.mjs';

const root = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function runNode(rel, args = []) {
  try {
    return { ok: true, out: execFileSync(process.execPath, [join(root, rel), ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim() };
  }
}

export function planNext() {
  const docs = runNode('tools/check-docs.mjs');
  const handoff = runNode('tools/check-handoff.mjs');
  const hygiene = scanRepo(root);
  const unverifiedPath = join(root, 'docs/UNVERIFIED.md');
  const openUnverified = existsSync(unverifiedPath) ? (readFileSync(unverifiedPath, 'utf8').match(/^- \[ \]/gm) ?? []).length : 0;
  const gapRes = runNode('tools/next-gap.mjs');
  const gapLines = gapRes.out.split(/\r?\n/).filter(Boolean);
  const raw = execFileSync('git', ['log', '--numstat', '--no-merges', '--date=short', '--format=%x01%h%x02%at%x02%ad%x02%s%x02%b%x03'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  const list = agents(readEvents());
  const rows = withAgents(compute(parseLog(raw)), list).slice(-5);
  const worstMetric = worst(rows);
  const pickModel = suggest(stats(list), 'feature')?.config ?? 'sonnet/medium or gemini/medium';
  // Detect recent feat/fix commits touching apps/ or packages/ that landed without an Adversarial: review trailer.
  const recentRaw = execFileSync(
    'git',
    ['log', '-n', '5', '--no-merges', '--format=%h%x02%s%x02%b%x03', '--', 'apps/', 'packages/'],
    { cwd: root, encoding: 'utf8' },
  );
  const unreviewed = recentRaw
    .split('\x03')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, subj, body = ''] = r.split('\x02');
      return { sha, subj, hasAdv: /^Adversarial:/m.test(body) };
    })
    .filter((c) => /^(feat|fix)(\(|:)/i.test(c.subj) && !c.hasAdv);

  let action;
  if (!docs.ok || !handoff.ok) {
    action = { kind: 'fix-docs', priority: 1, reason: !docs.ok ? docs.out : handoff.out, cmd: 'node tools/check-docs.mjs && node tools/check-handoff.mjs' };
  } else if (hygiene.length > 0) {
    action = { kind: 'fix-hygiene', priority: 2, reason: `${hygiene.length} perf-hygiene issue(s)`, cmd: 'node tools/loop/perf-hygiene.mjs --strict', details: hygiene.slice(0, 5) };
  } else if (unreviewed.length > 0) {
    const shas = unreviewed.map((c) => c.sha).join(' ');
    action = {
      kind: 'adversarial-audit',
      priority: 2.5,
      reason: `${unreviewed.length} recent feat/fix commit(s) lack an Adversarial: review (${shas})`,
      cmd: `git show --stat ${shas}`,
    };
  } else if (worstMetric && worstMetric.gap > 0.15) {
    action = { kind: 'improve-loop', priority: 3, reason: `worst metric ${worstMetric.metric} (${(worstMetric.value * 100).toFixed(0)}% vs target ${(worstMetric.target * 100).toFixed(0)}%)`, cmd: 'node tools/loop/metrics.mjs 5' };
  } else {
    const agentSafe = gapLines.find((l) => l.startsWith('next agent-safe gap')) ?? gapLines[0] ?? 'restock PRODUCT-GAPS';
    action = { kind: 'feature', priority: 4, reason: agentSafe, recommendedModel: pickModel, openUnverified };
  }
  return { action, openUnverified, worstMetric, recommendedModel: pickModel, hygieneCount: hygiene.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const plan = planNext();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(plan, null, 2));
  } else {
    console.log(`next-iteration: [${plan.action.kind}] ${plan.action.reason}`);
    console.log(`  model: ${plan.recommendedModel} | unverified: ${plan.openUnverified} | perf-hygiene: ${plan.hygieneCount}`);
    if (plan.action.cmd) console.log(`  run: ${plan.action.cmd}`);
  }
}
