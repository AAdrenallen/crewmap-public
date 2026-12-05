#!/usr/bin/env node
// Zero-token deterministic Risk & Check Predictor for CrewMap (Claude + Gemini).
// Analyzes git diff (or recent commits) + historical fix-churn hotspots to:
//   1. Predict WHERE bugs will arise before they ship.
//   2. Emit the exact targeted adversarial checklist (minimizing wasted tokens).
//   3. Output a token-budgeted review tier: skip (0 agents) | focused (1 agent) | deep (2 agents).
// Usage: node tools/loop/predict-risks.mjs [--base HEAD~1] [--json]
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

const RULES = [
  {
    id: 'native-android',
    match: /\.kt$/,
    weight: 30,
    checks: [
      'Verify native clamps (e.g. AlertBubble MAX_MS) match JS caller expectations',
      'Verify synchronized/Volatile lock ordering (no bridge emit inside lock; re-check state inside lock)',
      'Verify zero blocking NetworkCallback/wakelock on cellular or background',
    ],
  },
  {
    id: 'sqlite-db',
    match: /apps\/mobile\/src\/core\/db\.ts$/,
    weight: 35,
    checks: [
      'Verify every SQL column name matches CREATE TABLE in MIGRATIONS (e.g. kv uses key/value, not k/v)',
      'Verify MIGRATIONS is append-only and wipeAll() matches active tables',
    ],
  },
  {
    id: 'webrtc-p2p',
    match: /(packages\/p2p\/|packages\/platform\/src\/rtc\/)/,
    weight: 30,
    checks: [
      'Verify offer/answer glare & sigChain serialization (never delete sigChain/earlyIce mid-offer)',
      'Verify all peer maps/buffers are bounded or self-cleaned on settle',
    ],
  },
  {
    id: 'three-3d',
    match: /(avatar3d\/|Diorama|Stage|3D\.tsx$)/,
    weight: 25,
    checks: [
      'Verify cloned Three.js materials/geometries are disposed on unmount, prop change, and cancelled async loads',
      'Verify frameloop="demand" or unmount when paused/backgrounded/unfocused (0% idle GPU)',
    ],
  },
  {
    id: 'audio-media',
    match: /(audio\/|walkie\.ts$|musicQueue\.ts$)/,
    weight: 20,
    checks: [
      'Verify recorded bitrate * maxClipMs fits under maxClipBytes with container overhead',
      'Verify TTS ducking is not overridden by explicit volume: 1 and temp files delete in finally',
    ],
  },
  {
    id: 'battery-bg',
    match: /(tracking\.ts$|copilot\.ts$|engine\.ts$|pulseWidget)/,
    weight: 20,
    checks: [
      'Verify zero new background GPS/network timers or 1 Hz store allocations when idle',
      'Verify timers are cleared on stop()/restartForBenchmark()',
    ],
  },
  {
    id: 'settings-ui',
    match: /apps\/mobile\/src\/app\/settings\//,
    weight: 15,
    checks: [
      'Verify toggling a setting ON/OFF immediately triggers its runtime side effect (start/stop/sync/clear)',
    ],
  },
];

export function scoreFiles(files, hotspots = new Set()) {
  let score = 0;
  const triggered = [];
  const checks = new Set();
  const hitHotspots = [];

  for (const f of files) {
    if (hotspots.has(f)) {
      score += 15;
      hitHotspots.push(f);
    }
    for (const r of RULES) {
      if (r.match.test(f) && !triggered.includes(r.id)) {
        score += r.weight;
        triggered.push(r.id);
        for (const c of r.checks) checks.add(c);
      }
    }
  }
  if (files.length >= 6) score += 10;
  const clamped = Math.min(100, score);
  const tier = clamped >= 61 ? 'deep' : clamped >= 26 ? 'focused' : 'skip';
  const agents = tier === 'deep' ? 2 : tier === 'focused' ? 1 : 0;
  return { score: clamped, tier, agents, triggered, hitHotspots, checks: [...checks] };
}

export function getHotspots(cwd = root, limit = 60) {
  const raw = execFileSync(
    'git',
    ['log', `-n`, String(limit), '--no-merges', '--grep=^fix', '--name-only', '--format='],
    { cwd, encoding: 'utf8' },
  );
  const counts = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const f = line.trim();
    if (!f || !/^(apps|packages)\//.test(f)) continue;
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, n]) => n >= 2).map(([f]) => f));
}

export function getChangedFiles(cwd = root, base = null) {
  const args = base ? ['diff', '--name-only', base] : ['diff', '--name-only', 'HEAD'];
  const out = execFileSync('git', args, { cwd, encoding: 'utf8' });
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const baseIdx = process.argv.indexOf('--base');
  const base = baseIdx >= 0 ? process.argv[baseIdx + 1] : null;
  const files = getChangedFiles(root, base);
  const hotspots = getHotspots(root);
  const res = scoreFiles(files, hotspots);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ files, ...res }, null, 2));
  } else {
    console.log(`predict-risks: score=${res.score}/100 tier=${res.tier} (recommended adversarial agents: ${res.agents})`);
    if (res.hitHotspots.length) console.log(`  hotspots: ${res.hitHotspots.join(', ')}`);
    if (res.triggered.length) console.log(`  domains:  ${res.triggered.join(', ')}`);
    for (const c of res.checks) console.log(`  - [ ] ${c}`);
  }
}
