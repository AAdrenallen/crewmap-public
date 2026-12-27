import { describe, expect, it } from 'vitest';
import { runScenario } from '../src/sim/scenarios';

describe('X5 multi-peer simulator', () => {
  it('P2P: presence, emotes and arrivals reach peers incl. backgrounded ones (20-min drive)', async () => {
    const r = await runScenario({ name: 'drive-1h', mode: 'p2p', durationMin: 20 });
    expect(r.staleness!.samples).toBeGreaterThan(1000);
    expect(r.staleness!.p95S).toBeLessThan(60);
    expect(r.emotes.sent).toBeGreaterThanOrEqual(9);
    expect(r.emotes.rate).toBeGreaterThanOrEqual(0.9);
    expect(r.arrivals.sent).toBeGreaterThanOrEqual(1);
    expect(r.wakePings).toBeGreaterThan(0);
    // Matches tools/replay/vitest.config.ts; root `pnpm test` passes --testTimeout=30000 which overrides project config.
  }, 120_000);

  it('relay mode carries the same traffic through the PC relay only', async () => {
    const r = await runScenario({ name: 'drive-1h', mode: 'relay', durationMin: 10 });
    expect(r.staleness!.p95S).toBeLessThan(60);
    expect(r.emotes.rate).toBeGreaterThanOrEqual(0.9);
  }, 120_000);
});

describe('D135 group relay hub (simulator)', () => {
  it('car of 4: one hub, members hold no relay socket, less mobile data on average; the hub dying hands back within seconds', async () => {
    const { runGroupScenario } = await import('../src/sim/group');
    const off = await runGroupScenario({ hub: false, where: 'car', durationMin: 12 });
    const on = await runGroupScenario({ hub: true, where: 'car', durationMin: 12, kill: { atMin: 8, mode: 'offline' } });
    expect(off.roles).toEqual({ hub: 0, member: 0, off: 4 });
    expect(on.socketsAvg).toBeLessThan(1.5);
    expect(on.mobileKBPerH).toBeLessThan(off.mobileKBPerH);
    expect(on.fallbackS).not.toBeNull();
    expect(on.fallbackS!).toBeLessThanOrEqual(5);
    expect(on.inbound.ok).toBe(on.inbound.sent);
  }, 600_000);

  it('an old build in the car keeps its own relays; the others still group', async () => {
    const { runGroupScenario } = await import('../src/sim/group');
    const r = await runGroupScenario({ hub: true, where: 'car', durationMin: 6, oldBuilds: 1 });
    expect(r.roles.hub).toBe(1);
    expect(r.roles.off).toBeGreaterThanOrEqual(1);
    expect(r.inbound.ok).toBe(r.inbound.sent);
  }, 600_000);
});
