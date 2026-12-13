import { describe, expect, it } from 'vitest';
import { etaDestKey, etaTargetsFor, forgetEtaTarget, rememberEtaTarget, type EtaTargetMap } from '../src/insight/etaTargets'; // D132

const home = { lat: 45.5017, lng: -73.5673 };
describe('eta targets', () => {
  it('matches the same place from a slightly different point', () => {
    expect(etaDestKey(home)).toBe(etaDestKey({ lat: 45.50168, lng: -73.56731 }));
    expect(etaDestKey(home)).not.toBe(etaDestKey({ lat: 45.51, lng: -73.5673 }));
  });
  it('remembers, de-duplicates and filters by who is still allowed', () => {
    let m: EtaTargetMap = {};
    m = rememberEtaTarget(m, home, 'a', 1);
    m = rememberEtaTarget(m, home, 'b', 2);
    m = rememberEtaTarget(m, home, 'a', 3);
    expect(etaTargetsFor(m, home, () => true)).toEqual(['a', 'b']);
    expect(etaTargetsFor(m, home, (id) => id !== 'a')).toEqual(['b']);
    expect(etaTargetsFor(m, { lat: 46, lng: -73 }, () => true)).toEqual([]);
  });
  it('forgets one recipient and drops the empty place', () => {
    let m = rememberEtaTarget({}, home, 'a', 1);
    m = rememberEtaTarget(m, home, 'b', 2);
    m = forgetEtaTarget(m, home, 'a');
    expect(etaTargetsFor(m, home, () => true)).toEqual(['b']);
    expect(forgetEtaTarget(m, home, 'b')).toEqual({});
  });
  it('caps remembered places, dropping the oldest', () => {
    let m: EtaTargetMap = {};
    for (let i = 0; i < 25; i++) m = rememberEtaTarget(m, { lat: 45 + i * 0.01, lng: -73 }, 'a', i);
    expect(Object.keys(m)).toHaveLength(20);
    expect(etaTargetsFor(m, { lat: 45, lng: -73 }, () => true)).toEqual([]);
    expect(etaTargetsFor(m, { lat: 45.24, lng: -73 }, () => true)).toEqual(['a']);
  });
});
