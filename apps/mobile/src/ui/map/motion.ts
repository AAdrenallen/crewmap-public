import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { platform } from '@crewmap/platform';
import { haversineM } from '@crewmap/shared/geo';
import { BearingSelector, CompassFilter, FRIEND_MOTION, MotionSmoother, SELF_MOTION, type Pose } from '@crewmap/shared/motion';
import { GPS_LOSS } from '@crewmap/shared/navigation';
import { replayRate } from '../../core/replayClock';
import { useApp } from '../../core/store';
import { frameClock, MARKER_MAX_MS, MARKER_MIN_MS, markerTickMs, SLOT_MS } from './frameClock';
import { offScreen, useMapBearing } from './mapBearing';
import { samePoseState } from './poseEqual';

// Background: the shared map clock stops entirely; resume redraws everything at the next slot.
const hidden = (st: string | null | undefined) => st === 'background' || st === 'inactive';
AppState.addEventListener('change', (st) => frameClock.setPaused(hidden(st)));
frameClock.setPaused(hidden(AppState.currentState));

/** Smoothed pose tick rates: self feeds the native location provider (camera) and the sprite; friends only sprites. */
/** One slot: own puck and friends share each pass. */
const SELF_TICK_MS = SLOT_MS;
/** The self clock resyncs to the fix time when it runs further ahead than this (fix latency is well below it). */
const RESYNC_MS = 2000;

/**
 * Own smoothed pose: one source for the follow camera (via CustomLocationProvider), the sprite and anything else
 * drawn at "me". `bearing` is the heading-up map bearing: GPS course / route bearing while moving, held when stopped (filtered).
 * Out of the app store so an 8 Hz tick re-renders only its two tiny subscribers.
 */
export const useSelfPose = create<{ pose: Pose | null; bearing: number | null }>(() => ({ pose: null, bearing: null }));

/**
 * Runs the self smoother while mounted: fix stream in, 8 Hz pose out while moving/blending, idle otherwise.
 * While `headingUp` and the app is in the foreground it also listens to the compass (unsubscribed otherwise).
 */
export function useSelfMotion(headingUp: boolean): void {
  const compass = useRef<{ filter: CompassFilter; onReading: (() => void) | null }>({ filter: new CompassFilter(), onReading: null });
  const activeRef = useRef(AppState.currentState === 'active');
  const [active, setActive] = useState(activeRef.current);
  const [needCompass, setNeedCompass] = useState(true);
  const onSourceRef = useRef<(src: 'compass' | 'course' | 'hold') => void>(() => undefined);
  onSourceRef.current = (src) => {
    if (src !== 'compass' && needCompass) setNeedCompass(false);
  };

  useEffect(() => {
    const m = new MotionSmoother(SELF_MOTION);
    const sel = new BearingSelector();
    let stopTimer: (() => void) | null = null;
    // The smoother runs on fix time. Real GPS: fix time ≈ wall clock. Replays: fix time runs `replayRate()`× faster
    // and starts anywhere, so the clock is anchored at each fix and advanced at that rate.
    let anchor: { c: number; w: number } | null = null;
    const clock = () => (anchor ? anchor.c + (Date.now() - anchor.w) * replayRate() : Date.now());
    const publish = () => {
      const now = clock();
      const pose = m.sample(now);
      const wall = Date.now();
      const st = useApp.getState();
      // In a tunnel the course comes from the route, so it is trusted whatever the estimate's accuracy (D94).
      const est = st.nav?.active ? st.nav.progress?.estimate : undefined;
      const fix = est?.fix ?? st.fix;
      const bearing = sel.bearing(fix?.speed ?? null, pose?.heading ?? null, compass.current.filter.value, wall, est ? null : (fix?.accuracy ?? null));
      onSourceRef.current(sel.source);
      const next = { pose, bearing };
      // Unchanged ticks (blending out, compass jitter filtered to the same bearing) re-render nothing.
      if (!samePoseState(useSelfPose.getState(), next)) useSelfPose.setState(next);
      return m.animating(now) || sel.blending(wall);
    };
    const stop = () => {
      stopTimer?.();
      stopTimer = null;
    };
    // Same clock as friend markers: one pass, one commit per slot.
    const kick = () => {
      if (!activeRef.current || stopTimer) return;
      if (!m.animating(clock()) && !sel.blending(Date.now())) return;
      const stopSelf = frameClock.start(() => {
        // Cleared before publish: a throw drops the job, and the next fix can kick a new one.
        stopTimer = null;
        if (!publish()) return null;
        stopTimer = stopSelf;
        return SELF_TICK_MS;
      });
      stopTimer = stopSelf;
    };
    compass.current.onReading = () => {
      publish();
      kick();
    };
    const onFix = (s: ReturnType<typeof useApp.getState>) => {
      if (!activeRef.current) return;
      m.setTrack(s.nav?.active ? s.nav.route : null);
      // GPS lost while navigating: the puck follows the estimate along the route and ignores coarse real fixes; the
      // first GPS fix after it glides in over GPS_LOSS.recoverBlendMs instead of jumping (D94).
      const prog = s.nav?.active ? s.nav.progress : null;
      const f = prog?.estimate?.fix ?? s.fix;
      if (!f || f.t === m.last?.t) return;
      const recoverMs = !prog?.estimate && prog?.recoveredT === f.t ? GPS_LOSS.recoverBlendMs : undefined;
      // Continue the clock across fixes (blend from where the pose was shown); resync when it drifted off the fix
      // stream (first fix, gaps, a new replay).
      let now = clock();
      if (!anchor || now < f.t || now > f.t + RESYNC_MS * replayRate()) now = f.t;
      anchor = { c: now, w: Date.now() };
      m.push({ t: f.t, lat: f.lat, lng: f.lng, speed: f.speed, heading: f.heading }, now, recoverMs);
      if (activeRef.current) {
        publish();
        kick();
      }
    };
    onFix(useApp.getState());
    const unsub = useApp.subscribe((s, prev) => {
      const pe = s.nav?.progress;
      const pp = prev.nav?.progress;
      if (s.fix !== prev.fix || s.nav?.route !== prev.nav?.route || s.nav?.active !== prev.nav?.active || pe?.estimate !== pp?.estimate || pe?.recoveredT !== pp?.recoveredT) onFix(s);
    });
    const appSub = AppState.addEventListener('change', (st) => {
      const fg = st === 'active';
      activeRef.current = fg;
      setActive(fg);
      if (!fg) stop();
      else {
        onFix(useApp.getState());
        publish();
        kick();
      }
    });
    return () => {
      unsub();
      appSub.remove();
      compass.current.onReading = null;
      stop();
    };
  }, []);

  useEffect(() => {
    if (headingUp) setNeedCompass(true);
  }, [headingUp]);

  // Compass only while heading-up, foreground, and before first moving GPS course (drops magnetometer once moving).
  useEffect(() => {
    if (!headingUp || !active || !needCompass) return;
    const c = compass.current;
    return platform.location.watchHeading((r) => {
      if (c.filter.push(r.deg, r.t) !== null) c.onReading?.();
    });
  }, [headingUp, active, needCompass]);
}

export interface FriendSample {
  /** Receipt-time stamp (sender clocks are not trusted for extrapolation). */
  key: number;
  lat: number;
  lng: number;
  spd: number | null;
  hdg: number | null;
}

/**
 * A friend's pose tweened between presence updates on the shared frame clock: redrawn as often as its on-screen
 * speed needs (≈2 pt steps, ≤ 20 Hz), idle when it stops moving, paused while backgrounded.
 */
export function useFriendPose(p: FriendSample): Pose {
  const m = useRef<MotionSmoother | null>(null);
  if (!m.current) m.current = new MotionSmoother(FRIEND_MOTION);
  const [pose, setPose] = useState<Pose>({ lat: p.lat, lng: p.lng, heading: p.hdg });
  useEffect(() => {
    const sm = m.current!;
    const now = Date.now();
    sm.push({ t: now, lat: p.lat, lng: p.lng, speed: p.spd, heading: p.hdg }, now);
    let prev: { t: number; pose: Pose } | null = null;
    return frameClock.start((t) => {
      const s = sm.sample(t);
      if (!s) return null;
      setPose((cur) => (Math.abs(s.lat - cur.lat) < 1e-7 && Math.abs(s.lng - cur.lng) < 1e-7 && s.heading === cur.heading ? cur : s));
      if (!sm.animating(t)) return null;
      // First tick after a presence: a correction may be blending in (e.g. a friend who just stopped), so tick fast.
      if (!prev) {
        prev = { t, pose: s };
        return MARKER_MIN_MS;
      }
      const v = t > prev.t ? (haversineM(prev.pose, s) * 1000) / (t - prev.t) : 0;
      prev = { t, pose: s };
      // Nobody sees an off-screen marker move: keep its pose roughly current at the slowest rate.
      if (offScreen(s.lat, s.lng)) return MARKER_MAX_MS;
      return markerTickMs(v, useMapBearing.getState().zoom, s.lat);
    });
  }, [p.key, p.lat, p.lng, p.spd, p.hdg]);
  return pose;
}
