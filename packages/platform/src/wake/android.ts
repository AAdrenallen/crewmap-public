import { AppRegistry } from 'react-native';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import type { WakeChannel } from '../contracts';
import { native } from '../native';

export const PERIODIC_SYNC_TASK = 'crewmap-periodic-sync';
let headless: ((reason: string) => Promise<void>) | null = null;

// Periodic catch-up (WorkManager, ≥ 15 min) for phones that aren't sharing and have no push distributor.
const PERIODIC_TIMEOUT_MS = 20_000;

async function runHeadlessCapped(reason: string): Promise<void> {
  if (!headless) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  await Promise.race([
    headless(reason).catch(() => undefined),
    new Promise<void>((r) => {
      timer = setTimeout(r, PERIODIC_TIMEOUT_MS);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

TaskManager.defineTask(PERIODIC_SYNC_TASK, async () => {
  try {
    // Hard 20 s cap so WorkManager's SystemJobService NEVER holds a multi-minute LONG PARTIAL_WAKE_LOCK.
    await runHeadlessCapped('periodic');
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    // Return Success on periodic tick errors so WorkManager doesn't retry-loop immediately; next 15 m window retries.
    return BackgroundTask.BackgroundTaskResult.Success;
  }
});

// Headless JS task started by CrewmapPushService / BootReceiver.
AppRegistry.registerHeadlessTask('CrewmapSync', () => async (data: { reason?: string }) => {
  await runHeadlessCapped(data?.reason ?? 'push').catch(() => undefined);
});

export const androidWake: WakeChannel = {
  register: () => native.registerPush(),
  unregister: () => native.unregisterPush(),
  endpoint: () => native.getPushEndpoint(),
  distributors: () => native.getPushDistributors(),
  onEndpoint: (cb) => {
    const sub = native.addListener('onPushEndpoint', (e) => cb(e.endpoint));
    return () => sub.remove();
  },
  onPing: (cb) => {
    const sub = native.addListener('onPushMessage', () => cb());
    return () => sub.remove();
  },
  setSharingEnabled: (on) => native.setSharingEnabled(on),
  registerHeadlessSync: (handler) => {
    headless = handler;
    void BackgroundTask.registerTaskAsync(PERIODIC_SYNC_TASK, { minimumInterval: 15 }).catch(() => undefined);
  },
};
