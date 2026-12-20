/** D138: the crew-row presence cue (replaces the dead "—" between name and seen age). Pure, platform-neutral. */

/** Tunables: age thresholds for the cue's freshness level. */
export const SEEN_CUE = {
  /** Younger than this: live. */
  liveMs: 2 * 60_000,
  /** Younger than this (and not live): recent. Older: stale. */
  recentMs: 15 * 60_000,
} as const;

export type SeenLevel = 'live' | 'recent' | 'stale' | 'paused' | 'never';
export type SeenGlyph = 'car' | 'walk' | 'run' | 'bike' | null;

export interface SeenCue {
  level: SeenLevel;
  /** Activity glyph, only while moving and not stale/paused. */
  glyph: SeenGlyph;
  /** Whether the precise age may be shown. */
  showAge: boolean;
}

const GLYPH: Record<string, SeenGlyph> = { automotive: 'car', walking: 'walk', running: 'run', cycling: 'bike' };

export function seenLevel(ageMs: number, th: { liveMs: number; recentMs: number } = SEEN_CUE): 'live' | 'recent' | 'stale' {
  const a = Number.isFinite(ageMs) ? Math.max(0, ageMs) : Infinity;
  return a < th.liveMs ? 'live' : a < th.recentMs ? 'recent' : 'stale';
}

/** `freshAt` = presence freshness time (ms), null when never seen. Paused/ghost hides the age. */
export function seenCue(input: { paused: boolean; freshAt: number | null; act?: string | null; now: number }): SeenCue {
  if (input.paused) return { level: 'paused', glyph: null, showAge: false };
  if (input.freshAt === null) return { level: 'never', glyph: null, showAge: false };
  const level = seenLevel(input.now - input.freshAt);
  const glyph = level === 'stale' ? null : (GLYPH[input.act ?? ''] ?? null);
  return { level, glyph, showAge: true };
}
