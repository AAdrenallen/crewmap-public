import { useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { useLeaveSelf } from '../../ui/goBack';

/**
 * Dev-only deep link for tools/device/voice-bench.sh. Logs one `CMVOICE {json}` line per result, renders nothing.
 *   crewmapdev://dev/voice?action=bench[&ep=xnnpack]      load time and time per phrase of the installed pack
 *   crewmapdev://dev/voice?action=install[&url=http://..]  installs the newest pack, from a folder served by the PC if given
 */
export default function DevVoice() {
  const { action, ep, url } = useLocalSearchParams<{ action?: string; ep?: string; url?: string }>();
  const leave = useLeaveSelf();
  useEffect(() => {
    if (__DEV__) void import('../../dev/voiceBench').then((m) => m.runVoiceBench(action ?? 'bench', ep ?? null, url ?? null));
    leave();
  }, [action, ep, url, leave]);
  return null;
}
