/** Driving chat head (F3c): where a released head goes. Bottom edge hides it once, top edge hides it for the ride. */
export const CHAT_HEAD = {
  sizeDp: 64,
  /** Fraction of the screen height at the top / bottom that counts as a hide zone. */
  zoneFrac: 0.14,
  marginDp: 8,
} as const;

export type ChatHeadDrop = 'hideOnce' | 'hideRide' | 'dock';

/** `y` is the head's centre when released. */
export function chatHeadDrop(y: number, screenH: number): ChatHeadDrop {
  if (screenH <= 0) return 'dock';
  const f = y / screenH;
  if (f >= 1 - CHAT_HEAD.zoneFrac) return 'hideOnce';
  if (f <= CHAT_HEAD.zoneFrac) return 'hideRide';
  return 'dock';
}

/** Left edge x for the nearest side dock. */
export function chatHeadDockX(centerX: number, screenW: number): number {
  return centerX < screenW / 2 ? CHAT_HEAD.marginDp : screenW - CHAT_HEAD.sizeDp - CHAT_HEAD.marginDp;
}
