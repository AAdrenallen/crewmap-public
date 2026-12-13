import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PICKUP, PickupWatcher } from '../src/companions/pickup';
import { destination } from '../src/geo';

const SEED = 20261212;
const O = { lat: 45.5017, lng: -73.5673 };
const T0 = 1_780_000_000_000;

describe('D133 PickupWatcher ("I\'m outside")', () => {
  it('shows approach within 600 m, sends once within 150 m for a needRide request, and never duplicates', () => {
    const w = new PickupWatcher();
    w.noteRequest('alex', T0);
    const friend = { id: 'alex', ...O, t: T0 };

    const far = w.evaluate({ fix: { ...destination(O, 90, 900), accuracy: 8 }, driving: true, passenger: false, dest: null, friends: [friend], now: T0 + 10_000 });
    expect(far.approach).toBeNull();
    expect(far.notify).toEqual([]);

    const approaching = w.evaluate({ fix: { ...destination(O, 90, 320), accuracy: 8 }, driving: true, passenger: false, dest: null, friends: [friend], now: T0 + 20_000 });
    expect(approaching.approach?.id).toBe('alex');
    expect(approaching.approach?.sent).toBe(false);
    expect(approaching.notify).toEqual([]);

    const outside = w.evaluate({ fix: { ...destination(O, 90, 110), accuracy: 8 }, driving: true, passenger: false, dest: null, friends: [friend], now: T0 + 30_000 });
    expect(outside.notify.map((n) => n.id)).toEqual(['alex']);
    expect(outside.approach?.sent).toBe(true);

    // Next fix still inside 150 m: must NOT send again, and keeps showing the "sent" approach banner.
    const repeat = w.evaluate({ fix: { ...destination(O, 90, 60), accuracy: 8 }, driving: true, passenger: false, dest: null, friends: [friend], now: T0 + 35_000 });
    expect(repeat.notify).toEqual([]);
    expect(repeat.approach?.sent).toBe(true);

    // Dismissing suppresses both the banner and auto-send for dest friends until leaving > 400 m.
    w.clearRequest('alex');
    const dismissed = w.evaluate({ fix: { ...destination(O, 90, 60), accuracy: 8 }, driving: true, passenger: false, dest: O, friends: [friend], now: T0 + 40_000 });
    expect(dismissed.approach).toBeNull();
    expect(dismissed.notify).toEqual([]);
  });

  it('ignores stale own fix, blocks auto-send after dismiss, and ignores replayed older needRide', () => {
    const w = new PickupWatcher();
    const friend = { id: 'sam', ...O, t: T0 };

    // Stale own fix (> 2 min old) must not fire.
    const staleOwn = w.evaluate({
      fix: { ...O, accuracy: 8, t: T0 - PICKUP.maxOwnFixAgeMs - 5000 },
      driving: true,
      passenger: false,
      dest: O,
      friends: [friend],
      now: T0,
    });
    expect(staleOwn.notify).toEqual([]);
    expect(staleOwn.approach).toBeNull();

    // Dismissing a dest approach at 300 m prevents auto-send at 50 m.
    const app = w.evaluate({ fix: { ...destination(O, 90, 300), accuracy: 8, t: T0 }, driving: true, passenger: false, dest: O, friends: [friend], now: T0 });
    expect(app.approach?.id).toBe('sam');
    w.clearRequest('sam');
    const arrived = w.evaluate({ fix: { ...destination(O, 90, 50), accuracy: 8, t: T0 + 10_000 }, driving: true, passenger: false, dest: O, friends: [friend], now: T0 + 10_000 });
    expect(arrived.notify).toEqual([]);
    expect(arrived.approach).toBeNull();

    // Replayed needRide older than a completed notification must not re-arm after leaving.
    w.reset();
    w.noteRequest('alex', T0);
    const fAlex = { id: 'alex', ...O, t: T0 + 20_000 };
    expect(w.evaluate({ fix: { ...O, accuracy: 8, t: T0 + 20_000 }, driving: true, passenger: false, dest: null, friends: [fAlex], now: T0 + 20_000 }).notify.length).toBe(1);
    w.evaluate({ fix: { ...destination(O, 90, 500), accuracy: 8, t: T0 + 40_000 }, driving: true, passenger: false, dest: null, friends: [fAlex], now: T0 + 40_000 });
    w.noteRequest('alex', T0); // older replay (T0 < T0 + 20_000)
    expect(w.evaluate({ fix: { ...O, accuracy: 8, t: T0 + 60_000 }, driving: true, passenger: false, dest: null, friends: [fAlex], now: T0 + 60_000 }).notify).toEqual([]);
  });

  it('triggers for a destination friend even without a needRide emote', () => {
    const w = new PickupWatcher();
    const friend = { id: 'sam', ...destination(O, 0, 50), t: T0 };
    const res = w.evaluate({
      fix: { ...destination(O, 180, 70), accuracy: 10 },
      driving: true,
      passenger: false,
      dest: O,
      friends: [friend],
      now: T0 + 5000,
    });
    expect(res.notify.map((n) => n.id)).toEqual(['sam']);
    expect(res.notify[0]?.reason).toBe('dest');
  });

  it('never notifies when passenger, not driving, coarse fix, or stale friend presence', () => {
    const w = new PickupWatcher();
    w.noteRequest('alex', T0);
    const fresh = { id: 'alex', ...O, t: T0 };
    const stale = { id: 'alex', ...O, t: T0 - PICKUP.maxFriendAgeMs - 60_000 };

    expect(w.evaluate({ fix: { ...O, accuracy: 8 }, driving: true, passenger: true, dest: O, friends: [fresh], now: T0 + 1000 }).notify).toEqual([]);
    expect(w.evaluate({ fix: { ...O, accuracy: 8 }, driving: false, passenger: false, dest: O, friends: [fresh], now: T0 + 1000 }).notify).toEqual([]);
    expect(w.evaluate({ fix: { ...O, accuracy: 120 }, driving: true, passenger: false, dest: O, friends: [fresh], now: T0 + 1000 }).notify).toEqual([]);
    expect(w.evaluate({ fix: { ...O, accuracy: 8 }, driving: true, passenger: false, dest: O, friends: [stale], now: T0 + 1000 }).notify).toEqual([]);
  });

  it('re-arms only after leaving > 400 m and waiting past cooldown', () => {
    const w = new PickupWatcher();
    const friend = { id: 'sam', ...O, t: T0 };
    expect(w.evaluate({ fix: { ...O, accuracy: 8 }, driving: true, passenger: false, dest: O, friends: [friend], now: T0 + 1000 }).notify.length).toBe(1);

    // Leave > 400 m, return before cooldown: no re-fire.
    w.evaluate({ fix: { ...destination(O, 90, 500), accuracy: 8 }, driving: true, passenger: false, dest: O, friends: [friend], now: T0 + 60_000 });
    expect(w.evaluate({ fix: { ...O, accuracy: 8 }, driving: true, passenger: false, dest: O, friends: [friend], now: T0 + 120_000 }).notify).toEqual([]);

    // Leave > 400 m and return after cooldown: fires again.
    const later = T0 + PICKUP.cooldownMs + 120_000;
    const fLater = { ...friend, t: later };
    w.evaluate({ fix: { ...destination(O, 90, 500), accuracy: 8 }, driving: true, passenger: false, dest: O, friends: [fLater], now: later });
    expect(w.evaluate({ fix: { ...O, accuracy: 8 }, driving: true, passenger: false, dest: O, friends: [fLater], now: later + 5000 }).notify.length).toBe(1);
  });

  it('property (seed 20261212): never fires more than once per pickup window, never fires for passengers', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            distM: fc.integer({ min: 0, max: 700 }),
            dtMs: fc.integer({ min: 1000, max: 30_000 }),
            acc: fc.integer({ min: 3, max: 150 }),
            passenger: fc.boolean(),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        (steps) => {
          const w = new PickupWatcher();
          w.noteRequest('alex', T0);
          let t = T0;
          let sends = 0;
          for (const st of steps) {
            t += st.dtMs;
            const res = w.evaluate({
              fix: { ...destination(O, 90, st.distM), accuracy: st.acc },
              driving: true,
              passenger: st.passenger,
              dest: null,
              friends: [{ id: 'alex', ...O, t }],
              now: t,
            });
            if (st.passenger) {
              expect(res.notify).toEqual([]);
              expect(res.approach).toBeNull();
            }
            if (res.notify.length > 0) {
              expect(st.distM).toBeLessThanOrEqual(PICKUP.outsideM);
              expect(st.acc).toBeLessThanOrEqual(PICKUP.maxFixAccM);
              sends += res.notify.length;
            }
          }
          // Total elapsed <= 30 * 30s = 15 min < 20 min cooldown -> at most 1 send ever!
          expect(sends).toBeLessThanOrEqual(1);
        },
      ),
      { seed: SEED, numRuns: 400 },
    );
  });
});
