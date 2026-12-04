import { useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { useLeaveSelf } from '../../ui/goBack';
import { clearErrors, dumpErrors } from '../../core/errorLog';

/**
 * Deep link for tools/device/collect-errors.sh: crewmapdev://dev/errors?action=dump|clear.
 * Prints the scrubbed log to logcat (or clears it), then returns home. Renders nothing.
 */
export default function DevErrors() {
  const { action } = useLocalSearchParams<{ action?: string }>();
  const leave = useLeaveSelf();
  useEffect(() => {
    if (action === 'clear') clearErrors();
    else dumpErrors();
    leave();
  }, [action, leave]);
  return null;
}
