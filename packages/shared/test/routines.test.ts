import { describe, expect, it } from 'vitest';
import { learnRoutines, predictDestination, shouldLeaveNow, type RoutineTrip } from '../src/insight';

// Public landmarks: Eiffel Tower area -> Louvre area (~3 km), and a second destination near Notre-Dame.
const HOME = { lat: 48.8584, lng: 2.2945 };
const WORK = { lat: 48.8606, lng: 2.3376 };
const GYM = { lat: 48.853, lng: 2.3499 };
// Monday 2026-11-02 08:10 local, then each following weekday.
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime();

const week = (to: typeof WORK, h: number, days: number[]): RoutineTrip[] =>
  days.map((d, i) => ({ startT: at(d, h, i * 5), from: HOME, to, durationS: 1200 + i * 30 }));

describe('routines', () => {
  const trips = [...week(WORK, 8, [2, 3, 4, 5, 6]), ...week(GYM, 18, [3, 5, 10]), ...week(WORK, 11, [7])];
  const routines = learnRoutines(trips);

  it('clusters recurring destinations by day kind and time', () => {
    expect(routines).toHaveLength(2);
    expect(routines[0]!.trips).toBe(5);
    expect(routines[0]!.weekend).toBe(false);
    expect(routines[1]!.trips).toBe(3);
  });

  it('predicts the usual destination at the usual time and origin', () => {
    const p = predictDestination(routines, HOME, at(9, 8, 20));
    expect(p?.routine.trips).toBe(5);
    expect(p!.confidence).toBeGreaterThan(0.5);
  });

  it('stays quiet at the wrong time, day kind or origin', () => {
    expect(predictDestination(routines, HOME, at(9, 13))).toBeNull();
    expect(predictDestination(routines, HOME, at(8, 8, 10))).toBeNull(); // Sunday
    expect(predictDestination(routines, GYM, at(9, 8, 10))).toBeNull();
  });

  it('needs enough trips and ignores short hops', () => {
    expect(learnRoutines(week(WORK, 8, [2, 3]))).toEqual([]);
    expect(learnRoutines(week(WORK, 8, [2, 3, 4]).map((t) => ({ ...t, to: { lat: HOME.lat + 0.0001, lng: HOME.lng } })))).toEqual([]);
  });

  it('nudges leave-now only when traffic grows near the usual departure', () => {
    const r = routines[0]!;
    expect(shouldLeaveNow(r, at(9, 8, 10), r.typicalS * 1.4)).toBe(true);
    expect(shouldLeaveNow(r, at(9, 8, 10), r.typicalS * 1.1)).toBe(false);
    expect(shouldLeaveNow(r, at(9, 15), r.typicalS * 1.4)).toBe(false);
  });
});
