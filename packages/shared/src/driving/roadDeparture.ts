import { angleDiffDeg, haversineM, normalizeDeg, type LatLng } from '../geo';
import type { LocationSample } from './types';

/**
 * Leaving the road, from GPS alone (D128). No road network on the phone, so the signature is the car's own motion:
 * a straight cruise at speed, then a swerve while still fast, then an abrupt stop (emergency-level deceleration)
 * within a few seconds and metres. Braking for a light after a bend is firm, not abrupt (≤ 4 m/s²), exits keep
 * rolling, and turns happen after slowing down, so none of those fire. Only good fixes with a reported speed count
 * (GPS jumps between towers can fake a swerve and a stop). Every braking step must also agree with the positions
 * (D129): the distance between two fixes is what their average speed covers (no more, no less: a held position with a
 * fresh speed fails too). At the stop, the whole swerve-to-stop stretch must be short enough for braking (a car that
 * kept going covers its cruise speed × time), and with fixes ≤ 1.5 s apart at least one slowing fix must lie between.
 * A car at rest sends no more fixes (distance filter), so no fix after the stop is awaited. Trade-off: an impact that
 * stops the car dead long after the swerve looks like a glitch and is left to the IMU crash detector. It fires at the stop; whether it stays put is the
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
  /** Position check of each step after the swerve: distance ≤ average reported speed × time × this + slack. */
  stepFactor: 1.3,
  stepSlackM: 6,
  /** Swerve-to-stop distance at most this share of the swerve speed × time (braking covers ≤ ~half; a glitch, all). */
  stopShare: 0.8,
  /** Fixes this close (s) need a slowing fix between the swerve and the stop. */
  denseFixS: 1.5,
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
  private swerve: { t: number; at: LatLng; v0: number; maxDecel: number; between: number } | null = null;

  constructor(private readonly th = ROAD_DEPARTURE) {}

  fix(f: LocationSample): RoadDeparture | null {
    if (f.speed === null || f.accuracy > this.th.maxAccuracyM) return null;
    const g = f as Good;
    const prev = this.recent.length ? this.recent[this.recent.length - 1]! : null;
    // Out of order or a repeat: ignore.
    if (prev && g.t <= prev.t) return null;
    this.recent.push(g);
    while (this.recent.length && g.t - this.recent[0]!.t > (this.th.cruiseFromS + 1) * 1000) this.recent.shift();

    if (this.swerve) {
      if (prev) {
        const dt = (g.t - prev.t) / 1000;
        const d = haversineM(prev, g);
        const avg = ((prev.speed + g.speed) / 2) * dt;
        if (d > avg * this.th.stepFactor + this.th.stepSlackM || d < avg / this.th.stepFactor - this.th.stepSlackM) {
          // The speeds and the positions disagree: a glitch, not a stop.
          this.swerve = null;
          return null;
        }
        this.swerve.maxDecel = Math.max(this.swerve.maxDecel, (prev.speed - g.speed) / dt);
      }
      if (g.t - this.swerve.t > this.th.stopWithinS * 1000 || haversineM(this.swerve.at, g) > this.th.stopWithinM) {
        this.swerve = null;
      } else if (g.speed <= this.th.stopMps) {
        const s = this.swerve;
        this.swerve = null;
        const T = (g.t - s.t) / 1000;
        const short = haversineM(s.at, g) <= this.th.stopShare * s.v0 * T;
        const dense = prev !== null && (g.t - prev.t) / 1000 <= this.th.denseFixS;
        return s.maxDecel >= this.th.abruptMps2 && short && (!dense || s.between > 0) ? { t: s.t, at: { lat: g.lat, lng: g.lng } } : null;
      } else {
        if (prev && g.speed < prev.speed) this.swerve.between++;
        return null;
      }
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
      this.swerve = { t: g.t, at: { lat: g.lat, lng: g.lng }, v0: g.speed, maxDecel: d0, between: 0 };
    }
    return null;
  }

  reset(): void {
    this.swerve = null;
    this.recent = [];
  }
}
