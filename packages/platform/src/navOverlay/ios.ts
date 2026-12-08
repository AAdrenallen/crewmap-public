import * as Notifications from 'expo-notifications';
import type { NavOverlayService, NavOverlaySnapshot } from '../contracts';

/** iOS cannot draw over other apps: the overlay snapshot becomes one passive, in-place-updated notification. */
export const IOS_OVERLAY = {
  identifier: 'nav:overlay',
  /** Registered in the app (core/notify.ts): Close and Always off buttons. */
  category: 'overlay',
  /** Re-posting faster than this only churns Notification Center. */
  minIntervalMs: 10_000,
} as const;

let shown = false;
let lastKey = '';
let lastAt = 0;
let pending: ReturnType<typeof setTimeout> | null = null;
let latest: NavOverlaySnapshot['text'] | undefined;

function post(): void {
  pending = null;
  const text = latest;
  if (!shown || !text) return;
  const key = `${text.title}\n${text.body}`;
  if (key === lastKey) return;
  lastKey = key;
  lastAt = Date.now();
  void Notifications.scheduleNotificationAsync({
    identifier: IOS_OVERLAY.identifier,
    content: { title: text.title, body: text.body, data: { type: 'overlay' }, categoryIdentifier: IOS_OVERLAY.category, sound: false, interruptionLevel: 'passive' },
    trigger: null,
  }).catch(() => undefined);
}

export const iosNavOverlay: NavOverlayService = {
  canDraw: () => true,
  requestPermission: () => true,
  show: () => {
    shown = true;
    lastKey = '';
    lastAt = 0;
    return true;
  },
  hide: () => {
    shown = false;
    latest = undefined;
    if (pending) clearTimeout(pending);
    pending = null;
    lastKey = '';
    void Notifications.dismissNotificationAsync(IOS_OVERLAY.identifier).catch(() => undefined);
  },
  update: (snap) => {
    latest = snap.text;
    if (!shown || pending) return;
    pending = setTimeout(post, Math.max(0, lastAt + IOS_OVERLAY.minIntervalMs - Date.now()));
  },
};
