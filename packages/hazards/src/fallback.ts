import type { HazardSourceId, HealthStatus, SourceHealth } from './types';

/** A network blip is 'degraded'; this many in a row counts as "Waze down" for alert coverage. */
export const WAZE_DOWN_AFTER_FAILURES = 2;

export interface AlertCoverage {
  /** True when police alerts can't come from the Waze Live Map (kill switch, blocked, shape change, repeated failures). */
  wazeDown: boolean;
  /** Waze status behind `wazeDown` (null when Waze is fine or not configured). */
  reason: HealthStatus | null;
  /** Sources still feeding alerts. Crew reports and Mapbox incidents need no health check, so they are always listed. */
  fallback: HazardSourceId[];
}

const HARD: HealthStatus[] = ['blocked', 'shapeChanged', 'disabled', 'capReached'];

function down(h: SourceHealth | undefined): boolean {
  if (!h) return true;
  return HARD.includes(h.status) || (h.status === 'degraded' && h.consecutiveFailures >= WAZE_DOWN_AFTER_FAILURES);
}

/** Pure: derive police-alert coverage from source health. Recovery is automatic: one ok Waze fetch clears `wazeDown`. */
export function alertCoverage(health: SourceHealth[]): AlertCoverage {
  const by = new Map(health.map((h) => [h.source, h]));
  const waze = by.get('waze');
  const wazeDown = waze !== undefined && down(waze);
  const fallback: HazardSourceId[] = ['friends'];
  if (wazeDown && !down(by.get('waze-paid'))) fallback.push('waze-paid');
  for (const s of ['quebec', 'montreal'] as const) if (by.has(s) && !down(by.get(s))) fallback.push(s);
  fallback.push('mapbox');
  return { wazeDown, reason: wazeDown ? waze.status : null, fallback };
}
