import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import type { WakeChannel } from '../contracts';

export const PERIODIC_SYNC_TASK = 'crewmap-periodic-sync';
let headless: ((reason: string) => Promise<void>) | null = null;

// Hard 20 s cap so iOS BGAppRefresh never burns CrewMap's system background budget.
const PERIODIC_TIMEOUT_MS = 20_000;

/** The refresh and processing requests (D129 patch) may launch together: one sync serves both. */
let inFlight: Promise<void> | null = null;

TaskManager.defineTask(PERIODIC_SYNC_TASK, async () => {
  try {
    if (headless) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const run = (inFlight ??= headless('periodic').finally(() => {
        inFlight = null;
      }));
      await Promise.race([
        run,
        new Promise<void>((r) => {
          timer = setTimeout(r, PERIODIC_TIMEOUT_MS);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    }
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Success;
  }
});

/** iOS wake channel: uses BGAppRefresh (free sideload/no paid APNs needed); push distributors are Android-only. */
export const iosWake: WakeChannel = {
  register: async () => false,
  unregister: () => undefined,
  endpoint: () => null,
  distributors: () => [],
  onEndpoint: () => () => undefined,
  onPing: () => () => undefined,
  setSharingEnabled: () => undefined,
  registerHeadlessSync: (handler) => {
    headless = handler;
    void BackgroundTask.registerTaskAsync(PERIODIC_SYNC_TASK, { minimumInterval: 15 }).catch(() => undefined);
  },
};
