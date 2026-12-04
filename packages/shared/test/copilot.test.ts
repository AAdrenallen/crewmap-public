import { describe, expect, it } from 'vitest';
import { destination } from '../src/geo';
import {
  COPILOT,
  copilotDiverged,
  copilotDriverOf,
  copilotPeerSilent,
  copilotSyncOp,
  detectSameCar,
  emptySameCar,
  lineAhead,
  parseCopilotOp,
  parseOp,
  syncFix,
  type CopilotFix,
  type CopilotPeer,
  type SameCarState,
} from '../src/companions';

// Public landmark: Place Ville Marie, Montréal, driving north-east at 50 km/h.
const START = { lat: 45.5017, lng: -73.5673 };
const SPD = 50 / 3.6;
const HDG = 45;
const at = (t: number, off = 0, hdg = HDG, spd = SPD): CopilotFix => {
  const p = destination(destination(START, HDG, (spd * t) / 1000), HDG + 90, off);
  return { t, lat: p.lat, lng: p.lng, spd, hdg };
};
const peer = (f: CopilotFix, prec: CopilotPeer['prec'] = 'p'): CopilotPeer => ({ id: 'bob', ...f, prec });

/** Run detection with one sample every `stepMs` for `totalMs`; my fixes every second. */
function run(totalMs: number, stepMs: number, mk: (t: number) => CopilotPeer | null, me: (t: number) => CopilotFix = (t) => at(t)): { ids: (string | null)[]; state: SameCarState } {
  let state = emptySameCar();
  const trail: CopilotFix[] = [];
  const ids: (string | null)[] = [];
  for (let t = 0; t <= totalMs; t += 1000) {
    trail.push(me(t));
    if (t % stepMs !== 0) continue;
    const p = mk(t);
    const r = detectSameCar(trail.slice(-30), p ? [p] : [], t, state);
    state = r.state;
    ids.push(r.id);
  }
  return { ids, state };
}

describe('detectSameCar (D107)', () => {
  it('needs 60 s of matching samples before it names the crewmate', () => {
    const { ids } = run(70_000, 5000, (t) => peer(at(t, 5)));
    const first = ids.findIndex((x) => x === 'bob');
    // Samples at 0, 5, … s: the first one 60 s after the match started is index 12.
    expect(first).toBe(COPILOT.sustainMs / 5000);
  });

  it('resets on one failing sample (hysteresis)', () => {
    const { ids } = run(90_000, 5000, (t) => peer(at(t, t === 40_000 ? 80 : 5)));
    // Fails at 40 s, restarts at 45 s, names at 105 s: never within 90 s.
    expect(ids.includes('bob')).toBe(false);
  });

  it('two samples 60 s apart are not a sustained match', () => {
    const { ids } = run(60_000, 1000, (t) => (t === 0 || t === 60_000 ? peer(at(t, 5)) : null));
    expect(ids.includes('bob')).toBe(false);
  });

  it('never triggers when stopped', () => {
    const still = (t: number) => ({ ...at(0), t, spd: 0 });
    const { ids } = run(120_000, 5000, (t) => peer(still(t)), still);
    expect(ids.includes('bob')).toBe(false);
  });

  it('ignores coarse presence, stale samples, other headings and speeds', () => {
    expect(run(80_000, 5000, (t) => peer(at(t, 5), 'a')).ids.includes('bob')).toBe(false);
    expect(run(80_000, 5000, (t) => peer(at(t, 5, HDG + 30))).ids.includes('bob')).toBe(false);
    expect(run(80_000, 5000, (t) => peer({ ...at(t, 5), spd: SPD + 3 })).ids.includes('bob')).toBe(false);
    expect(run(80_000, 5000, (t) => peer(at(t, 30))).ids.includes('bob')).toBe(false);
    // Stale: the crewmate's sample is 30 s old.
    const stale = detectSameCar([at(100_000)], [peer(at(70_000, 5))], 100_000, { matchSince: { bob: 0 }, lastT: { bob: 65_000 } });
    expect(stale.id).toBeNull();
    expect(stale.state.matchSince.bob).toBeUndefined();
  });
});

describe('copilotDiverged (D107)', () => {
  const driver = (t0: number, t1: number) => Array.from({ length: (t1 - t0) / 1500 + 1 }, (_, i) => at(t0 + i * 1500));
  it('unpairs after 30 s more than 150 m apart', () => {
    const trail = driver(0, 60_000);
    let since: number | null = null;
    const far = (t: number) => ({ ...at(t), lat: at(t).lat + 0.003 });
    let r = copilotDiverged(far(10_500), trail, since);
    expect(r.unpair).toBe(false);
    since = r.since;
    r = copilotDiverged(far(30_000), trail, since);
    expect(r.unpair).toBe(false);
    r = copilotDiverged(far(40_500), trail, r.since);
    expect(r.unpair).toBe(true);
  });
  it('unpairs on a speed mismatch and clears when back together', () => {
    const trail = driver(0, 60_000);
    const walk = (t: number) => ({ ...at(t), spd: 1.4 });
    const r1 = copilotDiverged(walk(3000), trail, null);
    expect(r1.since).toBe(3000);
    expect(copilotDiverged(at(6000), trail, r1.since)).toEqual({ since: null, unpair: false });
    expect(copilotDiverged(walk(33_000), trail, r1.since).unpair).toBe(true);
  });
  it('a coarse (Wi-Fi / cell) fix far off is no evidence', () => {
    const trail = driver(0, 60_000);
    const coarse = (t: number) => ({ ...at(t), lat: at(t).lat + 0.004, acc: 400 });
    expect(copilotDiverged(coarse(10_500), trail, null)).toEqual({ since: null, unpair: false });
    expect(copilotDiverged(coarse(45_000), trail, 10_500)).toEqual({ since: 10_500, unpair: false });
    expect(copilotDiverged({ ...coarse(45_000), acc: 20 }, trail, 10_500).unpair).toBe(true);
  });
  it('no driver sync near my fix is no evidence', () => {
    expect(copilotDiverged(at(200_000), driver(0, 30_000), 5)).toEqual({ since: 5, unpair: false });
  });
});

describe('copilot wire (D107)', () => {
  it('encodes and decodes a sync', () => {
    const op = copilotSyncOp('cp-1', at(1000), 'route-a', { m: 412.4, i: 'Turn right onto Rue Sainte-Catherine' });
    const back = parseCopilotOp(JSON.parse(JSON.stringify(op)));
    expect(back).toEqual({ ...op, nx: { m: 412, i: 'Turn right onto Rue Sainte-Catherine' } });
    expect(syncFix(back as typeof op)).toEqual({ t: 1000, lat: op.lat, lng: op.lng, spd: SPD, hdg: HDG });
  });
  it('rejects bad input and unknown ops', () => {
    expect(parseCopilotOp({ v: 1, op: 'copilot-sync', sid: 'x', t: 1, lat: 99, lng: 0 })).toBeNull();
    expect(parseCopilotOp({ v: 2, op: 'copilot-on', sid: 'x', t: 1 })).toBeNull();
    expect(parseCopilotOp({ v: 1, op: 'copilot-flag', sid: 'x', t: 1, kind: 'tank', lat: 1, lng: 1 })).toBeNull();
    expect(parseCopilotOp({ v: 1, op: 'copilot-boom', sid: 'x', t: 1 })).toBeNull();
    expect(parseCopilotOp({ v: 1, op: 'copilot-stop', sid: 'x', t: 1, lat: 1, lng: 1, name: 'A'.repeat(200) })?.op).toBe('copilot-stop');
  });
  it('older builds drop the ops (drive-along parseOp)', () => {
    expect(parseOp(copilotSyncOp('cp-1', at(0), null, null))).toBeNull();
    expect(parseOp({ v: 1, op: 'copilot-on', sid: 'cp-1', t: 0 })).toBeNull();
  });
  it('tie-break: both sides agree on the driver', () => {
    expect(copilotDriverOf('a', 'b')).toBe('a');
    expect(copilotDriverOf('b', 'a')).toBe('a');
  });
  it('line ahead follows the bearing', () => {
    const l = lineAhead(copilotSyncOp('s', at(0), null, null))!;
    expect(l.cum).toEqual([0, COPILOT.stopAheadM]);
    expect(l.geometry[1]!.lat).toBeGreaterThan(l.geometry[0]!.lat);
    expect(lineAhead({ ...copilotSyncOp('s', at(0), null, null), brg: null })).toBeNull();
  });
});

describe('copilot liveness (D107)', () => {
  it('parses the passenger ping and stops the driver stream after 60 s without one', () => {
    expect(parseCopilotOp({ v: 1, op: 'copilot-ping', sid: 'cp-1', t: 5 })).toEqual({ v: 1, op: 'copilot-ping', sid: 'cp-1', t: 5 });
    expect(COPILOT.peerSilenceMs).toBe(60_000);
    expect(copilotPeerSilent(1_000, 1_000 + 60_000)).toBe(false);
    expect(copilotPeerSilent(1_000, 1_000 + 60_001)).toBe(true);
  });
});
