import { describe, expect, it } from 'vitest';
import { DRIVING_THRESHOLDS } from '../src/driving/thresholds';
import { eventPenalty, scoreRules } from '../src/driving/score';

describe('scoreRules (D145)', () => {
  it('reads the same config as the score maths', () => {
    const r = scoreRules();
    expect(r.start).toBe(100);
    expect(r.exposureKm).toBe(DRIVING_THRESHOLDS.score.exposureKm);
    const brake = r.rules.find((x) => x.kind === 'hardBrake')!;
    expect(brake.min).toBe(eventPenalty({ id: 'a', kind: 'hardBrake', severity: 0, t: 0, lat: 0, lon: 0, value: 0 } as never));
    expect(brake.max).toBe(eventPenalty({ id: 'a', kind: 'hardBrake', severity: 2, t: 0, lat: 0, lon: 0, value: 0 } as never));
    expect(r.rules.find((x) => x.kind === 'speeding')!.perSecond).toBe(true);
  });
  it('leaves out kinds worth no points', () => {
    const th = { ...DRIVING_THRESHOLDS.score, cornering: [0, 0, 0] } as unknown as typeof DRIVING_THRESHOLDS.score;
    expect(scoreRules(th).rules.map((x) => x.kind)).not.toContain('cornering');
  });
});
