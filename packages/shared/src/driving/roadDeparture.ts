import { angleDiffDeg, haversineM, normalizeDeg, type LatLng } from '../geo';
import type { LocationSample } from './types';

/**
 * Leaving the road, from GPS alone (D128). No road network on the phone, so the signature is the car's own motion:
 * a straight cruise at speed, then a swerve while still fast, then an abrupt stop (emergency-level deceleration)
 * within a few seconds and metres. Braking for a light after a bend is firm, not abrupt (≤ 4 m/s²), exits keep
 * rolling, and turns happen after slowing down, so none of those fire. Only good fixes with a reported speed count
 * (GPS jumps between towers can fake a swerve and a stop). It fires at the stop; whether the car stays put is the
 * check-in's job (it asks only after 90 s still stopped and ends the moment the car moves). Pure: the caller feeds fixes.
 */
export const ROAD_DEPARTURE = {
  /** Fixes worse than this, or without a reported speed, are ignored. */
  maxAccuracyM: 20,
  /** The cruise before: this window (s before the swerve) at least this fast (50 km/h), heading within ±spread. */
  cruiseFromS: 10,
  cruiseToS: 3,
  cruiseMinMps: 13.9,
  cruiseSpreadDeg: 10,
  cruiseMinFixes: 3,
  /** The swerve: course this far off the cruise course while still at least this fast (35 km/h). */
  swerveDeg: 20,
  swerveMinMps: 9.7,
  /** The stop: below this speed (5 km/h), within this long and this far after the swerve began... */
  stopMps: 1.4,
  stopWithinS: 6,
  stopWithinM: 80,
  /** ...with at least this deceleration between two consecutive good fixes on the way (≈ 0.6 g; firm braking is ≤ 4). */
  abruptMps2: 6,
} as const;

export interface RoadDeparture {
  /** When the swerve began (epoch ms). */
  t: number;
  /** Where the car came to rest. */
  at: LatLng;
}

type Good = LocationSample & { speed: number; heading: number | null };

function circularMean(hs: number[]): number {
  let x = 0;
  let y = 0;
  for (const h of hs) {
    x += Math.cos((h * Math.PI) / 180);
    y += Math.sin((h * Math.PI) / 180);
  }
  return normalizeDeg((Math.atan2(y, x) * 180) / Math.PI);
}

export class RoadDepartureDetector {
  private recent: Good[] = [];
  private swerve: { t: number; at: LatLng; maxDecel: number } | null = null;

  constructor(private readonly th = ROAD_DEPARTURE) {}

  fix(f: LocationSample): RoadDeparture | null {
    if (f.speed === null || f.accuracy > this.th.maxAccuracyM) return null;
    const g = f as Good;
    const prev = this.recent.length ? this.recent[this.recent.length - 1]! : null;
    this.recent.push(g);
    while (this.recent.length && g.t - this.recent[0]!.t > (this.th.cruiseFromS + 1) * 1000) this.recent.shift();

    if (this.swerve) {
      if (prev && g.t > prev.t) this.swerve.maxDecel = Math.max(this.swerve.maxDecel, (prev.speed - g.speed) / ((g.t - prev.t) / 1000));
      if (g.t - this.swerve.t > this.th.stopWithinS * 1000 || haversineM(this.swerve.at, g) > this.th.stopWithinM) {
        this.swerve = null;
      } else if (g.speed <= this.th.stopMps) {
        const s = this.swerve;
        this.swerve = null;
        return s.maxDecel >= this.th.abruptMps2 ? { t: s.t, at: { lat: g.lat, lng: g.lng } } : null;
      } else return null;
    }

    if (g.heading === null || g.speed < this.th.swerveMinMps) return null;
    const cruise = this.recent.filter((r) => r.t >= g.t - this.th.cruiseFromS * 1000 && r.t <= g.t - this.th.cruiseToS * 1000);
    if (cruise.length < this.th.cruiseMinFixes) return null;
    if (cruise.some((r) => r.speed < this.th.cruiseMinMps || r.heading === null)) return null;
    const hs = cruise.map((r) => r.heading!);
    const course = circularMean(hs);
    if (hs.some((h) => Math.abs(angleDiffDeg(course, h)) > this.th.cruiseSpreadDeg)) return null;
    if (Math.abs(angleDiffDeg(course, g.heading)) >= this.th.swerveDeg) {
      // Braking that began on the fix before the swerve counts too.
      const d0 = prev && g.t > prev.t ? (prev.speed - g.speed) / ((g.t - prev.t) / 1000) : 0;
      this.swerve = { t: g.t, at: { lat: g.lat, lng: g.lng }, maxDecel: d0 };
    }
    return null;
  }

  reset(): void {
    this.swerve = null;
    this.recent = [];
  }
}
