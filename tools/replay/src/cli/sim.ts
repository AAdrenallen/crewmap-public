import { writeFileSync } from 'node:fs';
import sodiumImpl from 'libsodium-wrappers-sumo';
import { initSodium, type Sodium } from '@crewmap/p2p';
import { runScenario, type ScenarioResult } from '../sim/scenarios';
import { renderGroupMarkdown, runGroupScenario, type GroupResult } from '../sim/group';
import { renderBenchmarkMarkdown, renderIdleRadioMarkdown } from '../sim/report';

await initSodium(sodiumImpl as unknown as Sodium);
// `pnpm sim -- <file>` passes a bare `--` first: it is not the output path (it once overwrote a tracked file named `--`).
const out = process.argv.slice(2).find((a) => a !== '--');
// SIM_OLD_BUILDS=n: the last n phones run a pre-presence-topic build (n = 8: the whole crew, i.e. the before case).
const oldBuilds = Number(process.env.SIM_OLD_BUILDS ?? 0);
// SIM_ONLY=group: only the D135 group relay hub before/after.
const only = process.env.SIM_ONLY ?? '';
const results: ScenarioResult[] = [];
const idle: ScenarioResult[] = [];
if (only !== 'group') {
  for (const name of ['drive-1h', 'idle-8h'] as const) {
    for (const mode of ['p2p', 'relay'] as const) {
      const r = await runScenario({ name, mode, oldBuilds });
      results.push(r);
      process.stdout.write(`${name} ${mode}: ${JSON.stringify(r)}\n`);
    }
  }
  for (const name of ['drive-1h', 'idle-8h'] as const) {
    for (const [idleRadio, push] of [['closed', true], ['closed', false], ['sentinel', false]] as const) {
      const r = await runScenario({ name, mode: 'p2p', idleRadio, push, oldBuilds });
      idle.push(r);
      process.stdout.write(`DATA ${name} idle=${idleRadio} push=${push}: ${JSON.stringify(r.data)}\n`);
      process.stdout.write(`${name} idle=${idleRadio} push=${push}: emotes ${JSON.stringify(r.emotes)} arrivals ${JSON.stringify(r.arrivals)} idle ${JSON.stringify(r.idle)} pings ${r.wakePings} B/msg ${r.bytesPerDelivered.toFixed(0)} stale ${JSON.stringify(r.staleness)}\n`);
    }
  }
}
const groups: GroupResult[] = [];
// Car: everyone on cellular. Home: everyone on Wi-Fi. Mixed: a host on Wi-Fi, guests on cellular (P1 charges on cellular).
const cases = [
  { label: 'car', where: 'car', wifi: false },
  { label: 'home Wi-Fi', where: 'place', wifi: true },
  { label: 'host Wi-Fi + guests', where: 'place', wifi: [false, false, true, false] },
] as const;
for (const c of cases) {
  for (const hub of [false, true]) {
    const r = await runGroupScenario({ hub, label: c.label, where: c.where, wifi: c.wifi as boolean | boolean[] });
    groups.push(r);
    process.stdout.write(`GROUP ${c.label} hub=${hub}: ${JSON.stringify(r)}\n`);
  }
}
for (const mode of ['offline', 'frozen'] as const) {
  const r = await runGroupScenario({ hub: true, label: `car, hub ${mode} at 30 min`, where: 'car', kill: { atMin: 30, mode } });
  groups.push(r);
  process.stdout.write(`GROUP kill=${mode}: ${JSON.stringify(r)}\n`);
}
if (out) writeFileSync(out, (results.length ? renderBenchmarkMarkdown(results) + renderIdleRadioMarkdown(idle) : '') + renderGroupMarkdown(groups));
