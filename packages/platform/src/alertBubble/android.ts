import type { AlertBubbleEnd, AlertBubbleService } from '../contracts';
import { native } from '../native';

const ENDS: readonly string[] = ['timeout', 'tap', 'failed'] satisfies AlertBubbleEnd[];

/**
 * Transient alert bubble over other apps (Kotlin `AlertBubble`, TYPE_APPLICATION_OVERLAY, D85). The native side owns
 * the auto-hide timer and edge snapping and reports the end with `onAlertBubble`. On an older binary the native calls
 * are missing and `available()` is false.
 */
export const androidAlertBubble: AlertBubbleService = {
  available: () => typeof native.bubbleShow === 'function',
  canDraw: () => native.overlayCanDraw(),
  requestPermission: () => native.overlayRequestPermission(),
  show: (spec) => {
    try {
      return native.bubbleShow?.(JSON.stringify(spec)) ?? false;
    } catch {
      return false;
    }
  },
  hide: () => {
    try {
      native.bubbleHide?.();
    } catch {
      // Older binary, or the module is going away (the native side removes the window on destroy).
    }
  },
  onEnd: (cb) => {
    if (typeof native.bubbleShow !== 'function') return () => undefined;
    const sub = native.addListener('onAlertBubble', (e) => {
      if (typeof e.key === 'string' && ENDS.includes(e.reason)) cb(e.key, e.reason as AlertBubbleEnd);
    });
    return () => sub.remove();
  },
};
