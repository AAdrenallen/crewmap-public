import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

/**
 * Glides a displayed integer toward `target` (ease-out cubic) so the speedometer counts smoothly between GPS fixes
 * (~1 Hz) instead of jumping. Each new target restarts the glide from the value currently shown. The rAF loop stops
 * when the glide ends, skips background rAF work when AppState is inactive, and only re-renders when the shown integer changes.
 */
export function useTweenedNumber(target: number, durationMs = 900): number {
  const [shown, setShown] = useState(Math.round(target));
  const current = useRef(target);
  const shownRef = useRef(Math.round(target));
  useEffect(() => {
    const from = current.current;
    const roundedTarget = Math.round(target);
    if (AppState.currentState !== 'active' || Math.abs(target - from) <= 1.2 || Math.round(from) === roundedTarget) {
      current.current = target;
      if (shownRef.current !== roundedTarget) setShown((shownRef.current = roundedTarget));
      return;
    }
    const start = Date.now();
    let raf = 0;
    const step = () => {
      if (AppState.currentState !== 'active') {
        current.current = target;
        if (shownRef.current !== roundedTarget) setShown((shownRef.current = roundedTarget));
        return;
      }
      const k = Math.min(1, (Date.now() - start) / durationMs);
      const e = 1 - Math.pow(1 - k, 3);
      const v = from + (target - from) * e;
      current.current = v;
      const r = Math.round(v);
      if (r !== shownRef.current) setShown((shownRef.current = r));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return shown;
}
