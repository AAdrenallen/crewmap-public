import { angleDiffDeg, bearingDeg, haversineM, pointAlong, projectOnPolyline, slicePolyline, type LatLng } from '../geo';
import { t } from '../i18n';
import { LANE_LIMITS, LANE_POSITION, laneStrip } from './lanes';
import { estimateLane, LateralSmoother, signedOffsetM, type CurrentLane } from './lanePosition';
import { stripDividers, type ApproachMarkings, type LaneDivider } from './laneMarkings';
import type { Banner, Lane, NavRoute, NavStep } from './route';

export const NAV_THRESHOLDS = {
  /** Off-route when the perpendicular distance exceeds max(this, offRouteAccuracyK × accuracy)… */
  offRouteM: 30,
  offRouteAccuracyK: 1.5,
  /** …for at least this many consecutive fixes spanning this long… */
  offRouteFixes: 3,
  offRouteS: 2,
  /** …and heading differs from the route by more than this (when moving). A heading-matched fix only counts beyond
   * offRouteFarK × tolerance, so a parallel road close by is not a false positive. */
  offRouteHeadingDeg: 60,
  offRouteFarK: 2,
  /** Minimum time between reroute requests (spam throttle). */
  rerouteBackoffS: 10,
  /** After a failed reroute request: retry after this, doubling per failure up to the max. */
  rerouteRetryS: 2,
  rerouteRetryMaxS: 30,
  /** Projection search window ahead of the last snapped position. */
  searchAheadM: 1500,
  searchBehindM: 100,
  /** Arrived within this distance of the destination. */
  arriveM: 30,
  /** End navigation at once within this radius when stopped / slow (below arriveStopKph)… */
  arriveStopM: 20,
  arriveStopKph: 8,
  /** …or after staying within arriveNearM below driving speed for arriveDwellS without interruption. */
  arriveNearM: 50,
  arriveDriveKph: 15,
  arriveDwellS: 120,
  /** Once arrived: also end when driving on beyond arriveLeaveM (parked elsewhere), or arriveMaxS after arrival. */
  arriveLeaveM: 150,
  arriveMaxS: 600,
  /** F11: the following maneuver is emphasised when it is this close (≈150 m + tolerance) after the next one… */
  closeTurnM: 160,
  /** …or this close in time. */
  closeTurnS: 15,
  /** Highlight the upcoming ramp when it starts within this distance. */
  rampHighlightM: 2000,
} as const;

export interface ManeuverView {
  step: NavStep;
  /** Distance from the current position to this maneuver. */
  distanceM: number;
  banner: Banner | null;
  lanes: Lane[] | null;
  /** One divider per gap between `lanes` from OSM `change:lanes` (next maneuver only); absent → plain dashed look. */
  dividers?: LaneDivider[] | null;
  /** Approximate lane we are in (next maneuver only, close to it, good GPS). */
  currentLane?: CurrentLane | null;
}

export interface FollowingView extends ManeuverView {
  /** Distance between the next maneuver and this one. */
  gapM: number;
  gapS: number;
  /** F11: true when the two maneuvers are close together (size/colour/voice "then…"). */
  emphasized: boolean;
}

export interface ProgressState {
  alongM: number;
  snapped: LatLng;
  distanceFromRouteM: number;
  stepIndex: number;
  next: ManeuverView | null;
  following: FollowingView | null;
  remainingM: number;
  remainingS: number;
  /** Epoch ms. */
  eta: number;
  limitKph: number | null;
  offRoute: boolean;
  shouldReroute: boolean;
  arrived: boolean;
  /** True on exactly one update: the one where `arrived` first became true. */
  arrivedNow: boolean;
  /** Arrival is certain (stopped at the destination, or dwelling near it): end navigation. */
  finished: boolean;
  /** Announcements that became due on this update, in order. */
  speak: string[];
  /** Upcoming ramp geometry (and its distance) to highlight on the map, if within range. */
  upcomingRamp: { line: LatLng[]; distanceM: number } | null;
  /** GPS lost (tunnel): the position is estimated along the route (D94). Absent on GPS fixes. */
  estimate?: { fix: Fix; confidence: number; frozen: boolean };
  /** Fix time of the first GPS fix after an estimate (the map blends to it instead of jumping). */
  recoveredT?: number;
}

export interface Fix {
  t: number;
  lat: number;
  lng: number;
  speed: number | null;
  heading: number | null;
  accuracy: number;
  /** Dead-reckoned along the route (D94): never arrives, goes off-route or guesses a lane. */
  estimated?: boolean;
}

/**
 * Tracks progress along a route: snaps fixes, picks the next and following maneuvers (F11), decides when to speak
 * voice instructions, detects off-route with hysteresis, and exposes the current speed limit and ETA.
 */
export class RouteProgress {
  private lastAlong = 0;
  private offSince: number | null = null;
  private offCount = 0;
  private nextRerouteAt = -Infinity;
  private rerouteFailures = 0;
  private readonly spoken = new Set<string>();
  private arrived = false;
  private arrivedAt: number | null = null;
  private nearSince: number | null = null;
  private markings: ReadonlyMap<number, ApproachMarkings> = new Map();
  private readonly lateral = new LateralSmoother();
  /** Along of the last GPS fix before an estimate began; the first GPS fix after it searches around both. */
  private estAnchor: number | null = null;
  private readonly stepCumDurAfter: number[];
  private readonly rampSteps: NavStep[];
  private cachedRamp: { index: number; line: LatLng[] } | null = null;
  private cachedNextLanes: { key: string; lanes: Lane[] | null; dividers: LaneDivider[] | null } | null = null;
  private cachedFollowLanes: { key: string; lanes: Lane[] | null } | null = null;

  constructor(
    readonly route: NavRoute,
    private readonly th: typeof NAV_THRESHOLDS = NAV_THRESHOLDS,
  ) {
    const steps = route.steps;
    const after = new Array<number>(steps.length);
    let acc = 0;
    for (let i = steps.length - 1; i >= 0; i--) {
      after[i] = acc;
      acc += steps[i]!.durationS;
    }
    this.stepCumDurAfter = after;
    this.rampSteps = steps.filter((s) => s.isRamp);
  }

  /** OSM lane tags matched to the approach of each lane maneuver (step index → tags), once the phone has them. */
  setLaneMarkings(m: ReadonlyMap<number, ApproachMarkings>): void {
    this.markings = m;
  }

  /** Call when a reroute request is sent (or a new route was just applied), to start the throttle window. */
  markRerouted(t: number): void {
    this.nextRerouteAt = Math.max(this.nextRerouteAt, t + this.th.rerouteBackoffS * 1000);
  }

  /** Call when a reroute request failed: the next attempt is allowed after an exponential backoff. */
  markRerouteFailed(t: number): void {
    this.rerouteFailures++;
    const s = Math.min(this.th.rerouteRetryMaxS, this.th.rerouteRetryS * 2 ** (this.rerouteFailures - 1));
    this.nextRerouteAt = t + s * 1000;
  }

  update(fix: Fix): ProgressState {
    const r = this.route;
    const est = fix.estimated === true;
    if (est) this.estAnchor ??= this.lastAlong;
    // First GPS fix after an estimate that over- or undershot: search around both, so it is not read as off route.
    const lo = !est && this.estAnchor !== null ? Math.min(this.estAnchor, this.lastAlong) : this.lastAlong;
    const hi = !est && this.estAnchor !== null ? Math.max(this.estAnchor, this.lastAlong) : this.lastAlong;
    const recovering = !est && this.estAnchor !== null;
    const beforeRecovery = this.lastAlong;
    if (!est) this.estAnchor = null;
    const fromIdx = this.segmentIndexAt(lo - this.th.searchBehindM);
    const toIdx = this.segmentIndexAt(hi + this.th.searchAheadM) + 1;
    const proj = projectOnPolyline(fix, r.geometry, r.cum, fromIdx, toIdx);
    // Never move backwards more than GPS noise allows.
    const alongM = proj.alongM < this.lastAlong - 30 ? proj.alongM : Math.max(proj.alongM, this.lastAlong - 5);

    // Off-route hysteresis.
    const tol = Math.max(this.th.offRouteM, fix.accuracy * this.th.offRouteAccuracyK);
    let headingOff = true;
    if (fix.heading !== null && (fix.speed ?? 0) > 2) {
      const segStart = r.geometry[proj.segmentIndex]!;
      const segEnd = r.geometry[proj.segmentIndex + 1] ?? segStart;
      headingOff = Math.abs(angleDiffDeg(bearingDeg(segStart, segEnd), fix.heading)) > this.th.offRouteHeadingDeg;
    }
    const far = !est && proj.distanceM > tol;
    if (far && (headingOff || proj.distanceM > tol * this.th.offRouteFarK)) {
      this.offSince ??= fix.t;
      this.offCount++;
    } else {
      this.offSince = null;
      this.offCount = 0;
      this.rerouteFailures = 0;
    }
    const offRoute = this.offSince !== null && this.offCount >= this.th.offRouteFixes && (fix.t - this.offSince) / 1000 >= this.th.offRouteS;
    const shouldReroute = offRoute && !this.arrived && fix.t >= this.nextRerouteAt;

    if (!offRoute) this.lastAlong = Math.max(0, alongM);
    const a = this.lastAlong;
    // GPS back behind an estimate that ran ahead (car stopped unseen): lines it passed are said again when really due.
    if (recovering && a < beforeRecovery - 30) this.rearmVoiceAfter(a);

    const stepIndex = this.stepIndexAt(a);
    const total = r.cum[r.cum.length - 1] ?? 0;
    const remainingM = Math.max(0, total - a);
    const remainingS = this.remainingDuration(a);
    const destination = r.geometry[r.geometry.length - 1]!;
    const toDestM = haversineM(fix, destination);
    // Straight-line / stopped / dwell rules only near the route's end, or when the snap is not trustworthy (away from
    // the searched part of the route, `a` frozen): a route that passes close to its destination earlier (loop, divided
    // road, cul-de-sac) must not arrive or end mid-trip.
    const nearEnd = far || offRoute || remainingM <= this.th.arriveLeaveM;
    const arrivedNow = !est && !this.arrived && (remainingM <= this.th.arriveM || (nearEnd && toDestM <= this.th.arriveM));
    if (arrivedNow) {
      this.arrived = true;
      this.arrivedAt = fix.t;
    }
    const kph = (fix.speed ?? 0) * 3.6;
    if (!est && nearEnd && toDestM <= this.th.arriveNearM && kph <= this.th.arriveDriveKph) this.nearSince ??= fix.t;
    else this.nearSince = null;
    const finished =
      !est &&
      ((nearEnd && toDestM <= this.th.arriveStopM && kph <= this.th.arriveStopKph) ||
        (this.nearSince !== null && (fix.t - this.nearSince) / 1000 >= this.th.arriveDwellS) ||
        (this.arrivedAt !== null && (toDestM > this.th.arriveLeaveM || (fix.t - this.arrivedAt) / 1000 >= this.th.arriveMaxS)));

    const nextStep = r.steps[stepIndex + 1] ?? null;
    const curStep = r.steps[stepIndex]!;
    const remainingInStep = curStep.endAlongM - a;
    let next: ManeuverView | null = null;
    let following: FollowingView | null = null;
    if (nextStep) {
      const banner = this.activeBanner(curStep, remainingInStep);
      // Mapbox only attaches `sub` lanes to the banner closest to the turn; borrow them once within lane range.
      const showLanes = remainingInStep <= LANE_LIMITS.showWithinM;
      const bannerLanes = banner?.lanes ?? (showLanes ? curStep.banners.find((b) => b.lanes)?.lanes : undefined);
      const hasLanes = !!(showLanes || banner?.lanes);
      const mk = hasLanes ? (this.markings.get(nextStep.index) ?? null) : null;
      let stableLanes: Lane[] | null = null;
      let stableDividers: LaneDivider[] | null | undefined;
      if (hasLanes) {
        const lKey = `${nextStep.index}:${banner?.distanceAlongGeometry ?? -1}:${showLanes ? 1 : 0}:${mk ? mk.opposite + ":" + (mk.changes ?? []).map((c) => JSON.stringify(c)).join(",") : ''}`;
        if (!this.cachedNextLanes || this.cachedNextLanes.key !== lKey) {
          const lanes = laneStrip(bannerLanes, banner?.primary.modifier ?? nextStep.maneuver.modifier, nextStep.maneuverLanes);
          this.cachedNextLanes = { key: lKey, lanes, dividers: lanes ? stripDividers(mk, lanes.length) : null };
        }
        stableLanes = this.cachedNextLanes.lanes;
        stableDividers = this.cachedNextLanes.dividers;
      }
      next = { step: nextStep, distanceM: Math.max(0, remainingInStep), banner, lanes: stableLanes };
      if (next.lanes) {
        next.dividers = stableDividers;
        next.currentLane = offRoute || est ? null : this.currentLane(fix, proj.segmentIndex, curStep, nextStep, next.lanes.length, remainingInStep, mk);
      }
      const followStep = r.steps[stepIndex + 2] ?? null;
      if (followStep) {
        const gapM = nextStep.endAlongM - nextStep.startAlongM;
        const gapS = nextStep.durationS;
        const fb = nextStep.banners[0] ?? null;
        const fKey = `${followStep.index}:${fb?.primary.modifier ?? ''}`;
        if (!this.cachedFollowLanes || this.cachedFollowLanes.key !== fKey) {
          this.cachedFollowLanes = {
            key: fKey,
            lanes: laneStrip(fb?.lanes, fb?.primary.modifier ?? followStep.maneuver.modifier, followStep.maneuverLanes),
          };
        }
        following = {
          step: followStep,
          distanceM: Math.max(0, followStep.startAlongM - a),
          banner: fb,
          lanes: this.cachedFollowLanes.lanes,
          gapM,
          gapS,
          emphasized: gapM < this.th.closeTurnM || gapS < this.th.closeTurnS,
        };
      }
    }

    const speak = offRoute ? [] : this.dueAnnouncements(curStep, remainingInStep, following);
    const limitKph = r.maxspeedKph[this.segmentIndexAt(a)] ?? null;

    return {
      alongM: a,
      snapped: pointAlong(r.geometry, r.cum, a),
      distanceFromRouteM: proj.distanceM,
      stepIndex,
      next,
      following,
      remainingM,
      remainingS,
      eta: fix.t + remainingS * 1000,
      limitKph,
      offRoute,
      shouldReroute,
      arrived: this.arrived,
      arrivedNow,
      finished,
      speak,
      upcomingRamp: this.upcomingRamp(a),
    };
  }

  private activeBanner(step: NavStep, remainingInStep: number): Banner | null {
    // Banners are sorted by decreasing distanceAlongGeometry; the active one is the last whose threshold we passed.
    let active: Banner | null = step.banners[0] ?? null;
    for (const b of step.banners) if (remainingInStep <= b.distanceAlongGeometry) active = b;
    return active;
  }

  private dueAnnouncements(step: NavStep, remainingInStep: number, following: FollowingView | null): string[] {
    const out: string[] = [];
    const due = step.voice.filter((v) => remainingInStep <= v.distanceAlongGeometry);
    const latest = due[due.length - 1];
    if (!latest) return out;
    // Only the most recent due announcement is spoken (skipping stale ones after a GPS jump).
    for (const v of due) this.spoken.add(`${step.index}:${v.distanceAlongGeometry}`);
    const key = `${step.index}:${latest.distanceAlongGeometry}:said`;
    if (this.spoken.has(key)) return out;
    this.spoken.add(key);
    let text = latest.announcement;
    const isLast = latest === step.voice[step.voice.length - 1];
    if (isLast && following?.emphasized && !/\b(then|puis|ensuite)\b|затем/i.test(text)) {
      const fi = following.banner?.primary.text ?? following.step.maneuver.instruction;
      text = `${text}, ${t('nav.then').toLowerCase()} ${fi}`;
    }
    out.push(text);
    return out;
  }

  private rearmVoiceAfter(a: number): void {
    for (const s of this.route.steps) {
      if (s.endAlongM <= a) continue;
      const remaining = s.endAlongM - a;
      for (const v of s.voice) {
        if (v.distanceAlongGeometry >= remaining) continue;
        this.spoken.delete(`${s.index}:${v.distanceAlongGeometry}`);
        this.spoken.delete(`${s.index}:${v.distanceAlongGeometry}:said`);
      }
    }
  }

  private upcomingRamp(a: number): ProgressState['upcomingRamp'] {
    for (const s of this.rampSteps) {
      if (s.endAlongM < a) continue;
      const distanceM = Math.max(0, s.startAlongM - a);
      if (distanceM > this.th.rampHighlightM) return null;
      if (a <= s.startAlongM) {
        if (!this.cachedRamp || this.cachedRamp.index !== s.index) {
          this.cachedRamp = { index: s.index, line: slicePolyline(this.route.geometry, this.route.cum, s.startAlongM, s.endAlongM) };
        }
        return { line: this.cachedRamp.line, distanceM };
      }
      const line = slicePolyline(this.route.geometry, this.route.cum, a, s.endAlongM);
      return { line, distanceM };
    }
    return null;
  }

  private remainingDuration(a: number): number {
    const steps = this.route.steps;
    if (steps.length === 0) return 0;
    const idx = this.stepIndexAt(a);
    const st = steps[idx]!;
    if (a >= st.endAlongM) return 0;
    const len = st.endAlongM - st.startAlongM;
    const frac = len > 0 ? Math.min(1, (st.endAlongM - Math.max(a, st.startAlongM)) / len) : 0;
    return st.durationS * frac + (this.stepCumDurAfter[idx] ?? 0);
  }

  /**
   * Best-effort lane from the fix's smoothed sideways offset. Needs to know where our lanes sit around the route line:
   * from the matched OSM way, or one-way for ramps / motorways / trunks. Otherwise (e.g. a divided boulevard without
   * OSM data) no estimate rather than a confidently wrong one.
   */
  private currentLane(fix: Fix, seg: number, cur: NavStep, nextStep: NavStep, count: number, remainingM: number, mk: ApproachMarkings | null): CurrentLane | null {
    if (remainingM > LANE_POSITION.nearManeuverM) return null;
    const g = this.route.geometry;
    const a = g[seg]!;
    const b = g[seg + 1] ?? a;
    const offset = this.lateral.update(String(nextStep.index), signedOffsetM(fix, a, b), fix.t);
    const divided = cur.isRamp || cur.roadClass === 'motorway' || cur.roadClass === 'trunk';
    const opposite = mk ? mk.opposite : divided ? 0 : null;
    if (opposite === null) return null;
    return estimateLane(offset, fix.accuracy, { count, opposite, widthM: LANE_POSITION.laneWidthM });
  }

  private stepIndexAt(a: number): number {
    const steps = this.route.steps;
    if (steps.length <= 1) return 0;
    let lo = 0;
    let hi = steps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a < steps[mid]!.endAlongM) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  private segmentIndexAt(a: number): number {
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
}
