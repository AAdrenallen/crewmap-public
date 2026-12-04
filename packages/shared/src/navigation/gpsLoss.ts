import { angleDiffDeg, bearingDeg, haversineM, pointAlong, projectOnPolyline } from '../geo';
import type { Fix } from './progress';
import type { NavRoute } from './route';

/**
 * Tunnel / GPS-loss positioning during navigation (D94). When fixes stop (or stay too coarse) while on the route, the
 * position is dead-reckoned ALONG the route geometry (turns, forks and exits inside a tunnel follow the route) from
 * the last GPS speed. The only sensor input is the linear-acceleration magnitude the driving pipeline already samples
 * at 20 Hz: it has no sign, so it only says "stopped" (quiet) or "moving" (road vibration), which drives stop-and-go.
 * Tunnels on the route (Mapbox intersection class `tunnel`, i.e. OSM tunnel=yes) arm a faster start and a longer cap.
 */
export const GPS_LOSS = {
  /** A fix counts as GPS at or below this accuracy (m); coarser ones (cell / Wi-Fi grade) are ignored while estimating. */
  usableAccuracyM: 50,
  /** Estimation ends on one fix this good, or on `recoverUsableFixes` usable fixes in a row. */
  recoverAccuracyM: 30,
  recoverUsableFixes: 2,
  /** No usable fix for this long before estimating: open road (an app hiccup must not move the puck) / in a tunnel. */
  lossAfterS: 4,
  lossAfterTunnelS: 2,
  /** A tunnel span arms from this far before its portal. */
  armBeforeTunnelM: 250,
  /** Only estimate when the last usable fix moved at least this fast (m/s), unless inside a tunnel and the IMU says moving. */
  minSpeedMps: 2,
  /** The last usable fix must be this close to the route and heading along it. */
  onRouteM: 35,
  headingMatchDeg: 60,
  /** Caps: the estimate stops moving ("frozen") after this long or this far (car may have left the route)… */
  maxS: 120,
  maxM: 3000,
  /** …extended in a known tunnel to its far portal + margin (at least `tunnelMinMps` average for the time cap). */
  tunnelMarginM: 300,
  tunnelMaxM: 15_000,
  tunnelMinMps: 6,
  /** Never estimate closer than this to the destination (arrival needs real GPS). */
  destinationGuardM: 60,
  /** Speed low-pass over usable fixes (s). */
  speedTauS: 2,
  /** Live traffic speed (Mapbox annotation) below this share of our speed means a jam ahead: ease toward it. */
  jamRatio: 0.7,
  priorTauS: 30,
  /** Estimated speed never above the segment's limit × this. */
  limitFactor: 1.1,
  /** After a stop inside the gap, speed ramps back toward at most this (m/s, stop-and-go). */
  stopGoMps: 8,
  accelMps2: 1.5,
  /** IMU: magnitude means over bins; quiet for `stillConfirmS` = stopped, loud for `moveConfirmS` = moving again. */
  imuBinMs: 500,
  imuStaleMs: 3000,
  stillConfirmS: 3,
  moveConfirmS: 1,
  moveHysteresis: 1.3,
  /** Starting IMU levels (m/s²), adapted while GPS is good: bins at ≥ calibMovingMps teach "moving", ≤ calibStillMps "still". */
  stillLevel: 0.08,
  movingLevel: 0.5,
  levelAlpha: 0.05,
  calibMovingMps: 5,
  calibStillMps: 0.3,
  /** Stillness detection only when the moving level is at least this many times the still level. */
  levelSeparation: 2,
  /** Distance the estimate ran on after the car really stopped (quiet IMU) is paid back after the restart, ≤ this. */
  maxDebtM: 80,
  /** Confidence: exp(−estimated distance / scale), × openRoadConfK outside a known tunnel, ≤ frozenConf once frozen. */
  confScaleM: 2500,
  openRoadConfK: 0.6,
  frozenConf: 0.15,
  /** Accuracy reported on an estimated fix: base + per metre estimated (keeps lane guess and off-route tolerant). */
  accuracyM: 50,
  accuracyPerM: 0.05,
  maxAccuracyM: 300,
  /** Integration sub-step (s). */
  stepS: 1,
  /** Recovery: wider projection window around both the GPS anchor and the estimate. */
  recoverBehindM: 200,
  recoverAheadM: 1500,
  /** Display: the first fix after an estimate blends over this long, whatever the distance (no jump). */
  recoverBlendMs: 1200,
} as const;

export type GpsLossConfig = typeof GPS_LOSS;

export interface NavPosition {
  /** The real fix, or a synthetic one on the route (`estimated: true`). Feed it to `RouteProgress.update`. */
  fix: Fix;
  source: 'gps' | 'estimated';
  /** 1 for GPS; decays with estimated distance. */
  confidence: number;
  /** Cap reached (or destination guard): the estimate holds still. */
  frozen: boolean;
  /** Along-route distance of this position, null when not on the route. */
  alongM: number | null;
  /** First GPS fix after an estimate (display blends over `recoverBlendMs`). */
  recovered: boolean;
}

/**
 * Position source for navigation: real fixes pass through; during a GPS gap `sample(now)` supplies estimated ones.
 * `now` is the wall clock (receipt time), so late or replayed fix timestamps never fake a loss.
 */
export interface NavPositionSource {
  setRoute(route: NavRoute): void;
  /** A new fix: what to use, or null when it is ignored (too coarse while estimating). */
  onFix(fix: Fix, now: number): NavPosition | null;
  /** Linear-acceleration magnitude sample (m/s²), wall-clock `t`. */
  onImu(t: number, magnitude: number): void;
  /** Estimated position when GPS is lost, else null. Call about once a second. */
  sample(now: number): NavPosition | null;
  readonly estimating: boolean;
}

/** Along-route ranges driven in a tunnel: intersection spans when parsed, else whole steps flagged `tunnel`. */
export function tunnelSpans(route: NavRoute): [number, number][] {
  if (route.tunnelsAlongM?.length) return route.tunnelsAlongM;
  const out: [number, number][] = [];
  for (const s of route.steps) {
    if (!s.structures?.includes('tunnel')) continue;
    const last = out[out.length - 1];
    if (last && s.startAlongM <= last[1] + 1) last[1] = Math.max(last[1], s.endAlongM);
    else out.push([s.startAlongM, s.endAlongM]);
  }
  return out;
}

interface Good {
  fix: Fix;
  wall: number;
  alongM: number | null;
}

interface Estimate {
  alongM: number;
  v: number;
  /** Speed at loss: the cruise reference. */
  v0: number;
  traveledM: number;
  startWall: number;
  wall: number;
  startAlongM: number;
  capM: number;
  capS: number;
  limitAlongM: number;
  tunnel: boolean;
  frozen: boolean;
  stopped: boolean;
  resumed: boolean;
  debtM: number;
  hist: { wall: number; alongM: number }[];
}

export class GpsLossEstimator implements NavPositionSource {
  private route!: NavRoute;
  private spans: [number, number][] = [];
  private total = 0;
  private good: Good | null = null;
  private speed = 0;
  private est: Estimate | null = null;
  private usableRun = 0;
  // IMU stillness (O(1) running bin, no buffers).
  private binStart = -1;
  private binSum = 0;
  private binN = 0;
  private lastBinEnd = -Infinity;
  private quietBins = 0;
  private loudBins = 0;
  private quietStart: number | null = null;
  private still = false;
  private stillLvl: number;
  private movingLvl: number;

  constructor(route: NavRoute, private readonly th: GpsLossConfig = GPS_LOSS) {
    this.stillLvl = th.stillLevel;
    this.movingLvl = th.movingLevel;
    this.setRoute(route);
  }

  get estimating(): boolean {
    return this.est !== null;
  }

  setRoute(route: NavRoute): void {
    this.route = route;
    this.spans = tunnelSpans(route);
    this.total = route.cum[route.cum.length - 1] ?? 0;
    this.est = null;
    this.usableRun = 0;
    if (this.good) this.good.alongM = this.project(this.good.fix, null, null);
  }

  onFix(fix: Fix, now: number): NavPosition | null {
    const usable = Number.isFinite(fix.accuracy) && fix.accuracy <= this.th.usableAccuracyM;
    const e = this.est;
    if (e) {
      this.usableRun = usable ? this.usableRun + 1 : 0;
      if (!(fix.accuracy <= this.th.recoverAccuracyM) && this.usableRun < this.th.recoverUsableFixes) return null;
      const lo = Math.min(e.startAlongM, e.alongM) - this.th.recoverBehindM;
      const hi = Math.max(e.startAlongM, e.alongM) + this.th.recoverAheadM;
      const alongM = this.project(fix, lo, hi) ?? this.project(fix, null, null);
      this.est = null;
      this.usableRun = 0;
      this.accept(fix, now, alongM, true);
      return { fix, source: 'gps', confidence: 1, frozen: false, alongM, recovered: true };
    }
    let alongM: number | null = null;
    if (usable) {
      const g = this.good?.alongM ?? null;
      alongM = (g !== null ? this.project(fix, g - 100, g + 1500) : null) ?? this.project(fix, null, null);
      this.accept(fix, now, alongM, false);
    }
    return { fix, source: 'gps', confidence: 1, frozen: false, alongM, recovered: false };
  }

  onImu(t: number, magnitude: number): void {
    if (!Number.isFinite(magnitude)) return;
    if (this.binStart < 0 || t < this.binStart) this.binStart = t;
    if (t - this.binStart >= this.th.imuBinMs) {
      if (this.binN > 0) this.closeBin(this.binStart, this.binSum / this.binN);
      this.binStart = t;
      this.binSum = 0;
      this.binN = 0;
    }
    this.binSum += magnitude;
    this.binN++;
  }

  sample(now: number): NavPosition | null {
    if (!this.est && !this.begin(now)) return null;
    const e = this.est!;
    this.advance(e, now);
    return this.position(e, now);
  }

  private begin(now: number): boolean {
    const g = this.good;
    if (!g || g.alongM === null) return false;
    const tunnel = this.tunnelAhead(g.alongM);
    const lossS = tunnel ? this.th.lossAfterTunnelS : this.th.lossAfterS;
    if (now - g.wall < lossS * 1000) return false;
    const imuMoving = tunnel !== null && this.imuMoving(now);
    if (this.speed < this.th.minSpeedMps && !imuMoving) return false;
    let capM: number = this.th.maxM;
    let capS: number = this.th.maxS;
    if (tunnel) {
      capM = Math.min(this.th.tunnelMaxM, Math.max(capM, tunnel[1] - g.alongM + this.th.tunnelMarginM));
      capS = Math.max(capS, capM / this.th.tunnelMinMps);
    }
    const fromStop = this.speed < this.th.minSpeedMps;
    this.est = {
      alongM: g.alongM,
      v: fromStop ? 0 : this.speed,
      v0: fromStop ? this.th.stopGoMps : this.speed,
      traveledM: 0,
      startWall: g.wall,
      wall: g.wall,
      startAlongM: g.alongM,
      capM,
      capS,
      limitAlongM: Math.max(g.alongM, this.total - this.th.destinationGuardM),
      tunnel: tunnel !== null,
      frozen: false,
      stopped: false,
      resumed: fromStop,
      debtM: 0,
      hist: [{ wall: g.wall, alongM: g.alongM }],
    };
    this.usableRun = 0;
    return true;
  }

  private advance(e: Estimate, now: number): void {
    while (!e.frozen && now - e.wall > 1) {
      const h = Math.min(this.th.stepS, (now - e.wall) / 1000);
      const still = this.still && now - this.lastBinEnd < this.th.imuStaleMs;
      if (still) {
        if (!e.stopped) {
          e.stopped = true;
          // The car stopped when the IMU went quiet; what the estimate ran since then is paid back after the restart.
          const at = this.quietStart === null ? e.alongM : this.alongAt(e, this.quietStart);
          e.debtM = Math.min(this.th.maxDebtM, Math.max(0, e.alongM - at));
        }
        // Confirmed quiet means the car has already been standing for `stillConfirmS`.
        e.v = 0;
      } else {
        if (e.stopped) {
          e.stopped = false;
          e.resumed = true;
        }
        const target = this.target(e);
        e.v = e.v < target ? Math.min(target, e.v + this.th.accelMps2 * h) : target + (e.v - target) * Math.exp(-h / this.th.priorTauS);
      }
      let d = e.v * h;
      if (e.debtM > 0 && d > 0 && !e.stopped) {
        const pay = Math.min(e.debtM, d / 2);
        e.debtM -= pay;
        d -= pay;
      }
      d = Math.max(0, Math.min(d, e.limitAlongM - e.alongM, e.capM - e.traveledM));
      e.alongM += d;
      e.traveledM += d;
      e.wall += h * 1000;
      if (e.traveledM >= e.capM || (e.wall - e.startWall) / 1000 >= e.capS || e.alongM >= e.limitAlongM) {
        e.frozen = true;
        e.v = 0;
      }
    }
    e.hist.push({ wall: e.wall, alongM: e.alongM });
    if (e.hist.length > 12) e.hist.shift();
  }

  private target(e: Estimate): number {
    let base = e.resumed ? Math.min(e.v0, this.th.stopGoMps) : e.v0;
    const seg = this.segmentAt(e.alongM);
    const live = this.route.segSpeedKph?.[seg];
    if (typeof live === 'number' && live / 3.6 < this.th.jamRatio * base) base = live / 3.6;
    const lim = this.route.maxspeedKph[seg];
    if (typeof lim === 'number' && lim > 0) base = Math.min(base, (lim / 3.6) * this.th.limitFactor);
    return base;
  }

  private alongAt(e: Estimate, wall: number): number {
    const h = e.hist;
    if (wall <= h[0]!.wall) return h[0]!.alongM;
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1]!;
      const b = h[i]!;
      if (wall >= a.wall) return b.wall === a.wall ? b.alongM : a.alongM + ((b.alongM - a.alongM) * (Math.min(wall, b.wall) - a.wall)) / (b.wall - a.wall);
    }
    return h[h.length - 1]!.alongM;
  }

  private position(e: Estimate, now: number): NavPosition {
    const g = this.good!;
    const r = this.route;
    const p = pointAlong(r.geometry, r.cum, e.alongM);
    const ahead = pointAlong(r.geometry, r.cum, Math.min(this.total, e.alongM + 10));
    const heading = haversineM(p, ahead) > 0.5 ? bearingDeg(p, ahead) : g.fix.heading;
    let confidence = Math.exp(-e.traveledM / this.th.confScaleM) * (e.tunnel ? 1 : this.th.openRoadConfK);
    if (e.frozen) confidence = Math.min(confidence, this.th.frozenConf);
    const wall = e.frozen ? Math.max(e.wall, now) : e.wall;
    const fix: Fix = {
      t: g.fix.t + (wall - g.wall),
      lat: p.lat,
      lng: p.lng,
      speed: e.frozen ? 0 : e.v,
      heading,
      accuracy: Math.min(this.th.maxAccuracyM, this.th.accuracyM + e.traveledM * this.th.accuracyPerM),
      estimated: true,
    };
    return { fix, source: 'estimated', confidence, frozen: e.frozen, alongM: e.alongM, recovered: false };
  }

  private accept(fix: Fix, now: number, alongM: number | null, reset: boolean): void {
    const prev = this.good;
    const dt = prev ? (now - prev.wall) / 1000 : 0;
    let v = fix.speed;
    if ((v === null || !Number.isFinite(v)) && prev && dt > 0) v = haversineM(prev.fix, fix) / dt;
    v = Math.max(0, v ?? 0);
    if (!prev || reset || dt <= 0 || dt > 10) this.speed = v;
    else this.speed += (v - this.speed) * (1 - Math.exp(-dt / this.th.speedTauS));
    this.good = { fix, wall: now, alongM };
  }

  /** Along-route distance of a fix when it lies on the route (and heads along it when moving), else null. */
  private project(fix: Fix, lo: number | null, hi: number | null): number | null {
    const r = this.route;
    if (r.geometry.length < 2) return null;
    const from = lo === null ? 0 : this.segmentAt(lo);
    const to = hi === null ? r.geometry.length - 1 : this.segmentAt(hi) + 1;
    const pr = projectOnPolyline(fix, r.geometry, r.cum, from, to);
    if (pr.distanceM > this.th.onRouteM) return null;
    if (fix.heading !== null && (fix.speed ?? 0) > 2) {
      const a = r.geometry[pr.segmentIndex]!;
      const b = r.geometry[pr.segmentIndex + 1] ?? a;
      if (haversineM(a, b) > 0.5 && Math.abs(angleDiffDeg(bearingDeg(a, b), fix.heading)) > this.th.headingMatchDeg) return null;
    }
    return pr.alongM;
  }

  /** Tunnel span containing `alongM` or starting within `armBeforeTunnelM` ahead of it. */
  private tunnelAhead(alongM: number): [number, number] | null {
    for (const s of this.spans) if (alongM >= s[0] - this.th.armBeforeTunnelM && alongM <= s[1]) return s;
    return null;
  }

  private segmentAt(a: number): number {
    const cum = this.route.cum;
    if (a <= 0) return 0;
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid]! <= a) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  private imuMoving(now: number): boolean {
    return !this.still && this.loudBins * this.th.imuBinMs >= this.th.moveConfirmS * 1000 && now - this.lastBinEnd < this.th.imuStaleMs;
  }

  private closeBin(start: number, mean: number): void {
    this.lastBinEnd = start + this.th.imuBinMs;
    const g = this.good;
    if (!this.est && g && start - g.wall < 2000) {
      if (this.speed >= this.th.calibMovingMps) this.movingLvl += (mean - this.movingLvl) * this.th.levelAlpha;
      else if (this.speed <= this.th.calibStillMps) this.stillLvl += (mean - this.stillLvl) * this.th.levelAlpha;
    }
    if (this.movingLvl < this.stillLvl * this.th.levelSeparation) {
      // Phone mount too damped / too noisy to tell: never claim "stopped".
      this.still = false;
      this.quietBins = 0;
      this.loudBins = 0;
      return;
    }
    const thr = Math.sqrt(this.stillLvl * this.movingLvl);
    if (mean < thr) {
      if (this.quietBins === 0) this.quietStart = start;
      this.quietBins++;
      this.loudBins = 0;
      if (this.quietBins * this.th.imuBinMs >= this.th.stillConfirmS * 1000) this.still = true;
    } else if (mean > thr * this.th.moveHysteresis) {
      this.loudBins++;
      this.quietBins = 0;
      if (this.loudBins * this.th.imuBinMs >= this.th.moveConfirmS * 1000) this.still = false;
    } else {
      this.quietBins = 0;
      this.loudBins = 0;
    }
  }
}
