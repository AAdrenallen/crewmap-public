import { platform } from '@crewmap/platform';

/**
 * iOS shows one thing at a time per view controller: a share sheet, a second modal or a screen change asked for while a
 * modal is still fading out is dropped in silence (UIKit "attempt to present while a presentation is in progress").
 * Longer than RN's fade (about 0.3 s). A plain delay rather than `onDismiss`: that event does not come when the
 * screen goes with the modal, and the action must never be lost.
 */
export const MODAL_GONE_MS = 500;

/** Runs `next` once a modal that was just closed is off the screen: at once on Android. `ms` for modals that close without a fade. */
export function afterModal(next: () => void, ms = MODAL_GONE_MS): void {
  if (platform.os === 'ios') setTimeout(next, ms);
  else next();
}

/** For every `Modal`: iPhones otherwise turn a modal, and the app under it, to portrait. */
export const MODAL_ORIENTATIONS: ('portrait' | 'landscape')[] = ['portrait', 'landscape'];
