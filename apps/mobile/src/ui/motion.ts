import { AccessibilityInfo } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

/**
 * Entering animations are dropped when the system asks for reduced motion: with Android's animations off, a view with a
 * Reanimated `entering` prop stayed invisible (stats hero cards, seen on the emulator 2026-12-24).
 * Every `entering={…}` goes through `appear()`; tools/test/motion.test.mjs enforces it.
 */
// Known synchronously at start-up (not a real hook: it returns a constant), so the first screen is right too.
let still = useReducedMotion();
void AccessibilityInfo.isReduceMotionEnabled()
  .then((v) => {
    still = v;
  })
  .catch(() => undefined);
AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => {
  still = v;
});

export const appear = <T>(animation: T): T | undefined => (still ? undefined : animation);
