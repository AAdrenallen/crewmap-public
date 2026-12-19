import { writeFileSync } from 'node:fs';
import sodiumImpl from 'libsodium-wrappers-sumo';
import { initSodium, type Sodium } from '@crewmap/p2p';
import { runScenario, type ScenarioResult } from '../sim/scenarios';
import { renderBenchmarkMarkdown, renderIdleRadioMarkdown } from '../sim/report';

await initSodium(sodiumImpl as unknown as Sodium);
// `pnpm sim -- <file>` passes a bare `--` first: it is not the output path (it once overwrote a tracked file named `--`).
const out = process.argv.slice(2).find((a) => a !== '--');
// SIM_OLD_BUILDS=n: the last n phones run a pre-presence-topic build (n = 8: the whole crew, i.e. the before case).
const oldBuilds = Number(process.env.SIM_OLD_BUILDS ?? 0);
const results: ScenarioResult[] = [];
for (const name of ['drive-1h', 'idle-8h'] as const) {
  for (const mode of ['p2p', 'relay'] as const) {
    const r = await runScenario({ name, mode, oldBuilds });
    results.push(r);
    process.stdout.write(`${name} ${mode}: ${JSON.stringify(r)}\n`);
  }
}
const idle: ScenarioResult[] = [];
for (const name of ['drive-1h', 'idle-8h'] as const) {
  for (const [idleRadio, push] of [['closed', true], ['closed', false], ['sentinel', false]] as const) {
    const r = await runScenario({ name, mode: 'p2p', idleRadio, push, oldBuilds });
    idle.push(r);
    process.stdout.write(`DATA ${name} idle=${idleRadio} push=${push}: ${JSON.stringify(r.data)}\n`);
    process.stdout.write(`${name} idle=${idleRadio} push=${push}: emotes ${JSON.stringify(r.emotes)} arrivals ${JSON.stringify(r.arrivals)} idle ${JSON.stringify(r.idle)} pings ${r.wakePings} B/msg ${r.bytesPerDelivered.toFixed(0)} stale ${JSON.stringify(r.staleness)}\n`);
  }
}
if (out) writeFileSync(out, renderBenchmarkMarkdown(results) + renderIdleRadioMarkdown(idle));
