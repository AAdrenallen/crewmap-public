import { DRIVING_THRESHOLDS } from './thresholds';
import type { RiskyEvent } from './types';

type ScoreTh = (typeof DRIVING_THRESHOLDS)['score'];

export function eventPenalty(e: RiskyEvent, th: ScoreTh = DRIVING_THRESHOLDS.score): number {
  switch (e.kind) {
    case 'hardBrake':
      return th.hardBrake[e.severity];
    case 'rapidAccel':
      return th.rapidAccel[e.severity];
    case 'cornering':
      return th.cornering[e.severity];
    case 'speeding': {
      const dur = e.tEnd !== undefined ? Math.max(0, (e.tEnd - e.t) / 1000) : 0;
      return th.speedingBase[e.severity] + th.speedingPerS[e.severity] * dur;
    }
    case 'phoneHandling':
      return th.phoneBase + th.phonePerS * Math.max(0, e.value);
    case 'lateNight':
      return th.lateNight;
    case 'crash':
      // Crash-like spikes alert the owner only; they don't change the score.
      return 0;
  }
}

/**
 * 0–100 safety score. Penalties are normalised per `exposureKm` of driving so a long clean drive with one brake
 * scores higher than a 2 km drive with one brake. Passenger trips are excluded (null).
 */
export function tripScore(
  events: RiskyEvent[],
  distanceM: number,
  passenger: boolean,
  th: ScoreTh = DRIVING_THRESHOLDS.score,
): number | null {
  if (passenger) return null;
  const raw = events.reduce((sum, e) => sum + eventPenalty(e, th), 0);
  const exposure = Math.max(1, distanceM / 1000 / th.exposureKm);
  const p = Math.max(0, raw) / exposure;
  return Math.round(100 * Math.exp(-p / th.decay));
}

export type ScoreRuleKind = 'hardBrake' | 'rapidAccel' | 'cornering' | 'speeding' | 'phoneHandling';
export interface ScoreRule {
  kind: ScoreRuleKind;
  /** Penalty points at the lightest and heaviest severity (before any per-second part). */
  min: number;
  max: number;
  /** Points also grow with how long the event lasts. */
  perSecond: boolean;
}

/**
 * D145: the score rules as the UI explains them, read from the same config `tripScore` uses so the
 * explanation can never drift from the maths. Kinds worth 0 points (late night, crash) are left out.
 */
export function scoreRules(th: ScoreTh = DRIVING_THRESHOLDS.score): { start: 100; exposureKm: number; rules: ScoreRule[] } {
  const sev = (a: readonly number[]) => ({ min: Math.min(...a), max: Math.max(...a) });
  const rules: ScoreRule[] = [
    { kind: 'hardBrake', ...sev(th.hardBrake), perSecond: false },
    { kind: 'rapidAccel', ...sev(th.rapidAccel), perSecond: false },
    { kind: 'cornering', ...sev(th.cornering), perSecond: false },
    { kind: 'speeding', ...sev(th.speedingBase), perSecond: true },
    { kind: 'phoneHandling', min: th.phoneBase, max: th.phoneBase, perSecond: th.phonePerS > 0 },
  ];
  return { start: 100, exposureKm: th.exposureKm, rules: rules.filter((r) => r.max > 0) };
}
