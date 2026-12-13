import { ROUTE_WEATHER, hereSample, openMeteoUrl, parseOpenMeteo, sampleRoute, worstAhead, type WxKind, type WxSample } from '@crewmap/shared/weather';
import type { NavRoute } from '@crewmap/shared/navigation';
import { countRequest, countSaved } from './apiBudget';

export interface RouteWeatherView {
  here: WxSample | null;
  ahead: { sample: WxSample; distanceM: number } | null;
  samples: WxSample[];
}

const FAIL_BACKOFF_MS = 5 * 60_000;

/** Open-Meteo along the navigated route (D95): one batched request at route start, then at most every 30 min. */
class RouteWeather {
  private routeId: string | null = null;
  private fetchedAt = -1;
  private failedAt = -1;
  private gen = 0;
  private inflight: AbortController | null = null;
  private samples: WxSample[] = [];
  private busy = false;
  private said = new Set<WxKind>();
  readonly listeners = new Set<() => void>();

  reset(): void {
    this.gen++;
    this.inflight?.abort();
    this.inflight = null;
    this.busy = false;
    this.routeId = null;
    this.fetchedAt = -1;
    this.failedAt = -1;
    this.samples = [];
    this.said = new Set();
    this.emit();
  }

  async refresh(route: NavRoute, alongM: number, now: number): Promise<void> {
    if (this.busy) return;
    if (this.routeId === route.id && this.fetchedAt >= 0 && now - this.fetchedAt < ROUTE_WEATHER.refreshMs) {
      countSaved('weather');
      return;
    }
    if (this.failedAt >= 0 && now - this.failedAt < FAIL_BACKOFF_MS) return;
    this.busy = true;
    const gen = this.gen;
    const ctrl = new AbortController();
    this.inflight = ctrl;
    // A hung request would keep `busy` set (no refetch this route) and stall the hazard cycle awaiting it.
    const timeout = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const pts = sampleRoute(route, alongM, now);
      const res = await fetch(openMeteoUrl(pts), { signal: ctrl.signal });
      countRequest('weather');
      if (gen !== this.gen) return;
      if (!res.ok) {
        this.failedAt = now;
        return;
      }
      const samples = parseOpenMeteo(await res.json(), pts);
      if (gen !== this.gen) return;
      if (!samples.length) {
        this.failedAt = now;
        return;
      }
      this.samples = samples;
      this.routeId = route.id;
      this.fetchedAt = now;
      this.failedAt = -1;
      this.emit();
    } catch {
      // offline or feed down: back off before retrying and keep the last answer
      if (gen === this.gen) this.failedAt = now;
    } finally {
      clearTimeout(timeout);
      if (this.inflight === ctrl) this.inflight = null;
      if (gen === this.gen) this.busy = false;
    }
  }

  view(alongM: number): RouteWeatherView {
    return { here: hereSample(this.samples, alongM), ahead: worstAhead(this.samples, alongM), samples: this.samples };
  }

  /** A severe condition ahead (heavy snow, freezing rain, storm), once per kind per trip. */
  severe(alongM: number): { kind: WxKind; distanceM: number } | null {
    const w = worstAhead(this.samples, alongM);
    if (!w || w.sample.severity < ROUTE_WEATHER.severeAt || this.said.has(w.sample.kind)) return null;
    this.said.add(w.sample.kind);
    return { kind: w.sample.kind, distanceM: w.distanceM };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

export const routeWeather = new RouteWeather();
