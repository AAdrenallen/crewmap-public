/**
 * Hold-to-record bookkeeping. The first press can open the microphone permission dialog, which steals the touch:
 * the release then arrives before the recorder exists and the clip would run its full length with no finger down
 * (and be sent). `started()` (the recorder's onStart) stops it right away when the button is no longer held; the
 * resulting sub-minimum clip is dropped by the caller. The stop is deferred so the recorder has registered itself.
 */
export function createHold(stop: () => Promise<void> | void, defer: (f: () => void) => void = (f) => setTimeout(f, 0)) {
  let held = false;
  const stopSafe = () => void Promise.resolve().then(stop).catch(() => undefined);
  return {
    press(): void {
      held = true;
    },
    release(): void {
      held = false;
      stopSafe();
    },
    started(): void {
      if (!held) defer(stopSafe);
    },
  };
}
