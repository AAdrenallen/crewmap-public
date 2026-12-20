/**
 * Simulator ratchet (D136): runs the standard sim scenarios over fixed seeds, pools per-row metrics and compares them
 * with the committed baseline (tools/replay/baseline.json). Fails when ANY metric is worse than the baseline beyond its
 * noise tolerance, so a change can make the app better in one aspect but never silently worse in another. MODELLED.
 *
 *   pnpm sim:ratchet                 compare (exit 1 on any regression)
 *   pnpm sim:ratchet -- --update     compare, then write the baseline (refused while anything is worse)
 *   pnpm sim:ratchet -- --only drive-p2p,car-hub   run some rows (no baseline write)
 *   pnpm sim:ratchet -- --json .cache/ratchet.json  also save the current metrics
 *   pnpm sim:ratchet -- --verbose    also list the metrics that got better
 *
 * Every row runs with `RATCHET_SEEDS` seeds (default 3), each in its own process (CPU bound), several at once. Rates
 * are pooled over all seeds (`<metric>#n` = samples) and judged against their binomial noise; the rest are seed means.
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Dir = 'lower' | 'higher';
export interface Tol {
  dir: Dir;
  /** Relative tolerance (fraction of the baseline). */
  rel: number;
  /** Absolute tolerance (metric units). */
  abs: number;
  /** A rate over `<metric>#n` samples: also allow one sample plus 2.8 σ of binomial noise (two independent draws). */
  rate?: boolean;
}

/** Direction and noise tolerance per metric. Fixed seeds: the noise is re-drawn randomness when code changes the draws. */
export const TOLERANCE: Record<string, Tol> = {
  totalKBPerH: { dir: 'lower', rel: 0.02, abs: 0.5 },
  inKBPerH: { dir: 'lower', rel: 0.02, abs: 0.5 },
  outKBPerH: { dir: 'lower', rel: 0.02, abs: 0.5 },
  dupKBPerH: { dir: 'lower', rel: 0.02, abs: 0.5 },
  keepaliveKBPerH: { dir: 'lower', rel: 0.02, abs: 0.2 },
  mobileKBPerH: { dir: 'lower', rel: 0.02, abs: 0.5 },
  mobileMaxKBPerH: { dir: 'lower', rel: 0.03, abs: 0.5 },
  emotes30: { dir: 'higher', rel: 0, abs: 0, rate: true },
  emotes5: { dir: 'higher', rel: 0, abs: 0, rate: true },
  arrivals30: { dir: 'higher', rel: 0, abs: 0, rate: true },
  arrivals5: { dir: 'higher', rel: 0, abs: 0, rate: true },
  appOpen10: { dir: 'higher', rel: 0, abs: 0, rate: true },
  syncBroadcast60: { dir: 'higher', rel: 0, abs: 0, rate: true },
  inbound30: { dir: 'higher', rel: 0, abs: 0, rate: true },
  outsideFixesSeen: { dir: 'higher', rel: 0, abs: 0, rate: true },
  emoteP95S: { dir: 'lower', rel: 0.15, abs: 0.5 },
  arrivalP95S: { dir: 'lower', rel: 0.15, abs: 0.5 },
  staleP50S: { dir: 'lower', rel: 0, abs: 0.5 },
  staleP95S: { dir: 'lower', rel: 0, abs: 0.5 },
  sockets: { dir: 'lower', rel: 0.02, abs: 0.02 },
  keepalivesPerH: { dir: 'lower', rel: 0.02, abs: 0.2 },
  radioWakesPerH: { dir: 'lower', rel: 0.03, abs: 0.2 },
  dozeWakesPerH: { dir: 'lower', rel: 0.02, abs: 0.1 },
  fallbackS: { dir: 'lower', rel: 0.1, abs: 1 },
};

export type Metrics = Record<string, number | null>;
export interface Baseline {
  note: string;
  commit: string;
  seeds: number;
  rows: Record<string, Metrics>;
}

export interface Finding {
  row: string;
  metric: string;
  base: number | null;
  cur: number | null;
  verdict: 'worse' | 'better' | 'same' | 'new' | 'missing';
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isCount = (k: string) => k.endsWith('#n');

/** Slack (metric units) for a metric at baseline `base`; `n` = samples behind a rate. */
export function slackOf(metric: string, base: number, n?: number | null): number {
  const t = TOLERANCE[metric] ?? { dir: 'lower', rel: 0, abs: 0 };
  let s = Math.abs(base) * t.rel + t.abs;
  if (t.rate && isNum(n) && n > 0) {
    const p = Math.min(1, Math.max(0, base));
    s = Math.max(s, 1 / n + 2.8 * Math.sqrt((p * (1 - p)) / n));
  }
  return s;
}

/** One metric against its baseline value: worse / better (beyond tolerance) / same. Unknown metrics compare exactly (lower). */
export function judge(metric: string, base: number | null, cur: number | null, n?: number | null): Finding['verdict'] {
  const t = TOLERANCE[metric] ?? { dir: 'lower', rel: 0, abs: 0 };
  if (!isNum(base) && !isNum(cur)) return 'same';
  // A value that disappeared (no samples any more) is a regression; one that appeared is new information.
  if (!isNum(cur)) return 'worse';
  if (!isNum(base)) return 'new';
  const slack = slackOf(metric, base, n);
  const delta = t.dir === 'lower' ? cur - base : base - cur;
  // 1e-9: floating-point rounding (1 - 0.99 > 0.01) is not a regression.
  if (delta > slack + 1e-9) return 'worse';
  if (delta < -slack - 1e-9) return 'better';
  return 'same';
}

export function compare(base: Baseline['rows'], cur: Baseline['rows']): Finding[] {
  const out: Finding[] = [];
  for (const [row, bm] of Object.entries(base)) {
    const cm = cur[row];
    if (!cm) continue; // row not run (--only)
    for (const [metric, b] of Object.entries(bm)) {
      if (isCount(metric)) continue;
      if (!(metric in cm)) {
        out.push({ row, metric, base: b, cur: null, verdict: 'missing' });
        continue;
      }
      out.push({ row, metric, base: b, cur: cm[metric]!, verdict: judge(metric, b, cm[metric]!, bm[`${metric}#n`]) });
    }
    for (const [metric, c] of Object.entries(cm)) if (!isCount(metric) && !(metric in bm)) out.push({ row, metric, base: null, cur: c, verdict: 'new' });
  }
  for (const [row, cm] of Object.entries(cur))
    if (!base[row]) for (const [metric, c] of Object.entries(cm)) if (!isCount(metric)) out.push({ row, metric, base: null, cur: c, verdict: 'new' });
  return out;
}

/** The rows to write on `--update`: better metrics take the new value (and sample count), the rest keep the baseline's. */
export function settle(base: Baseline['rows'], cur: Baseline['rows'], findings: Finding[]): Baseline['rows'] {
  const out: Baseline['rows'] = {};
  for (const [row, cm] of Object.entries(cur)) {
    const bm = base[row];
    const m: Metrics = { ...cm };
    if (bm)
      for (const f of findings)
        if (f.row === row && f.verdict === 'same' && f.metric in bm) {
          m[f.metric] = bm[f.metric]!;
          const n = `${f.metric}#n`;
          if (n in bm) m[n] = bm[n]!;
        }
    out[row] = m;
  }
  return out;
}

const round = (x: number | null | undefined, d = 3): number | null => (isNum(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

/**
 * Pool one row's per-seed metrics: a rate with `<metric>#n` is the sample-weighted mean (counts summed); anything else is
 * the mean over seeds, or null when any seed had none (e.g. a hub that never handed back).
 */
export function pool(runs: Metrics[]): Metrics {
  const out: Metrics = {};
  const keys = [...new Set(runs.flatMap((r) => Object.keys(r)))];
  for (const k of keys) {
    if (isCount(k)) continue;
    const nk = `${k}#n`;
    if (keys.includes(nk)) {
      let n = 0;
      let s = 0;
      for (const r of runs) {
        const v = r[k];
        const w = r[nk];
        if (isNum(v) && isNum(w) && w > 0) {
          s += v * w;
          n += w;
        }
      }
      out[k] = n ? round(s / n, 4) : null;
      out[nk] = n;
      continue;
    }
    const vals = runs.map((r) => r[k]);
    out[k] = vals.every(isNum) ? round((vals as number[]).reduce((a, x) => a + x, 0) / vals.length) : null;
  }
  return out;
}

/** Standard rows: the same scenarios `pnpm sim` reports (docs/P2P-BENCHMARK.sim.md), plus failover and mixed-crew rows. */
export const ROWS = [
  'drive-p2p',
  'drive-outage',
  'drive-mixed',
  'drive-relay',
  'drive-closed-nopush',
  'drive-sentinel',
  'idle-p2p',
  'idle-relay',
  'idle-closed-nopush',
  'idle-sentinel',
  'car-off',
  'car-hub',
  'home-wifi-off',
  'home-wifi-hub',
  'host-wifi-off',
  'host-wifi-hub',
  'car-hub-killed-offline',
  'car-hub-killed-frozen',
] as const;
export type RowId = (typeof ROWS)[number];

/** Seed `i` of a row: solo rows start at the sim default 3, group rows at the group default 7. */
const seedOf = (id: RowId, i: number) => (/^(drive|idle)-/.test(id) ? 3 : 7) + i;

async function runRow(id: RowId, seed: number): Promise<Metrics> {
  const sodiumImpl = (await import('libsodium-wrappers-sumo')).default;
  const { initSodium } = await import('@crewmap/p2p');
  await initSodium(sodiumImpl as unknown as Parameters<typeof initSodium>[0]);
  const { runScenario } = await import('../sim/scenarios');
  const { runGroupScenario } = await import('../sim/group');
  const solo: Record<string, Parameters<typeof runScenario>[0]> = {
    'drive-p2p': { name: 'drive-1h', mode: 'p2p' },
    // Relay 0 (every phone's first relay) unreachable for 10 minutes mid-drive: failover must keep fixes and broadcasts flowing.
    'drive-outage': { name: 'drive-1h', mode: 'p2p', outage: { relay: 0, atMin: 20, forMin: 10 } },
    // Mixed crew: two phones on a build without the presence topic (and without anything newer).
    'drive-mixed': { name: 'drive-1h', mode: 'p2p', oldBuilds: 2 },
    'drive-relay': { name: 'drive-1h', mode: 'relay' },
    'drive-closed-nopush': { name: 'drive-1h', mode: 'p2p', idleRadio: 'closed', push: false },
    'drive-sentinel': { name: 'drive-1h', mode: 'p2p', idleRadio: 'sentinel', push: false },
    'idle-p2p': { name: 'idle-8h', mode: 'p2p' },
    'idle-relay': { name: 'idle-8h', mode: 'relay' },
    'idle-closed-nopush': { name: 'idle-8h', mode: 'p2p', idleRadio: 'closed', push: false },
    'idle-sentinel': { name: 'idle-8h', mode: 'p2p', idleRadio: 'sentinel', push: false },
  };
  // RATCHET_DETAIL=1: the full scenario result on stderr (class split, dup causes) for diagnosis.
  const detail = (r: unknown) => process.env.RATCHET_DETAIL === '1' && process.stderr.write(`${id}#${seed}: ${JSON.stringify(r)}\n`);
  const s = solo[id];
  if (s) {
    // Every solo row also carries a durable unacked broadcast every 5 min (`syncBroadcast60`).
    const r = await runScenario({ ...s, syncEveryMin: 5, seed });
    detail(r);
    const opens = r.appOpen.samples + r.appOpen.misses;
    return {
      totalKBPerH: round(r.data.totalKBPerH),
      inKBPerH: round(r.data.eventsInKBPerH),
      outKBPerH: round(r.data.eventsOutKBPerH),
      dupKBPerH: round(r.data.inByClassKBPerH.dup ?? 0),
      keepaliveKBPerH: round(r.data.keepaliveKBPerH),
      emotes30: round(r.emotes.rate, 6),
      'emotes30#n': r.emotes.sent,
      emotes5: round(r.emotes.within5s, 6),
      'emotes5#n': r.emotes.sent,
      arrivals30: round(r.arrivals.rate, 6),
      'arrivals30#n': r.arrivals.sent,
      arrivals5: round(r.arrivals.within5s, 6),
      'arrivals5#n': r.arrivals.sent,
      emoteP95S: round(r.emotes.p95S),
      arrivalP95S: round(r.arrivals.p95S),
      ...(r.staleness ? { staleP50S: round(r.staleness.p50S), staleP95S: round(r.staleness.p95S) } : {}),
      ...(opens ? { appOpen10: round(r.appOpen.samples / opens, 6), 'appOpen10#n': opens } : {}),
      sockets: round(r.idle.socketsAvg),
      keepalivesPerH: round(r.data.keepalivesPerH),
      radioWakesPerH: round(r.data.radioWakesPerH),
      dozeWakesPerH: round(r.idle.wakesPerH),
      syncBroadcast60: round(r.syncBroadcast60, 6),
      'syncBroadcast60#n': r.syncBroadcastN,
    };
  }
  const groups: Record<string, Parameters<typeof runGroupScenario>[0]> = {
    'car-off': { hub: false, where: 'car', wifi: false },
    'car-hub': { hub: true, where: 'car', wifi: false },
    'home-wifi-off': { hub: false, where: 'place', wifi: true },
    'home-wifi-hub': { hub: true, where: 'place', wifi: true },
    'host-wifi-off': { hub: false, where: 'place', wifi: [false, false, true, false] },
    'host-wifi-hub': { hub: true, where: 'place', wifi: [false, false, true, false] },
    'car-hub-killed-offline': { hub: true, where: 'car', kill: { atMin: 30, mode: 'offline' } },
    'car-hub-killed-frozen': { hub: true, where: 'car', kill: { atMin: 30, mode: 'frozen' } },
  };
  const g = groups[id];
  if (!g) throw new Error(`unknown row ${id}`);
  const r = await runGroupScenario({ ...g, seed });
  detail(r);
  return {
    totalKBPerH: round(r.relay.totalKBPerH),
    dupKBPerH: round(r.relay.inByClassKBPerH.dup ?? 0),
    keepaliveKBPerH: round(r.relay.keepaliveKBPerH),
    mobileKBPerH: round(r.mobileKBPerH),
    mobileMaxKBPerH: round(r.mobileMaxKBPerH),
    sockets: round(r.socketsAvg),
    keepalivesPerH: round(r.relay.keepalivesPerH),
    radioWakesPerH: round(r.relay.radioWakesPerH),
    inbound30: round(r.inbound.sent ? r.inbound.ok / r.inbound.sent : 1, 6),
    'inbound30#n': r.inbound.sent,
    outsideFixesSeen: round(r.outsideFixesSeen, 6),
    'outsideFixesSeen#n': r.outsideFixesN,
    ...(g.kill ? { fallbackS: round(r.fallbackS) } : {}),
  };
}

function runChild(id: RowId, seed: number): Promise<Metrics> {
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--one', id, '--seed', String(seed)], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.on('close', (code) => {
      const line = out.split('\n').find((l) => l.startsWith('RATCHET '));
      if (code !== 0 || !line) return fail(new Error(`row ${id} seed ${seed} failed (exit ${code})`));
      ok(JSON.parse(line.slice(8)) as Metrics);
    });
  });
}

async function runAll(ids: readonly RowId[], seeds: number): Promise<Baseline['rows']> {
  const runs = new Map<RowId, Metrics[]>();
  // Longest rows first (8 h idle), so the pool drains evenly.
  const queue = ids.flatMap((id) => Array.from({ length: seeds }, (_, i) => [id, seedOf(id, i)] as const)).sort((a, b) => Number(b[0].startsWith('idle')) - Number(a[0].startsWith('idle')));
  const workers = Math.max(1, Math.min(Number(process.env.RATCHET_JOBS ?? 0) || availableParallelism() - 1, 8, queue.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const m = await runChild(job[0], job[1]);
        runs.set(job[0], [...(runs.get(job[0]) ?? []), m]);
      }
    }),
  );
  // Fixed order in the file regardless of finish order.
  return Object.fromEntries(ids.filter((id) => runs.has(id)).map((id) => [id, pool(runs.get(id)!)]));
}

const fmt = (x: number | null) => (x === null ? '—' : String(x));

async function main(): Promise<number> {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const flag = (n: string) => args.includes(n);
  const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const one = opt('--one');
  if (one) {
    const m = await runRow(one as RowId, Number(opt('--seed') ?? seedOf(one as RowId, 0)));
    process.stdout.write(`RATCHET ${JSON.stringify(m)}\n`);
    return 0;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const baselinePath = resolve(here, '../../baseline.json');
  const only = opt('--only')?.split(',').filter(Boolean) as RowId[] | undefined;
  const ids = only?.length ? ROWS.filter((r) => only.includes(r)) : ROWS;
  const seeds = Math.max(1, Number(process.env.RATCHET_SEEDS ?? 3));
  const t0 = Date.now();
  const cur = await runAll(ids, seeds);
  const jsonOut = opt('--json');
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(cur, null, 2) + '\n');
  let base: Baseline | null;
  try {
    base = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
  } catch {
    base = null;
  }
  if (base && base.seeds !== seeds) {
    console.log(`sim:ratchet: baseline pooled ${base.seeds} seed(s), this run ${seeds}: set RATCHET_SEEDS=${base.seeds}`);
    return 1;
  }
  const findings = base ? compare(base.rows, cur) : [];
  const bad = findings.filter((f) => f.verdict === 'worse' || f.verdict === 'missing');
  const better = findings.filter((f) => f.verdict === 'better');
  for (const f of bad) console.log(`WORSE  ${f.row} ${f.metric}: ${fmt(f.base)} -> ${fmt(f.cur)}`);
  if (flag('--verbose')) for (const f of better) console.log(`better ${f.row} ${f.metric}: ${fmt(f.base)} -> ${fmt(f.cur)}`);
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  if (flag('--update')) {
    if (only?.length) {
      console.log('sim:ratchet: --update needs every row (no --only)');
      return 1;
    }
    if (bad.length) {
      console.log(`sim:ratchet: ${bad.length} metric(s) worse: baseline NOT updated`);
      return 1;
    }
    const commit = process.env.RATCHET_COMMIT ?? '';
    // A metric that is only "same" (inside its noise) keeps the baseline's value: within-tolerance drift must not
    // accumulate update after update (a slow slide). Only a metric that is better beyond its noise moves.
    if (base) Object.assign(cur, settle(base.rows, cur, findings));
    const note = 'MODELLED (tools/replay sim, fixed seeds, pooled), not measured on a phone. Written by `pnpm sim:ratchet -- --update`; only ever replaced by a run with nothing worse.';
    writeFileSync(baselinePath, JSON.stringify({ note, commit, seeds, rows: cur } satisfies Baseline, null, 2) + '\n');
    console.log(`sim:ratchet: baseline written (${Object.keys(cur).length} rows x ${seeds} seeds, ${better.length} metric(s) better, ${secs} s)`);
    return 0;
  }
  if (!base) {
    console.log('sim:ratchet: no baseline.json (write one with --update)');
    return 1;
  }
  console.log(`sim:ratchet: ${bad.length ? 'FAIL' : 'ok'} (${Object.keys(cur).length} rows x ${seeds} seeds, ${bad.length} worse, ${better.length} better, ${secs} s)`);
  return bad.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e);
      process.exit(2);
    },
  );
}
