import { MUSIC } from './thresholds';

/**
 * Track-end detection on the player phone (D92), from the music app's media session (Notification Access). After a
 * queued song is fired, the first new track the session shows is taken as ours, whatever the app actually matched.
 * The song has ended when the session moves to a different track (autoplay / the app's own next) or stops playing at
 * the end of the track's duration. Pause / resume and repeated updates of the same track (art arriving late) are not
 * an end. Without session access nothing is observed and the host taps Next.
 */

export interface SessionTrack {
  title: string | null;
  artist: string | null;
  playing: boolean;
  /** Track length when the app reports it. */
  durationMs?: number | null;
}

export interface TrackWatch {
  firedAt: number;
  /** The session's track when the song was fired (it may linger for a moment). */
  before: string | null;
  /** Our track once identified. */
  sig: string | null;
  startedAt: number | null;
  durationMs: number | null;
}

export type WatchStatus = 'waiting' | 'playing' | 'unconfirmed';

const norm = (s: string | null) => (s ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function trackSig(t: SessionTrack | null): string | null {
  if (!t || !norm(t.title)) return null;
  return `${norm(t.title)}|${norm(t.artist)}`;
}

export function startWatch(now: number, current: SessionTrack | null): TrackWatch {
  return { firedAt: now, before: trackSig(current), sig: null, startedAt: null, durationMs: null };
}

/** Feeds one session update; `ended` = advance to the next queued song now. */
export function observe(w: TrackWatch, t: SessionTrack | null, now: number): { w: TrackWatch; ended: boolean } {
  const sig = trackSig(t);
  if (!t || !sig) return { w, ended: false };
  if (w.sig === null) {
    const since = now - w.firedAt;
    if (since < MUSIC.identifyGraceMs || !t.playing) return { w, ended: false };
    if (sig === w.before && since < MUSIC.sameTrackMs) return { w, ended: false };
    const d = t.durationMs && t.durationMs > 0 ? t.durationMs : null;
    return { w: { ...w, sig, startedAt: now, durationMs: d }, ended: false };
  }
  if (sig !== w.sig) return { w, ended: true };
  const d = t.durationMs && t.durationMs > 0 ? t.durationMs : w.durationMs;
  const w2 = d !== w.durationMs ? { ...w, durationMs: d } : w;
  if (!t.playing && d && w.startedAt !== null && now - w.startedAt >= d - MUSIC.endTolMs) return { w: w2, ended: true };
  return { w: w2, ended: false };
}

export function watchStatus(w: TrackWatch | null, now: number): WatchStatus {
  if (!w) return 'waiting';
  if (w.sig) return 'playing';
  return now - w.firedAt >= MUSIC.unconfirmedMs ? 'unconfirmed' : 'waiting';
}
