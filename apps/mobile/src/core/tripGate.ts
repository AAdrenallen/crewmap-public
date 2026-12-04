import { convoyLeader } from '@crewmap/shared/companions';
import { useDriveAlong } from './companions';
import { useApp } from './store';

/** On a drive or in a convoy: what "Only during a trip or convoy" sharing waits for. */
export function onTripNow(): boolean {
  const s = useDriveAlong.getState().session;
  return useApp.getState().driving || (!!s && convoyLeader(s) !== null);
}

/** Calls `cb` whenever onTripNow() flips, so trip-only sharing hides or shows me right away. */
export function watchTrip(cb: () => void): () => void {
  let last = onTripNow();
  const check = () => {
    const now = onTripNow();
    if (now !== last) {
      last = now;
      cb();
    }
  };
  const a = useApp.subscribe(check);
  const b = useDriveAlong.subscribe(check);
  return () => {
    a();
    b();
  };
}
