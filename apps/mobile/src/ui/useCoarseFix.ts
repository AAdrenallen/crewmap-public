import { useRef } from 'react';
import type { Fix } from '@crewmap/platform';
import { haversineM } from '@crewmap/shared/geo';
import { useApp } from '../core/store';

/** Below this move a distance label cannot change visibly. */
export const COARSE_FIX_STEP_M = 15;

/**
 * The own fix for screens that only show distances: changes after a COARSE_FIX_STEP_M move (or on gain/loss), so a
 * 1 Hz drive does not re-render every stacked screen. Actions that need the exact spot read useApp.getState().fix.
 */
export function useCoarseFix(stepM = COARSE_FIX_STEP_M): Fix | null {
  const last = useRef<Fix | null>(null);
  return useApp((s) => {
    const f = s.fix;
    if (!f || !last.current || haversineM(last.current, f) >= stepM) last.current = f;
    return last.current;
  });
}
