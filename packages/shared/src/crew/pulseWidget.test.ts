import { describe, expect, it } from 'vitest';
import { buildPulseSnapshot, pulseChanged, pulsePayload, PULSE, type PulseFriend } from './pulseWidget';

const NOW = 1_800_000_000_000;
const none = { role: null, peer: null } as const;

function friend(id: string, over: Partial<PulseFriend> = {}, pres: Partial<NonNullable<PulseFriend['presence']>> = {}): PulseFriend {
  return {
    id,
    name: `Friend ${id}`,
    presence: { lat: 48.8584, lng: 2.2945, act: 'still', spd: 0, prec: 'p', t: NOW - 30_000, ...pres },
    paused: false,
    etaS: null,
    routeM: null,
    ...over,
  };
}

describe('buildPulseSnapshot', () => {
  it('shows minutes away for a precise sharer and sorts nearest first', () => {
    const s = buildPulseSnapshot([friend('a', { etaS: 900 }, { act: 'automotive' }), friend('b', { etaS: 360 })], [], none, NOW);
    expect(s.rows.map((r) => [r.id, r.icon, r.subtitle])).toEqual([
      ['b', 'pin', '6 min away'],
      ['a', 'car', '15 min away'],
    ]);
  });

  it('omits ghost, paused and trip-only friends and very old positions', () => {
    const s = buildPulseSnapshot(
      [
        friend('g', {}, { ghost: true }),
        friend('p', { paused: true }),
        friend('t', { offTrip: true }),
        friend('o', {}, { t: NOW - 2 * PULSE.maxAgeMs }),
        friend('n', { presence: null }),
        friend('ok'),
      ],
      [],
      none,
      NOW,
    );
    expect(s.rows.map((r) => r.id)).toEqual(['ok']);
  });

  it('gives approximate sharers a word only: no minutes, no distance, no home', () => {
    const home = [{ lat: 48.8584, lng: 2.2945, radiusM: 150 }];
    const s = buildPulseSnapshot([friend('a', { etaS: 600, routeM: 5000, homes: home }, { prec: 'a', act: 'automotive' })], [], none, NOW);
    expect(s.rows[0]).toMatchObject({ icon: 'car', subtitle: 'driving' });
    expect(s.rows[0]!.subtitle).not.toMatch(/\d/);
  });

  it('marks a precise friend at their shared home as chilling, never the place name', () => {
    const s = buildPulseSnapshot([friend('a', { etaS: 600, homes: [{ lat: 48.8584, lng: 2.2945, radiusM: 150 }] })], [], none, NOW);
    expect(s.rows[0]).toMatchObject({ icon: 'home', subtitle: 'chilling' });
  });

  it('puts my co-pilot first, then music hosts, then stale rows last', () => {
    const s = buildPulseSnapshot(
      [friend('old', {}, { t: NOW - 3 * 3_600_000 }), friend('near', { etaS: 60 }), friend('dj'), friend('pilot')],
      ['dj'],
      { role: 'driver', peer: 'pilot' },
      NOW,
    );
    expect(s.rows.map((r) => [r.id, r.icon, r.subtitle, r.fresh])).toEqual([
      ['pilot', 'car', 'riding with you', true],
      ['dj', 'music', 'hosting queue', true],
      ['near', 'pin', '1 min away', true],
      ['old', 'pin', '3 h ago', false],
    ]);
  });

  it('caps rows and long names', () => {
    const many = Array.from({ length: 9 }, (_, i) => friend(`f${i}`, { name: 'x'.repeat(80) }));
    const s = buildPulseSnapshot(many, [], none, NOW);
    expect(s.rows).toHaveLength(4);
    expect(s.rows[0]!.name.length).toBe(PULSE.nameMax);
    expect(buildPulseSnapshot(many, [], none, NOW, 2).rows).toHaveLength(2);
  });
});

describe('pulseChanged', () => {
  const at = (over: Partial<PulseFriend>) => buildPulseSnapshot([friend('a', over, { act: 'automotive' })], [], none, NOW);

  it('ignores sub-minute ETA jitter and moves under 200 m', () => {
    expect(pulseChanged(at({ etaS: 389 }), at({ etaS: 391 }))).toBe(false);
    expect(pulseChanged(at({ etaS: 300 }), at({ etaS: 340 }))).toBe(false);
    expect(pulseChanged(at({ routeM: 5040 }), at({ routeM: 5190 }))).toBe(false);
  });

  it('reports real changes', () => {
    expect(pulseChanged(null, at({ etaS: 300 }))).toBe(true);
    expect(pulseChanged(at({ etaS: 300 }), at({ etaS: 420 }))).toBe(true);
    expect(pulseChanged(at({ routeM: 5000 }), at({ routeM: 5400 }))).toBe(true);
    expect(pulseChanged(at({}), buildPulseSnapshot([], [], none, NOW))).toBe(true);
  });
});

describe('pulsePayload', () => {
  it('stays under 1 KB with four long names and carries no coordinates', () => {
    const many = Array.from({ length: 4 }, (_, i) => friend(`f${i}`, { name: 'Ж'.repeat(80), etaS: 600 }, { t: NOW - 5 * 3_600_000 }));
    const json = pulsePayload(buildPulseSnapshot(many, [], none, NOW), 'Crew');
    expect(new TextEncoder().encode(json).length).toBeLessThan(1024);
    expect(json).not.toMatch(/lat|lng|48\.85|2\.29|etaS|distM/);
    expect(JSON.parse(json)).toMatchObject({ v: 1, title: 'Crew' });
  });
});
