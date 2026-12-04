import type { PulseWidgetService } from '../contracts';
import { native } from '../native';

/**
 * Crew pulse home-screen widget (Kotlin `CrewPulseWidget`, D113). JSON goes to SharedPreferences and placed widgets are
 * redrawn; with no widget placed only the data is stored. On an older binary the native calls are missing and
 * `available()` is false.
 */
export const androidPulseWidget: PulseWidgetService = {
  available: () => typeof native.pulseWidgetSet === 'function',
  set: (json) => {
    try {
      return native.pulseWidgetSet?.(json) ?? false;
    } catch {
      return false;
    }
  },
  clear: (label) => {
    try {
      native.pulseWidgetClear?.(label);
    } catch {
      // Older binary.
    }
  },
};
