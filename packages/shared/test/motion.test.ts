import { describe, expect, it } from 'vitest';
import { angleDiffDeg, destination, haversineM, normalizeDeg } from '../src/geo';
import { BearingSelector, CompassFilter, DeadReckonGate, FRIEND_MOTION, MotionSmoother, SELF_MOTION, type MotionConfig } from '../src/motion';

const A = { lat: 45.65, lng: -74.33 };

describe('MotionSmoother', () => {
  it('extrapolates along course and caps past maxExtrapolateMs', () => {
    const m = new MotionSmoother();
    m.push({ t: 0, ...A, speed: 10, heading: 90 });
    expect(haversineM(m.sample(1000)!, destination(A, 90, 10))).toBeLessThan(0.1);
    const capped = haversineM(A, m.sample(10_000)!);
    expect(capped).toBeCloseTo(10 * SELF_MOTION.maxExtrapolateMs / 1000, 1);
  });

  it('holds still below minSpeed', () => {
    const m = new MotionSmoother();
    m.push({ t: 0, ...A, speed: 0.5, heading: 90 });
    expect(haversineM(A, m.sample(1000)!)).toBe(0);
    expect(m.animating(500)).toBe(false);
  });

  it('blends a correction instead of snapping, and converges', () => {
    const m = new MotionSmoother();
    m.push({ t: 0, ...A, speed: 10, heading: 0 });
    const shown = m.sample(1000)!;
    const B = destination(destination(A, 0, 10), 90, 8); // the fix lands 8 m east of the prediction
    m.push({ t: 1000, ...B, speed: 10, heading: 0 }, 1000);
    expect(haversineM(m.sample(1000)!, shown)).toBeLessThan(0.01);
    const end = m.sample(1000 + SELF_MOTION.blendMs)!;
    expect(haversineM(end, destination(B, 0, 10 * SELF_MOTION.blendMs / 1000))).toBeLessThan(0.1);
  });

  it('blends heading the short way round', () => {
    const m = new MotionSmoother();
    m.push({ t: 0, ...A, speed: 10, heading: 350 });
    m.push({ t: 1000, ...destination(A, 350, 10), speed: 10, heading: 10 }, 1000);
    const mid = m.sample(1000 + SELF_MOTION.blendMs / 4)!.heading!;
    expect(Math.abs(angleDiffDeg(0, mid))).toBeLessThan(15);
  });

  it('snaps on a teleport', () => {
    const m = new MotionSmoother();
    m.push({ t: 0, ...A, speed: 10, heading: 0 });
    const far = destination(A, 90, 2000);
    m.push({ t: 1000, ...far, speed: 10, heading: 0 }, 1000);
    expect(haversineM(m.sample(1000)!, far)).toBeLessThan(0.01);
  });
});

describe('CompassFilter', () => {
  it('low-passes across north the short way and throttles', () => {
    const c = new CompassFilter();
    expect(c.push(350, 0)).toBe(350);
    expect(c.push(10, 50)).toBeNull(); // < minIntervalMs
    const v = c.push(10, 300)!;
    expect(Math.abs(angleDiffDeg(350, v))).toBeLessThan(20);
    expect(angleDiffDeg(350, v)).toBeGreaterThan(0);
  });
  it('drops changes under minStepDeg', () => {
    const c = new CompassFilter();
    c.push(100, 0);
    expect(c.push(101, 1000)).toBeNull();
    expect(c.push(120, 2000)).not.toBeNull();
  });
});

describe('BearingSelector', () => {
  /** Deterministic pseudo-random noise in [-1, 1]. */
  const noise = (seed: number) => {
    let x = seed;
    return () => {
      x = (x * 1103515245 + 12345) % 2147483648;
      return (x / 2147483648) * 2 - 1;
    };
  };
  const run = (s: BearingSelector, ms: number, t0: number, f: (t: number) => [number | null, number | null, number | null, (number | null)?]) => {
    const outs: number[] = [];
    for (let t = t0; t < t0 + ms; t += 100) {
      const [v, c, m, acc] = f(t);
      outs.push(s.bearing(v, c, m, t, acc ?? null)!);
    }
    return outs;
  };

  it('compass only before any course; course moving (hysteresis); holds course when stopped', () => {
    const s = new BearingSelector();
    expect(s.bearing(0, 90, 10, 0)).toBe(10);
    expect(s.source).toBe('compass');
    s.bearing(2, 90, 10, 1000);
    expect(s.source).toBe('compass'); // below onMps
    s.bearing(5, 90, 10, 2000);
    expect(s.source).toBe('course');
    s.bearing(2, 90, 10, 3000);
    expect(s.source).toBe('course'); // above offMps
    s.bearing(1, 90, 10, 4000);
    expect(s.source).toBe('hold');
    const held = run(s, 20_000, 4100, () => [0, 200, 300]);
    expect(held.at(-1)).toBeCloseTo(90, 5); // neither stopped-course noise nor compass moves it
  });

  it('ignores the compass while driving even when it spins', () => {
    const s = new BearingSelector();
    const outs = run(s, 30_000, 0, (t) => [15, 45, (t / 10) % 360]);
    expect(outs.every((b) => Math.abs(angleDiffDeg(45, b)) < 0.5)).toBe(true);
  });

  it('noisy course while driving: no 180° flips, stays near true heading', () => {
    const s = new BearingSelector();
    const n = noise(7);
    const outs = run(s, 60_000, 0, (t) => {
      // ±15° jitter plus an occasional reversed reading (1 in 20).
      const flip = Math.floor(t / 100) % 20 === 13 ? 180 : 0;
      return [12, normalizeDeg(120 + n() * 15 + flip), null];
    });
    expect(Math.max(...outs.slice(10).map((b) => Math.abs(angleDiffDeg(120, b))))).toBeLessThan(20);
  });

  it('rejects low-accuracy course values', () => {
    const s = new BearingSelector();
    run(s, 2000, 0, () => [12, 300, null, 5]);
    const outs = run(s, 5000, 2000, () => [12, 30, null, 80]);
    expect(outs.at(-1)).toBeCloseTo(300, 5);
  });

  it('follows a real sustained U-turn after confirmation, along the shortest arc', () => {
    const s = new BearingSelector();
    run(s, 3000, 0, () => [10, 350, null]);
    const early = run(s, 1000, 3000, () => [10, 170, null]);
    expect(early.every((b) => Math.abs(angleDiffDeg(350, b)) < 1)).toBe(true); // not yet confirmed
    const later = run(s, 8000, 4000, () => [10, 170, null]);
    expect(later.at(-1)).toBeCloseTo(170, 5);
    // A normal 90° turn is followed through 0° without going the long way round.
    const t = new BearingSelector();
    run(t, 2000, 0, () => [10, 330, null]);
    const turn = run(t, 3000, 2000, () => [10, 60, null]);
    for (let i = 1; i < turn.length; i++) expect(Math.abs(angleDiffDeg(turn[i - 1]!, turn[i]!))).toBeLessThan(10);
    expect(turn.at(-1)).toBeCloseTo(60, 5);
    expect(t.blending(5000)).toBe(false);
  });

  it('dead band: small jitter around a settled heading does not rotate the map', () => {
    const s = new BearingSelector();
    run(s, 1000, 0, () => [10, 200, null]);
    const n = noise(3);
    const outs = run(s, 10_000, 1000, () => [10, 200 + n() * 2.5, null]);
    expect(outs.every((b) => b === 200)).toBe(true);
  });

  it('a turn after a long settled / idle gap still animates instead of snapping', () => {
    const s = new BearingSelector();
    run(s, 1000, 0, () => [10, 200, null]);
    run(s, 10_000, 1000, () => [10, 201, null]); // inside the dead band: settled
    // Ticker paused for 5 s, then a 60° turn arrives on the next 1 Hz update.
    const first = s.bearing(10, 260, null, 16_000)!;
    expect(Math.abs(angleDiffDeg(200, first))).toBeLessThan(30);
  });
});

describe('MotionSmoother track matching window', () => {
  it('still matches after a jump far beyond the local search window', () => {
    const geometry = Array.from({ length: 2000 }, (_, i) => destination(A, 90, i * 10));
    const cum = geometry.map((_, i) => i * 10);
    const m = new MotionSmoother(SELF_MOTION);
    m.setTrack({ geometry, cum });
    m.push({ t: 1000, ...geometry[10]!, speed: 20, heading: 90 });
    m.push({ t: 2000, ...geometry[1500]!, speed: 20, heading: 90 });
    const p = m.predict(2000)!;
    expect(haversineM(p, geometry[1500]!)).toBeLessThan(15);
  });
});

describe('FRIEND_MOTION over real friend cadence (presence every 5 s, arriving 3 s late)', () => {
  // Ground truth at 10 Hz: straight, a 90° right turn (9°/s), straight, then a hard stop (crash-like).
  type T = { t: number; lat: number; lng: number; speed: number; heading: number };
  function drive(): T[] {
    const out: T[] = [];
    let p = { lat: 45.5081, lng: -73.5664 };
    let h = 0;
    let v = 15;
    for (let i = 0; i <= 600; i++) {
      const s = i / 10;
      out.push({ t: i * 100, ...p, speed: v, heading: h });
      if (s >= 20 && s < 30) h = normalizeDeg(h + 0.9);
      if (s >= 50) v = Math.max(0, v - 1.2);
      p = destination(p, h, v * 0.1);
    }
    return out;
  }
  function run(cfg: MotionConfig) {
    const truth = drive();
    const m = new MotionSmoother(cfg);
    let next = 0;
    let err = 0;
    let n = 0;
    let frozen = 0;
    let prevShown: { lat: number; lng: number } | null = null;
    for (let i = 0; i < truth.length; i++) {
      const g = truth[i]!;
      const now = g.t;
      // Presence sent every 5 s, delivered 3 s later.
      while (next * 50 < truth.length && next * 5000 + 3000 <= now) {
        const sent = truth[next * 50]!;
        m.push({ t: sent.t, lat: sent.lat, lng: sent.lng, speed: sent.speed, heading: sent.heading }, now);
        next++;
      }
      const shown = m.sample(now);
      if (!shown || now < 8000) continue;
      // The smoother aims at where the car is now (it predicts across the delivery delay).
      const ref = g;
      if (g.t <= 48_000) {
        err += haversineM(shown, ref);
        n++;
        if (prevShown && haversineM(prevShown, shown) < 0.05 && g.speed > 5) frozen++;
      }
      prevShown = shown;
    }
    const stop = truth[truth.length - 1]!;
    const end = m.sample(stop.t + 15_000)!;
    return { meanErr: err / n, frozen, overshootM: haversineM(end, stop) };
  }
  const OLD: MotionConfig = { ...SELF_MOTION, maxExtrapolateMs: 6000, blendMs: 900, snapAboveM: 400 };

  it('tracks a curving drive closer than the old straight-line, 6 s prediction, with no frozen frames', () => {
    const before = run(OLD);
    const after = run(FRIEND_MOTION);
    expect(after.frozen).toBe(0);
    expect(before.frozen).toBeGreaterThan(50);
    // Measured: 15.0 m → 10.1 m mean error, 160 → 0 frozen frames (of 400).
    expect(after.meanErr).toBeLessThan(before.meanErr * 0.8);
  });

  it('settles where a stopped car really stopped', () => {
    expect(run(FRIEND_MOTION).overshootM).toBeLessThan(5);
  });
});

describe('derived friend speed', () => {
  it('caps speed derived from two positions delivered ms apart (relay batch)', () => {
    const m = new MotionSmoother(FRIEND_MOTION);
    m.push({ t: 1000, lat: 45.5081, lng: -73.5664, speed: null, heading: null }, 1000);
    m.push({ t: 1050, lat: 45.5091, lng: -73.5664, speed: null, heading: null }, 1050);
    const p = m.predict(1050 + 12_000)!;
    expect(haversineM(p, { lat: 45.5091, lng: -73.5664 })).toBeLessThan(70 * 12 + 1);
  });
});

describe('DeadReckonGate', () => {
  const cfg = { minGapMs: 1000, errM: 5, errDeg: 15, headingMinMps: 5, heartbeatMovingMs: 3000, heartbeatStillMs: 5000 };
  const at = (t: number, eastM: number, hdg = 90, speed = 20) => ({ t, lat: 0, lng: eastM / 111_320, speed, heading: hdg });

  it('cruising straight sends only at the heartbeat; a turn or a stop sends at once', () => {
    const g = new DeadReckonGate(cfg);
    let sends = 0;
    const feed = (f: ReturnType<typeof at>) => {
      if (g.due(f, f.t)) {
        g.sent(f, f.t);
        sends++;
      }
    };
    for (let s = 0; s <= 10; s++) feed(at(s * 1000, s * 20));
    expect(sends).toBeLessThanOrEqual(5); // was 7–8 at a fixed 1.5 s
    const before = sends;
    feed(at(11_000, 220, 180)); // sharp turn
    expect(sends).toBe(before + 1);
    expect(g.due(at(11_500, 220, 180), 11_500)).toBe(false); // min gap
  });

  it('stopped holds the still heartbeat', () => {
    const g = new DeadReckonGate(cfg);
    const f0 = at(0, 0, 90, 0);
    expect(g.due(f0, 0)).toBe(true);
    g.sent(f0, 0);
    expect(g.due(at(4000, 0, 90, 0), 4000)).toBe(false);
    expect(g.due(at(5000, 0, 90, 0), 5000)).toBe(true);
  });
});
