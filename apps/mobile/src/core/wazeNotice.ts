import { AppState } from 'react-native';
import { alertCoverage, initialWazeNotice, WAZE_NOTICE, wazeNoticeStep, type WazeNoticeState } from '@crewmap/hazards';
import { tIn } from '@crewmap/shared/i18n';
import { say, voiceLang } from './nav';
import { useApp } from './store';

/**
 * D76: brief "Waze down / back up" toast + voice line at ride start and on each change, never a persistent state.
 * Re-evaluated on every store change (health, ride, fix), so a notice deferred by a close maneuver goes out once passed.
 */
export function startWazeNotices(): () => void {
  let st: WazeNoticeState = initialWazeNotice;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return useApp.subscribe((s, prev) => {
    if (s.hazardHealth === prev.hazardHealth && s.driving === prev.driving && s.nav === prev.nav) return;
    const r = wazeNoticeStep(st, {
      active: (s.driving && (AppState.currentState === 'active' || s.freeDrive)) || !!s.nav?.active,
      wazeDown: alertCoverage(s.hazardHealth).wazeDown,
      now: Date.now(),
      maneuverM: s.nav?.active ? (s.nav.progress?.next?.distanceM ?? null) : null,
    });
    st = r.state;
    if (!r.notice) return;
    const at = Date.now();
    useApp.getState().set({ wazeNotice: { kind: r.notice, at } });
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (useApp.getState().wazeNotice?.at === at) useApp.getState().set({ wazeNotice: null });
    }, WAZE_NOTICE.toastMs);
    say(tIn(voiceLang(), r.notice === 'down' ? 'hz.wazeDownSay' : 'hz.wazeUpSay'), 'alert');
  });
}
