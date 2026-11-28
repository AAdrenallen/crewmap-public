import { haversineM, type LatLng } from '@crewmap/shared/geo';
import type { Place } from '@crewmap/shared/places';
import * as db from './db';

const KEY = 'riskingIt.v1';
const MAX_ENTRIES = 500;
const LOW_BAT_PCT = 20;
const REARM_BAT_PCT = 25;
const MIN_HOME_RADIUS_M = 200;

let armed = true;

/**
 * Tracks "Risking it" leaderboard incidents: battery <= 20% while unplugged and away from both your own
 * home(s) and any crewmate's shared home(s). Uses hysteresis (re-arms after plugging in, charging to >= 25%,
 * or returning to any home) so one low-battery outing is counted once. Zero extra sensor/battery wakeups.
 */
export async function recordRiskingIt(
  battery: { level: number | null; charging: boolean },
  fix: LatLng | null,
  places: Place[],
  now = Date.now(),
): Promise<boolean> {
  if (battery.charging || (battery.level !== null && battery.level >= REARM_BAT_PCT)) {
    armed = true;
    return false;
  }
  if (!fix || battery.level === null || battery.level > LOW_BAT_PCT) return false;

  const atAnyHome = places.some(
    (p) => p.type === 'home' && haversineM(fix, p) <= Math.max(MIN_HOME_RADIUS_M, p.radiusM),
  );
  if (atAnyHome) {
    armed = true;
    return false;
  }
  if (!armed) return false;

  armed = false;
  const prev = await db.kvGet<number[]>(KEY, []).catch(() => []);
  const next = [...prev, now].slice(-MAX_ENTRIES);
  await db.kvSet(KEY, next).catch(() => undefined);
  return true;
}

export async function loadRiskingIt(): Promise<number[]> {
  return db.kvGet<number[]>(KEY, []).catch(() => []);
}
