import { angleDiffDeg, bearingDeg, destination, EARTH_RADIUS_M, haversineM, normalizeDeg, pointAlong, projectOnPolyline, toLocalXY, type LatLng } from './geo';

/**
 * Dead reckoning + correction blending for map markers and the follow camera. GPS (and presence) arrives at
 * 1 Hz or slower; between fixes the pose is predicted from speed, acceleration, course and turn rate (or along the
 * route polyline when navigating), capped in time. A new fix never snaps: the error between the shown pose and the
 * new prediction is blended out over `blendMs`.
 */
export interface MotionConfig {
  /** Stop extrapolating this long after the last fix. */
  maxExtrapolateMs: number;
  /** Below this speed (m/s) the pose holds the fix. */
  minSpeedMps: number;
  /** Correction blend duration. */
  blendMs: number;
  /** Turn rate clamp (deg/s) and acceleration clamp (m/s²) used by the predictor. */
  maxTurnDegPerS: number;
  maxAccelMps2: number;
  /** Fixes further than this from the route are not map-matched. */
  routeSnapM: number;
  /** A correction larger than this (teleport, first fix after a gap) snaps instead of blending. */
  snapAboveM: number;
  /** Turn rate and acceleration are estimated from two fixes at most this far apart. */
  rateWindowMs?: number;
  /**
   * > 0: turn rate and acceleration fade out with this time constant (s) while predicting, since a turn or a braking
   * ends; needed when predicting many seconds ahead. 0 / absent: constant (short horizons).
   */
  rateDecayS?: number;
}

export const SELF_MOTION: MotionConfig = { maxExtrapolateMs: 1500, minSpeedMps: 1, blendMs: 450, maxTurnDegPerS: 35, maxAccelMps2: 4, routeSnapM: 30, snapAboveM: 150 };
/**
 * Friends report every 4-5 s and each presence is already ~3-5 s old on arrival, so the prediction must span ~10 s
 * (it stopped at 6 s: the car froze between updates). Their updates are > 3 s apart, so the turn rate and acceleration
 * use a wider window (they were always 0: straight lines cut every corner), fading out as turns and braking end.
 */
export const FRIEND_MOTION: MotionConfig = {
  ...SELF_MOTION,
  maxExtrapolateMs: 12_000,
  blendMs: 900,
  snapAboveM: 400,
  maxTurnDegPerS: 25,
  maxAccelMps2: 3,
  rateWindowMs: 12_000,
  rateDecayS: 2,
};

export interface MotionFix {
  t: number;
  lat: number;
  lng: number;
  /** m/s */
  speed: number | null;
  /** Course over ground, degrees. */
  heading: number | null;
}

export interface Pose extends LatLng {
  /** Degrees, or null when never known. */
  heading: number | null;
}

/** A route to map-match onto: geometry + cumulative distances (NavRoute has both). */
export interface MotionTrack {
  geometry: LatLng[];
  cum: number[];
}

interface State {
  fix: MotionFix;
  speed: number;
  accel: number;
  heading: number | null;
  turnRate: number;
  /** Along-route distance of the fix when matched to the track. */
  alongM: number | null;
}

const RAD = Math.PI / 180;
/** Track-match search window around the previous match (segments behind / ahead), before a full scan. */
const MATCH_BACK_SEGS = 20;
const MATCH_AHEAD_SEGS = 200;
const CTRV_STEP_S = 0.25;
/** Speed derived from two positions (none reported) is capped here: 250 km/h. */
const MAX_DERIVED_SPEED_MPS = 70;

function shift(p: LatLng, dx: number, dy: number): LatLng {
  return { lat: p.lat + dy / EARTH_RADIUS_M / RAD, lng: p.lng + dx / (EARTH_RADIUS_M * Math.cos(p.lat * RAD)) / RAD };
}

const easeOut = (k: number) => 1 - (1 - k) ** 3;

/** Predicted pose `atMs` from a state (pure). */
function predictState(s: State, atMs: number, cfg: MotionConfig, track: MotionTrack | null): Pose {
  const dtS = Math.min(Math.max(0, atMs - s.fix.t), cfg.maxExtrapolateMs) / 1000;
  const here = { lat: s.fix.lat, lng: s.fix.lng };
  const matched = track !== null && s.alongM !== null;
  if (dtS === 0 || s.speed < cfg.minSpeedMps || (s.heading === null && !matched)) return { ...here, heading: s.heading };
  if (cfg.rateDecayS && !matched) return predictDecaying(s, here, dtS, cfg.rateDecayS);
  // Distance with clamped acceleration, never backwards (a car braking to a stop stays stopped).
  const tStop = s.accel < 0 ? -s.speed / s.accel : Infinity;
  const tt = Math.min(dtS, tStop);
  const dist = Math.max(0, s.speed * tt + 0.5 * s.accel * tt * tt);
  if (matched) {
    const a = s.alongM! + dist;
    const p = pointAlong(track.geometry, track.cum, a);
    const ahead = pointAlong(track.geometry, track.cum, a + 5);
    const hdg = haversineM(p, ahead) > 0.5 ? bearingDeg(p, ahead) : s.heading;
    return { ...p, heading: hdg };
  }
  // Straight-line fast path avoids per-step spherical trig when not turning.
  if (Math.abs(s.turnRate) < 1e-4) {
    const p = dist > 1e-6 ? destination(here, s.heading!, dist) : here;
    return { ...p, heading: s.heading! };
  }
  // Constant turn rate and velocity, integrated in short steps.
  let p: LatLng = here;
  let h = s.heading!;
  let left = dist;
  const stepM = Math.max(0.5, (dist / Math.max(tt, 1e-3)) * CTRV_STEP_S);
  while (left > 1e-6) {
    const d = Math.min(stepM, left);
    const dtStep = d / Math.max(s.speed, 1e-3);
    h = normalizeDeg(h + s.turnRate * dtStep * 0.5);
    p = destination(p, h, d);
    h = normalizeDeg(h + s.turnRate * dtStep * 0.5);
    left -= d;
  }
  return { ...p, heading: h };
}

/**
 * Long-horizon prediction (friends): turn rate and acceleration fade as e^(-t/τ), so a car mid-turn finishes about
 * τ·rate degrees more and then drives straight, and a braking car slows toward a stop without reversing.
 */
function predictDecaying(s: State, here: LatLng, dtS: number, tauS: number): Pose {
  let p = here;
  let h = s.heading!;
  let v = s.speed;
  let t = 0;
  while (t < dtS - 1e-6) {
    const dt = Math.min(CTRV_STEP_S, dtS - t);
    const fade = Math.exp(-(t + dt / 2) / tauS);
    const vNext = Math.max(0, v + s.accel * fade * dt);
    const d = ((v + vNext) / 2) * dt;
    h = normalizeDeg(h + s.turnRate * fade * dt * 0.5);
    if (d > 1e-6) p = destination(p, h, d);
    h = normalizeDeg(h + s.turnRate * fade * dt * 0.5);
    v = vNext;
    t += dt;
    if (v === 0) break;
  }
  return { ...p, heading: h };
}

/**
 * One moving thing (self or a friend). `push` a fix, `sample` any time. Not tied to a clock: callers pass `now`.
 */
export class MotionSmoother {
  private s: State | null = null;
  private track: MotionTrack | null = null;
  /** Correction still being blended out: local offset (m) and heading offset (deg), started at `blendAt`. */
  private off = { dx: 0, dy: 0, dh: 0 };
  private blendAt = 0;
  private blendMs: number;
  /** Segment of the last track match: the next fix is first searched near it (no full-route scan per fix). */
  private seg = -1;

  constructor(private readonly cfg: MotionConfig = SELF_MOTION) {
    this.blendMs = cfg.blendMs;
  }

  /** Route to map-match onto while navigating (null to stop). */
  setTrack(track: MotionTrack | null): void {
    if (track === this.track) return;
    this.track = track && track.geometry.length >= 2 ? track : null;
    this.seg = -1;
    if (this.s) this.s.alongM = this.match(this.s.fix);
  }

  get last(): MotionFix | null {
    return this.s?.fix ?? null;
  }

  private match(f: MotionFix): number | null {
    if (!this.track) return null;
    const { geometry, cum } = this.track;
    let pr = this.seg >= 0 ? projectOnPolyline(f, geometry, cum, this.seg - MATCH_BACK_SEGS, this.seg + MATCH_AHEAD_SEGS) : null;
    if (!pr || pr.distanceM > this.cfg.routeSnapM) pr = projectOnPolyline(f, geometry, cum);
    if (pr.distanceM > this.cfg.routeSnapM) {
      this.seg = -1;
      return null;
    }
    this.seg = pr.segmentIndex;
    // A reported course must agree with the route direction (no matching onto the opposite carriageway of a loop).
    if (f.heading !== null) {
      const ahead = pointAlong(this.track.geometry, this.track.cum, pr.alongM + 5);
      if (haversineM(pr.point, ahead) > 0.5 && Math.abs(angleDiffDeg(f.heading, bearingDeg(pr.point, ahead))) > 60) return null;
    }
    return pr.alongM;
  }

  /**
   * `recoverMs`: first GPS fix after a GPS-loss estimate (D94). It is taken even when its time is not newer than the
   * last estimated fix, and the correction is always blended over this long, never snapped.
   */
  push(f: MotionFix, now = f.t, recoverMs?: number): void {
    if (this.s && f.t <= this.s.fix.t && recoverMs === undefined) return;
    const shown = this.s ? this.sample(now) : null;
    const old = this.s;
    let heading = f.heading;
    let speed = f.speed;
    if (old) {
      const dt = (f.t - old.fix.t) / 1000;
      const moved = haversineM(old.fix, f);
      if (heading === null && moved > 2) heading = bearingDeg(old.fix, f);
      // Derived only over a real interval (a relay batch can deliver two updates ms apart), and capped at a car's pace.
      if (speed === null && dt >= 1) speed = Math.min(moved / dt, MAX_DERIVED_SPEED_MPS);
      if (speed === null) speed = old.speed;
      if (heading === null) heading = old.heading;
    }
    const v = speed ?? 0;
    let accel = 0;
    let turnRate = 0;
    if (old && f.t > old.fix.t && f.t - old.fix.t <= (this.cfg.rateWindowMs ?? 3000)) {
      const dt = (f.t - old.fix.t) / 1000;
      accel = Math.max(-this.cfg.maxAccelMps2, Math.min(this.cfg.maxAccelMps2, (v - old.speed) / dt));
      if (heading !== null && old.heading !== null && v > 2 && old.speed > 2) {
        turnRate = Math.max(-this.cfg.maxTurnDegPerS, Math.min(this.cfg.maxTurnDegPerS, angleDiffDeg(old.heading, heading) / dt));
      }
    }
    this.s = { fix: f, speed: v, accel, heading, turnRate, alongM: null };
    // Only a reported course gates matching: one derived from two fixes cuts corners.
    this.s.alongM = this.match(f);
    if (!shown) return;
    const next = predictState(this.s, now, this.cfg, this.track);
    const o = toLocalXY(next, shown);
    if (recoverMs === undefined && Math.hypot(o.x, o.y) > this.cfg.snapAboveM) {
      this.off = { dx: 0, dy: 0, dh: 0 };
      return;
    }
    const dh = shown.heading !== null && next.heading !== null ? angleDiffDeg(next.heading, shown.heading) : 0;
    this.off = { dx: o.x, dy: o.y, dh };
    this.blendAt = now;
    this.blendMs = recoverMs ?? this.cfg.blendMs;
  }

  /** Pure prediction from the last fix (no blending): what the next fix is compared against. */
  predict(atMs: number): Pose | null {
    return this.s ? predictState(this.s, atMs, this.cfg, this.track) : null;
  }

  /** Shown pose at `now`: prediction plus the remaining correction offset. */
  sample(now: number): Pose | null {
    if (!this.s) return null;
    const p = predictState(this.s, now, this.cfg, this.track);
    const k = this.blendMs > 0 ? Math.min(1, Math.max(0, (now - this.blendAt) / this.blendMs)) : 1;
    if (k >= 1) return p;
    const r = 1 - easeOut(k);
    const q = shift(p, this.off.dx * r, this.off.dy * r);
    return { ...q, heading: p.heading === null ? null : normalizeDeg(p.heading + this.off.dh * r) };
  }

  /** True while the shown pose still changes (extrapolating or blending): callers tick only then. */
  animating(now: number): boolean {
    if (!this.s) return false;
    const blending = now - this.blendAt < this.blendMs && (this.off.dx !== 0 || this.off.dy !== 0 || this.off.dh !== 0);
    const extrapolating = this.s.speed >= this.cfg.minSpeedMps && (this.s.heading !== null || this.s.alongM !== null) && now - this.s.fix.t < this.cfg.maxExtrapolateMs;
    return blending || extrapolating;
  }
}

/** Compass smoothing and course/compass selection for heading-up maps. */
export const COMPASS = {
  /** Low-pass time constant. */
  tauMs: 300,
  /** Emit at most this often, and only when the smoothed value moved at least `minStepDeg`. */
  minIntervalMs: 100,
  minStepDeg: 2,
  /** Course is followed above `onMps` and until speed drops below `offMps` (hysteresis); slower holds it. */
  onMps: 3,
  offMps: 1.5,
} as const;

/** Shortest-angle exponential low-pass over compass readings, throttled. */
export class CompassFilter {
  private v: number | null = null;
  private t = 0;
  private emitted: number | null = null;
  private emittedAt = -Infinity;

  /** Feeds a reading; returns the smoothed heading when it should be published, else null. */
  push(deg: number, t: number): number | null {
    if (this.v === null) this.v = normalizeDeg(deg);
    else {
      const a = 1 - Math.exp(-Math.max(0, t - this.t) / COMPASS.tauMs);
      this.v = normalizeDeg(this.v + angleDiffDeg(this.v, deg) * a);
    }
    this.t = t;
    if (t - this.emittedAt < COMPASS.minIntervalMs) return null;
    if (this.emitted !== null && Math.abs(angleDiffDeg(this.emitted, this.v)) < COMPASS.minStepDeg) return null;
    this.emitted = this.v;
    this.emittedAt = t;
    return this.v;
  }

  get value(): number | null {
    return this.v;
  }
}

/** Heading-up bearing filter tunables (BearingSelector). */
export const HEADING = {
  /** A course jump larger than this is treated as noise until it persists for `jumpConfirmMs`. */
  jumpDeg: 100,
  jumpConfirmMs: 1500,
  /** Readings of a pending jump must stay within this of each other to count as persistent. */
  jumpAgreeDeg: 35,
  /** Course is ignored when the fix's position accuracy (m) is worse than this. */
  maxAccuracyM: 30,
  /** Output smoothing time constant and turn-rate cap. */
  tauMs: 350,
  maxRateDegPerS: 90,
  /** While settled, target changes below this are ignored (no micro-rotation from noise). */
  deadbandDeg: 3,
  /** Longest time step one update may integrate (a tick after an idle gap must not snap the map round). */
  maxStepMs: 250,
} as const;

/**
 * Map bearing for heading-up follow. Moving: GPS course / route bearing only (the compass is unreliable in a car).
 * Slow or stopped: holds the last good course; the compass is used only before any course was known (e.g. on foot
 * at start-up). Course values with poor accuracy are dropped, jumps beyond `HEADING.jumpDeg` must persist before they
 * are followed (no 180° flips from noise), and the output turns along the shortest arc, smoothed and rate-limited.
 */
export class BearingSelector {
  private src: 'compass' | 'course' | 'hold' = 'compass';
  private out: number | null = null;
  private target: number | null = null;
  private at = 0;
  private settling = false;
  /** Last accepted course. */
  private good: number | null = null;
  private pending: { deg: number; since: number } | null = null;

  get source(): 'compass' | 'course' | 'hold' {
    return this.src;
  }

  bearing(speed: number | null, course: number | null, compass: number | null, now: number, accuracyM: number | null = null): number | null {
    const v = speed ?? 0;
    const usable = course !== null && Number.isFinite(course) && (accuracyM === null || accuracyM <= HEADING.maxAccuracyM);
    const moving = this.src === 'course' ? v >= COMPASS.offMps : v > COMPASS.onMps;
    if (moving && (usable || this.src === 'course')) {
      this.src = 'course';
      if (usable) this.acceptCourse(normalizeDeg(course!), now);
    } else {
      this.src = this.good !== null ? 'hold' : 'compass';
      this.pending = null;
    }
    const want = this.src === 'compass' ? compass : this.good;
    if (want !== null && Number.isFinite(want)) this.target = normalizeDeg(want);
    return this.step(now);
  }

  private acceptCourse(c: number, now: number): void {
    const ref = this.good ?? this.out;
    if (ref === null || Math.abs(angleDiffDeg(ref, c)) <= HEADING.jumpDeg) {
      this.good = c;
      this.pending = null;
      return;
    }
    if (!this.pending || Math.abs(angleDiffDeg(this.pending.deg, c)) > HEADING.jumpAgreeDeg) {
      this.pending = { deg: c, since: now };
      return;
    }
    this.pending.deg = c;
    if (now - this.pending.since >= HEADING.jumpConfirmMs) {
      this.good = c;
      this.pending = null;
    }
  }

  private step(now: number): number | null {
    // dt is capped: after an idle gap (settled in the deadband, or the ticker paused) the turn still animates.
    const dt = Math.min(HEADING.maxStepMs, Math.max(0, now - this.at));
    this.at = now;
    if (this.target === null) return this.out;
    if (this.out === null) {
      this.out = this.target;
      return this.out;
    }
    const d = angleDiffDeg(this.out, this.target);
    if (!this.settling && Math.abs(d) < HEADING.deadbandDeg) return this.out;
    const cap = (HEADING.maxRateDegPerS * dt) / 1000;
    const move = Math.max(-cap, Math.min(cap, d * (1 - Math.exp(-dt / HEADING.tauMs))));
    this.out = Math.abs(d - move) < 0.1 ? this.target : normalizeDeg(this.out + move);
    this.settling = this.out !== this.target;
    return this.out;
  }

  /** True while the output is still turning toward its target (callers keep ticking). */
  blending(_now: number): boolean {
    return this.settling;
  }
}

/**
 * When to send a live position: the receiver dead-reckons with FRIEND_MOTION, so the sender runs the same predictor
 * on what it already sent and transmits only when that prediction drifts from the real fix (turns, braking, starts),
 * or a heartbeat is due. Straight cruising sends at the heartbeat; turns at up to 1 / minGapMs.
 */
export interface LiveSendConfig {
  minGapMs: number;
  errM: number;
  errDeg: number;
  /** Heading drift is checked only at or above this speed (m/s). */
  headingMinMps: number;
  heartbeatMovingMs: number;
  heartbeatStillMs: number;
}

export class DeadReckonGate {
  private shadow = new MotionSmoother(FRIEND_MOTION);
  private lastAt = -Infinity;

  constructor(private readonly cfg: LiveSendConfig) {}

  due(f: MotionFix, now: number): boolean {
    const gap = now - this.lastAt;
    if (gap < this.cfg.minGapMs) return false;
    const moving = (f.speed ?? 0) >= FRIEND_MOTION.minSpeedMps;
    if (gap >= (moving ? this.cfg.heartbeatMovingMs : this.cfg.heartbeatStillMs)) return true;
    const shown = this.shadow.sample(f.t);
    if (!shown) return true;
    if (haversineM(shown, f) > this.cfg.errM) return true;
    // GPS course is noise below a walking-to-cycling pace: compare headings only above headingMinMps.
    return (f.speed ?? 0) >= this.cfg.headingMinMps && f.heading !== null && shown.heading !== null && Math.abs(angleDiffDeg(shown.heading, f.heading)) > this.cfg.errDeg;
  }

  sent(f: MotionFix, now: number): void {
    this.lastAt = now;
    this.shadow.push(f, f.t);
  }

  reset(): void {
    this.shadow = new MotionSmoother(FRIEND_MOTION);
    this.lastAt = -Infinity;
  }
}
