import { haversineM, type LatLng } from '@crewmap/shared/geo';
import type { LocationSample, Trip } from '@crewmap/shared/driving';
import {
  detectStops, driverTag, observe, ROAD_KNOWLEDGE, spots, tripEvents, warningsNear,
  type RoadEntries, type RoadSpot,
} from '@crewmap/shared/insight';
import type { Crews } from './crews';
import { loadRoughCells } from './tripInsights';

export interface RoadNotice {
  kind: 'brake' | 'wait' | 'park';
  /** Crewmate who last hit it, when known. */
  name: string | null;
  slippery: boolean;
  distanceM: number;
}

const REFRESH_MS = 5 * 60_000;

/** Crew road knowledge (D81): records my trips' events into the crew docs and warns near known spots while navigating. */
class RoadKnowledge {
  private crews: Crews | null = null;
  private me = '';
  private cache: { at: number; spots: RoadSpot[]; nameOf: (t: string) => string | null } | null = null;
  private said = new Set<string>();

  attach(crews: Crews, selfId: string): void {
    this.crews = crews;
    this.me = selfId;
    this.cache = null;
  }

  /** Navigation session start: announce each spot once per trip. */
  reset(): void {
    this.said = new Set();
    this.cache = null;
  }

  /** From a finished driver trip: hard brakes, long signal waits, slow parking near the end. */
  record(trip: Trip, nowMs = Date.now()): void {
    const crews = this.crews;
    if (!crews || trip.passenger || trip.points.length < 2) return;
    const samples: LocationSample[] = trip.points.map((p) => ({ t: p.t, lat: p.lat, lng: p.lng, speed: p.speed, heading: p.heading, accuracy: 10 }));
    const end = trip.points[trip.points.length - 1]!;
    const inZone = trip.points.findIndex((p) => haversineM(p, end) <= ROAD_KNOWLEDGE.parkRadiusM);
    const first = trip.points[0]!;
    const parking =
      trip.distanceM >= 1000 && haversineM(first, end) > ROAD_KNOWLEDGE.parkRadiusM && inZone >= 0
        ? { at: end as LatLng, timeToParkS: (end.t - trip.points[inZone]!.t) / 1000 }
        : undefined;
    const events = tripEvents({
      hardBrakes: trip.events.filter((e) => e.kind === 'hardBrake').map((e) => ({ lat: e.lat, lng: e.lng })),
      stops: detectStops(samples).map((s) => ({ at: { lat: s.lat, lng: s.lng }, durationS: s.waitS })),
      parking,
    });
    if (events.length === 0) return;
    const tag = driverTag(this.me);
    let mine: RoadEntries = {};
    for (const [k, v] of Object.entries(crews.roadAll().entries)) if (k.endsWith(`:${tag}`)) mine[k] = v;
    for (const e of events) mine = observe(mine, this.me, e.kind, e.at, nowMs);
    crews.putRoad(mine, nowMs);
    this.cache = null;
  }

  /** Per fix while navigating: the one spot within range not yet announced, or null. */
  update(pos: LatLng, slippery: boolean, now: number): RoadNotice | null {
    const crews = this.crews;
    if (!crews) return null;
    if (!this.cache || now - this.cache.at > REFRESH_MS) {
      const { entries, nameOf } = crews.roadAll();
      this.cache = { at: now, spots: spots(entries, now), nameOf };
    }
    const w = warningsNear(this.cache.spots, pos, now, this.said, slippery)[0];
    if (!w) return null;
    this.said.add(w.spot.id);
    const mine = w.spot.lastTag === driverTag(this.me);
    return { kind: w.spot.kind, name: mine ? null : this.cache.nameOf(w.spot.lastTag), slippery: w.slippery, distanceM: Math.round(haversineM(pos, w.spot)) };
  }
}

export const roadKnowledge = new RoadKnowledge();

/** Learned rough-road cells within `radiusM` of `pos` (wires dark `insightRough.v1` data into road warnings). */
export async function roughSpotsNear(pos: LatLng, radiusM = 400, nowMs = Date.now()): Promise<{ lat: number; lng: number; spikes: number; index: number }[]> {
  const cells = await loadRoughCells(nowMs);
  return cells
    .filter((c) => c.spikes >= 2 && haversineM(pos, c) <= radiusM)
    .sort((a, b) => b.spikes - a.spikes || b.index - a.index)
    .map((c) => ({ lat: c.lat, lng: c.lng, spikes: c.spikes, index: c.index }));
}
