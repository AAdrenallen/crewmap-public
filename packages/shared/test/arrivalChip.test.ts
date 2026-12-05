import { describe, expect, it } from 'vitest';
import { ARRIVAL_CHIP, arrivalRows, chipDue } from '../src/companions/arrivalChip';
import type { EtaShare } from '../src/companions/alerts';

const NOW = 1_000_000_000_000;
const share = (eta: number, extra: Partial<EtaShare> = {}): EtaShare => ({ v: 1, sid: 's', dest: 'Home', eta, remainingM: 5000, t: NOW - 30_000, ...extra });

describe('arrival chip rows', () => {
  it('soonest first, minutes rounded up, unknown names and ended/stale shares dropped, capped', () => {
    const rows = arrivalRows(
      {
        a: share(NOW + 12 * 60_000 - 1000),
        b: share(NOW + 3 * 60_000),
        c: share(NOW + 60_000, { end: 'arrived' }),
        d: share(NOW + 60_000, { t: NOW - ARRIVAL_CHIP.staleMs - 1 }),
        e: share(NOW + 60_000),
        f: share(NOW + 20 * 60_000),
        x: share(NOW + 60_000),
      },
      { a: 'Alex', b: 'Bea', c: 'C', d: 'D', e: 'Eli', f: 'Fay' },
      NOW,
    );
    expect(rows.map((r) => [r.name, r.min])).toEqual([['Eli', 1], ['Bea', 3], ['Alex', 12]]);
  });
  it('keeps an arrival for the grace period, then drops it', () => {
    expect(arrivalRows({ a: share(NOW - 60_000) }, { a: 'A' }, NOW)[0]!.min).toBe(0);
    expect(arrivalRows({ a: share(NOW - ARRIVAL_CHIP.graceMs - 1) }, { a: 'A' }, NOW)).toEqual([]);
  });
});

describe('chip throttle', () => {
  it('first post and removal are immediate; changes wait 30 s; same text never reposts', () => {
    expect(chipDue(null, 'k', NOW, NOW)).toBe(true);
    expect(chipDue('k', null, NOW, NOW)).toBe(true);
    expect(chipDue('k', 'k2', NOW, NOW + 10_000)).toBe(false);
    expect(chipDue('k', 'k2', NOW, NOW + 30_000)).toBe(true);
    expect(chipDue('k', 'k', 0, NOW)).toBe(false);
  });
});
