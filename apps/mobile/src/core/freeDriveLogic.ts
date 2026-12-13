import { angleDiffDeg, bearingDeg, haversineM } from '@crewmap/shared/geo';

export interface FreeDriveHazard {
  id: string;
  type: string;
  lat: number;
  lng: number;
}

export interface FreeDriveAlert<H extends FreeDriveHazard = FreeDriveHazard> {
  hazard: H;
  distanceM: number;
}

export const FREE_DRIVE_MAX_AHEAD_M = 1500;
export const FREE_DRIVE_CONE_DEG = 35;

/**
 * Pure Free-Drive hazard lookahead (no route required): finds the nearest hazard within 1.5 km
 * inside a ±35° forward heading cone while moving.
 */
export function hazardAheadFreeDrive<H extends FreeDriveHazard>(
  fix: { lat: number; lng: number; heading: number | null; speed: number | null } | null,
  hazards: readonly H[],
  announced?: ReadonlySet<string>,
): FreeDriveAlert<H> | null {
  if (!fix || fix.heading === null || (fix.speed ?? 0) < 3) return null;
  let best: FreeDriveAlert<H> | null = null;
  for (const h of hazards) {
    if (announced?.has(h.id)) continue;
    const dist = haversineM(fix, h);
    if (dist > FREE_DRIVE_MAX_AHEAD_M || dist < 15) continue;
    const brg = bearingDeg(fix, h);
    if (Math.abs(angleDiffDeg(fix.heading, brg)) > FREE_DRIVE_CONE_DEG) continue;
    if (!best || dist < best.distanceM) best = { hazard: h, distanceM: Math.round(dist) };
  }
  return best;
}
