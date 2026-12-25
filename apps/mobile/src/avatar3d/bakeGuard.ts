import { CARS, DEFAULT_CAR, type CarConfig } from '@crewmap/shared/avatar';

/**
 * Pure guards around on-device sprite baking: a bake failure (GL context, driver, model) must never take the app
 * down, and must not be retried on every mount.
 */

/** A ride whose bake failed this session rides the default model instead (unknown ids too). */
export function rideFallback(car: CarConfig, failed: ReadonlySet<string>): CarConfig {
  const known = (CARS as readonly string[]).includes(car.model);
  if (car.model === DEFAULT_CAR.model) return car;
  return !known || failed.has(car.model) ? { ...car, model: DEFAULT_CAR.model } : car;
}

/** Whether a sheet (and its supersampled cell target) fits the GPU's texture/renderbuffer limits. */
export function sheetFits(cols: number, rows: number, cell: number, supersample: number, maxTex: number, maxRb: number): boolean {
  if (!(maxTex > 0) || !(maxRb > 0)) return false;
  const w = cols * cell;
  const h = rows * cell;
  const big = cell * supersample;
  const lim = Math.min(maxTex, maxRb);
  return w <= lim && h <= lim && big <= lim;
}

/** Seconds of running time a bake step (context, model files, snapshot) may take before it counts as hung. */
export const BAKE_STEP_LIMIT_S = 20;

/**
 * Rejects when `p` is still pending after `limitS` one-second ticks. Ticks, not wall time: iOS freezes a backgrounded app,
 * and the time it slept must not fail a step that is about to finish. A result that comes too late goes to `late`.
 */
export function withLimit<T>(p: Promise<T>, what: string, late?: (v: T) => void, limitS = BAKE_STEP_LIMIT_S): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let ticks = 0;
    let over = false;
    const timer = setInterval(() => {
      if (++ticks < limitS) return;
      over = true;
      clearInterval(timer);
      reject(new Error(`${what} timed out`));
    }, 1000);
    p.then(
      (v) => {
        clearInterval(timer);
        if (over) late?.(v);
        else resolve(v);
      },
      (e: unknown) => {
        clearInterval(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Consecutive bake failures after which baking stays off for the session (flat fallback badges instead). */
export const BAKE_FAILS_MAX = 3;

/** Session circuit breaker: counts consecutive failures; any success resets it. */
export class BakeBreaker {
  private fails = 0;
  constructor(private readonly max = BAKE_FAILS_MAX) {}
  get open(): boolean {
    return this.fails >= this.max;
  }
  fail(): void {
    this.fails++;
  }
  ok(): void {
    this.fails = 0;
  }
}
