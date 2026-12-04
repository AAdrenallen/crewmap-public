import type { Pose } from '@crewmap/shared/motion';

/** Below this (degrees, ~1 cm) a pose move is not drawable: no store update, no marker / camera re-render. */
const EPS_DEG = 1e-7;

/** Whether a self-pose tick would draw the same thing as the last one (same spot, heading and bearing). */
export function samePoseState(a: { pose: Pose | null; bearing: number | null }, b: { pose: Pose | null; bearing: number | null }): boolean {
  if (a.bearing !== b.bearing) return false;
  if (a.pose === b.pose) return true;
  if (!a.pose || !b.pose) return false;
  return Math.abs(a.pose.lat - b.pose.lat) < EPS_DEG && Math.abs(a.pose.lng - b.pose.lng) < EPS_DEG && a.pose.heading === b.pose.heading;
}
