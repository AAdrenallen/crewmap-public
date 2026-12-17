import { useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { useLeaveSelf } from '../../ui/goBack';
import { getErrorRoute } from '../../core/errorLog';
import { useApp } from '../../core/store';
import { radioStats } from '../../core/relayPool';


/**
 * Dev-only deep link for tools/device/dev-link.sh: crewmapdev://dev/state?action=dump.
 * Logs one `CMSTATE {json}` line (screen, nav, trip summary), then returns. Renders nothing.
 */
export default function DevState() {
  const { action } = useLocalSearchParams<{ action?: string }>();
  const leave = useLeaveSelf();
  useEffect(() => {
    if (__DEV__ && (action ?? 'dump') === 'dump') {
      const s = useApp.getState();
      const nav = s.nav;
      console.log(
        `CMSTATE ${JSON.stringify({
          screen: getErrorRoute(),
          ready: s.ready,
          onboarded: s.onboarded,
          online: s.online,
          crew: s.circle?.name ?? null,
          crews: s.crews.length,
          friends: Object.keys(s.friends).length,
          activity: s.activity,
          driving: s.driving,
          tripStartedAt: s.tripStartedAt,
          lastTripEnd: s.lastTripEnd,
          liveEvents: s.liveEvents.length,
          limitKph: s.limitKph,
          nav: nav
            ? {
                destination: nav.destination.name,
                active: nav.active,
                rerouting: nav.rerouting,
                candidates: nav.candidates.length,
                progress: nav.progress,
              }
            : null,
          emotes: s.emotes.length,
          chatOpen: s.chatOpen,
          radio: { ...radioStats, hours: Math.round((Date.now() - radioStats.since) / 36_000) / 100 },
        })}`,
      );
    }
    leave();
  }, [action, leave]);
  return null;
}
