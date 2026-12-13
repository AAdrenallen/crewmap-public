import { Pedometer } from 'expo-sensors';
import type { StepCounter } from '../contracts';

/**
 * Hardware step counter (Android TYPE_STEP_COUNTER, iOS CMPedometer) via expo-sensors: counted on the sensor hub
 * at ~no battery cost, cumulative, so a sleeping CPU loses no steps. `read()` is null until the first event
 * (no sensor, or permission denied).
 */
export function startSteps(): StepCounter {
  let steps: number | null = null;
  let sub: { remove(): void } | null = null;
  try {
    sub = Pedometer.watchStepCount((r) => {
      steps = r.steps;
    });
  } catch {
    sub = null;
  }
  return {
    read: () => steps,
    stop: () => {
      sub?.remove();
      sub = null;
    },
  };
}
