import { describe, expect, it } from 'vitest';
import { destination } from '../src/geo';
import { StayDetector, StrideModel, WALK, WalkTracker } from '../src/stats/core';

const A = { lat: 48.8584, lng: 2.2945 };

// A straight walk east: one fix every 30 s at `speed`, `cad` steps/s, given accuracy and N/S jitter.
function walk(w: WalkTracker, o: { speed: number; cad: number; acc: number; jitter?: number; n?: number; steps?: boolean }) {
  let out = null;
  const n = o.n ?? 40;
  for (let i = 0; i <= n; i++) {
    const p = destination(destination(A, 90, i * 30 * o.speed), i % 2 ? 0 : 180, o.jitter ?? 0);
    out = w.onFix({ t: i * 30_000, ...p, speed: o.speed, accuracy: o.acc }, true, o.steps === false ? null : Math.round(i * 30 * o.cad)) ?? out;
  }
  return out ?? w.close();
}

describe('WalkTracker without a step counter', () => {
  it('coarse jittery fixes do not add phantom distance; clean GPS counts in full', () => {
    expect(walk(new WalkTracker(), { speed: 1.4, cad: 1.8, acc: 10, steps: false })!.distanceM).toBeCloseTo(1680, -1);
    // A ±50 m zigzag reads ~4500 m raw for a 1680 m walk; gated it stays within 25 %.
    expect(walk(new WalkTracker(), { speed: 1.4, cad: 1.8, acc: 60, jitter: 50, steps: false })!.distanceM).toBeLessThan(1680 * 1.25);
  });
});

describe('StrideModel + fused walks', () => {
  it('learns the user stride per cadence band from clean GPS and keeps it', () => {
    const m = new StrideModel();
    // This user's stride is 0.9 m at 1.8 steps/s (prior says ~0.77).
    const w = new WalkTracker(m);
    const r = walk(w, { speed: 1.62, cad: 1.8, acc: 8 })!;
    expect(Math.abs(r.distanceM - 1944) / 1944).toBeLessThan(0.01);
    expect(r.steps).toBeGreaterThan(2000);
    expect(m.stride(1.8).m).toBeCloseTo(0.9, 2);
    expect(m.stride(1.8).rel).toBe(WALK.relErrBand);
    // Round-trips through storage; a corrupt state falls back to the prior.
    expect(new StrideModel(JSON.parse(JSON.stringify(m))).stride(1.8).m).toBeCloseTo(0.9, 2);
    expect(new StrideModel({ f: [1], w: [NaN] } as never).stride(1.8).rel).toBe(WALK.relErrPrior);
  });

  it('with poor GPS the learnt stride carries the distance', () => {
    const m = new StrideModel();
    walk(new WalkTracker(m), { speed: 1.62, cad: 1.8, acc: 8 });
    // Same pace, now coarse jittery fixes: fused distance tracks steps × 0.9 m, not the zigzag.
    const r = walk(new WalkTracker(m), { speed: 1.62, cad: 1.8, acc: 60, jitter: 50 })!;
    expect(Math.abs(r.distanceM - 1944) / 1944).toBeLessThan(0.08);
  });

  it('deferred batches and a lagging step counter neither double count nor turn a walk into a run', () => {
    const m = new StrideModel();
    walk(new WalkTracker(m), { speed: 1.62, cad: 1.8, acc: 8 });
    const run = (stepAt: (i: number) => number, fresh: (i: number) => boolean) => {
      const w = new WalkTracker(m);
      let out = null;
      for (let i = 0; i <= 40; i++) {
        const p = destination(A, 90, i * 30 * 1.62);
        out = w.onFix({ t: i * 30_000, ...p, speed: 1.62, accuracy: 8 }, true, Math.round(stepAt(i) * 30 * 1.8), fresh(i)) ?? out;
      }
      return out ?? w.close();
    };
    // Batches of 4 delivered after the newest fix: only that one is fresh, the reading is "now" for it.
    const batched = run((i) => Math.min(40, Math.ceil((i + 1) / 4) * 4 - 1), (i) => i % 4 === 3)!;
    expect(batched.kind).toBe('walk');
    expect(Math.abs(batched.distanceM - 1944) / 1944).toBeLessThan(0.03);
    // Counter one fix behind, stuck every 3rd fix: same distance, no burst counted twice.
    const lagging = run((i) => Math.max(0, i % 3 === 0 ? i - 2 : i - 1), () => true)!;
    expect(lagging.kind).toBe('walk');
    expect(Math.abs(lagging.distanceM - 1944) / 1944).toBeLessThan(0.05);
  });

  it('classifies runs by cadence and rejects implausible calibrations', () => {
    expect(walk(new WalkTracker(), { speed: 3.2, cad: 2.8, acc: 8 })!.kind).toBe('run');
    expect(walk(new WalkTracker(), { speed: 1.4, cad: 1.8, acc: 8 })!.kind).toBe('walk');
    const m = new StrideModel();
    expect(m.learn(1.8, 3)).toBe(false);
    expect(m.learn(5, 0.8)).toBe(false);
    // The pre-cadence single stride seeds the overall factor.
    expect(new StrideModel(0.9).stride(1.8).rel).toBe(WALK.relErrGlobal);
    expect(new StrideModel(0.9).stride(1.8).m).toBeCloseTo(0.9, 2);
    expect(StrideModel.band(1.8)).toBe(StrideModel.band(1.9));
    expect(StrideModel.band(1.8)).not.toBe(StrideModel.band(2.8));
  });
});

describe('StayDetector', () => {
  it('a coarse outlier does not break a stay; the visit is the weighted centre', () => {
    const s = new StayDetector();
    let v = null;
    for (let i = 0; i <= 12; i++) {
      const p = i === 5 ? { ...destination(A, 0, 200), accuracy: 150 } : { ...destination(A, i * 30, 8), accuracy: 10 };
      v = s.onFix({ t: i * 60_000, ...p }) ?? v;
    }
    expect(v).not.toBeNull();
    expect(Math.abs(v!.lat - A.lat)).toBeLessThan(0.0002);
  });
});

describe('walk review fixes', () => {
  it('a stretch with no usable fix after the last fuse adds steps, never NaN', () => {
    const w = new WalkTracker(new StrideModel());
    const t0 = 1_800_000_000_000;
    for (let i = 0; i <= 40; i++) {
      const acc = i <= 20 ? 8 : 150;
      w.onFix({ lat: 48.8584 + i * 0.0001, lng: 2.2945, t: t0 + i * 10_000, accuracy: acc, speed: 1.1 } as never, true, i * 18);
    }
    const s = w.close();
    expect(s && Number.isFinite(s.distanceM)).toBe(true);
  });

  it('re-loading a legacy stride does not learn it twice', () => {
    const m = new StrideModel(0.9);
    const w = [...m.w];
    m.load(0.9);
    expect(m.w).toEqual(w);
  });
});
