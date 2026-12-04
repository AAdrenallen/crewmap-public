import { platform, type ExternalNavApp } from '@crewmap/platform';
import type { Poi } from '@crewmap/hazards';
import { tIn } from '@crewmap/shared/i18n';
import { pickBestRouteStop, type BestStop } from '@crewmap/shared/navigation';
import { formatDistance } from '@crewmap/shared/units';
import { engine } from './engine';
import { say, voiceLang } from './nav';
import { markExternalNavLaunched } from './overlay';
import { useApp } from './store';

export type BestStopResult = BestStop<Poi>;

/** Cached points are pulled this far around the car: the 15 km look-ahead plus the detour cap. */
const SEARCH_M = 15_500;

/** Best same-side stop ahead on the active route, from the cached D64 fuel / EV points only (no network). */
export function findBestStop(kind: 'fuel' | 'charging'): BestStopResult | null {
  const s = useApp.getState();
  const route = s.nav?.route;
  const along = s.nav?.progress?.alongM;
  if (!route || along == null || !s.fix) return null;
  const pois = engine.hazards.pois.near(s.fix, SEARCH_M, Date.now());
  return pickBestRouteStop(route, along, pois, s.settings.fuelGrade, { kind });
}

export const stopName = (p: Poi): string => p.brand ?? p.name ?? tIn(voiceLang(), p.kind === 'charging' ? 'poi.charging' : 'poi.fuel');

/** Speaks e.g. "Shell 1.49, 1.2 km ahead on your right" (or the no-stop line). */
export function sayBestStop(stop: BestStopResult | null): void {
  const vl = voiceLang();
  if (!stop) return say(tIn(vl, 'bestStop.none'), 'alert');
  const dist = formatDistance(stop.aheadM, vl);
  const side = tIn(vl, stop.side === 'right' ? 'bestStop.right' : 'bestStop.left');
  const name = stopName(stop.poi);
  if (stop.c10 != null) return say(tIn(vl, 'bestStop.sayFuel', { name, price: (stop.c10 / 1000).toFixed(2), dist, side }), 'alert', [name]);
  if (stop.poi.kind === 'charging') return say(tIn(vl, 'bestStop.sayEv', { name, kw: Math.round(stop.poi.maxKw ?? 0), dist, side }), 'alert', [name]);
  say(tIn(vl, 'bestStop.say', { name, dist, side }), 'alert', [name]);
}

/** One-tap handoff: Google Maps if installed, else Waze, navigating to the stop. */
export async function goToStop(stop: BestStopResult): Promise<boolean> {
  const apps: ExternalNavApp[] = await platform.externalNav.available().catch(() => []);
  const app = apps.includes('gmaps') ? 'gmaps' : apps[0];
  if (!app) return false;
  const ok = await platform.externalNav.launch(app, stop.poi);
  if (ok) markExternalNavLaunched();
  return ok;
}
