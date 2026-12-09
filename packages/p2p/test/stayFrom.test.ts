import { describe, expect, it } from 'vitest';
import { nextStay, type FriendPresence } from '../src/presence';

// Public landmark: Place des Arts, Montréal. 0.0001° latitude ≈ 11 m.
type P = { lat: number; lng: number; acc: number; spd: number | null; t: number; prec: 'p' | 'a' | 'c' };
const at = (t: number, dLat = 0, spd: number | null = 0, acc = 20, prec: P['prec'] = 'p'): P => ({ lat: 45.5081 + dLat, lng: -73.5664, acc, spd, t, prec });
const step = (prev: (P & Pick<FriendPresence, 'stayFrom' | 'stayAt'>) | undefined, p: P) => ({ ...p, ...nextStay(prev, p) });

describe('nextStay', () => {
  it('starts at the first presence and keeps it while about there', () => {
    const a = step(undefined, at(1000));
    const b = step(a, at(600_000, 0.0003));
    expect(b.stayFrom).toBe(1000);
    expect(step(b, at(3_600_000, -0.0002, null)).stayFrom).toBe(1000);
  });
  it('restarts when moving or elsewhere', () => {
    const a = step(undefined, at(1000));
    expect(step(a, at(60_000, 0, 5)).stayFrom).toBe(60_000);
    expect(step(a, at(60_000, 0.002)).stayFrom).toBe(60_000);
  });
  it('measures from the anchor: slow moves with speed hidden cannot chain a stay along a drive', () => {
    let s = step(undefined, at(1000, 0, null));
    for (let i = 1; i <= 10; i++) s = step(s, at(1000 + i * 5000, i * 0.0006, null));
    expect(s.stayFrom).toBeGreaterThan(1000);
  });
  it('the approximate broadcast and the precise tier of one fix never reset each other', () => {
    let s = step(undefined, at(1000));
    for (let i = 1; i <= 6; i++) {
      const t = 1000 + i * 300_000;
      s = step(s, at(t, 0.008, null, 1000, 'a'));
      s = step(s, at(t, 0.0001));
    }
    expect(s.stayFrom).toBe(1000);
    expect(s.stayAt.prec).toBe('p');
  });
  it('tolerates a vague precise fix up to its accuracy, capped at 500 m', () => {
    const a = step(undefined, at(1000));
    expect(step(a, at(60_000, 0.003, 0, 400)).stayFrom).toBe(1000);
    expect(step(a, at(60_000, 0.006, 0, 2000)).stayFrom).toBe(60_000);
  });
});
