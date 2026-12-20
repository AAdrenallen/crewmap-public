import { MUSIC } from './thresholds';
import type { ProviderId, TrackRef } from './catalog';
import { exactLink } from './songlink';
import { matchScore, type SongKey } from './match';
import { searchQuery } from './links';

/**
 * How the player's phone plays one queued song in its own app (D148), as an ordered list of steps, best first. The
 * app tries them in order and shows the tier that worked as a small glyph on the row:
 * - `id`      exact song id for the player's app (a link or URI the OS routes to the app; no login, D149).
 * - `native`  iOS Apple Music store id through `systemMusicPlayer` (Swift module).
 * - `session` Android media session / MEDIA_PLAY_FROM_SEARCH by title + artist (Notification Access, no login).
 * - `open`    the app's search page for the song plus a one-tap prompt (always last).
 */
export type Tier = 'id' | 'native' | 'session' | 'open';

export type PlayStep =
  | { tier: 'id'; url: string }
  | { tier: 'native'; am: string }
  | { tier: 'session'; query: string }
  | { tier: 'open'; url: string | null; query: string };

export interface PlayerCaps {
  os: 'android' | 'ios';
  app: ProviderId;
  /** Android: a media session / play-from-search path exists. */
  session: boolean;
  /** iOS: the Apple Music system player module is present and authorised. */
  nativeApple: boolean;
  /**
   * The Apple id checked in the player's own storefront: a string = valid there, null = checked and missing (do not
   * use the guest's id), undefined = not checked (use the guest's id).
   */
  amHere?: string | null;
}



/** The app's own search page for a query (https links open the installed app on both OSes; Spotify uses its URI). */
export function searchLink(app: ProviderId, query: string, country: string, os: 'android' | 'ios'): string | null {
  const q = encodeURIComponent(query);
  const c = /^[a-z]{2}$/i.test(country) ? country.toLowerCase() : 'us';
  switch (app) {
    case 'spotify':
      return `spotify:search:${q}`;
    case 'apple':
      return os === 'ios' ? `music://music.apple.com/${c}/search?term=${q}` : `https://music.apple.com/${c}/search?term=${q}`;
    case 'youtube':
      return `https://music.youtube.com/search?q=${q}`;
    case 'deezer':
      return `https://www.deezer.com/search/${q}`;
    case 'soundcloud':
      return `https://soundcloud.com/search/sounds?q=${q}`;
    case 'tidal':
      return `https://listen.tidal.com/search?q=${q}`;
    case 'amazon':
      return `https://music.amazon.com/search/${q}`;
    default:
      return null;
  }
}

export function planPlay(song: { title: string; artist: string; ref?: TrackRef }, caps: PlayerCaps, country: string): PlayStep[] {
  const ids = { ...song.ref?.ids };
  if (caps.amHere !== undefined) {
    if (caps.amHere) ids.am = caps.amHere;
    else delete ids.am;
  }
  const query = searchQuery(song);
  const steps: PlayStep[] = [];
  if (caps.app === 'apple' && ids.am && caps.nativeApple) steps.push({ tier: 'native', am: ids.am });
  const exact = exactLink(caps.app, ids, country);
  if (exact) steps.push({ tier: 'id', url: exact });
  if (caps.os === 'android' && caps.session) steps.push({ tier: 'session', query });
  steps.push({ tier: 'open', url: searchLink(caps.app, query, country, caps.os), query });
  return steps;
}

/**
 * The song the player's app actually started (Android session now-playing) is clearly not the queued one: the row
 * says "Different song?" with Retry / Skip. Unknown titles never count as wrong.
 */
export function wrongSong(want: SongKey, got: SongKey | null): boolean {
  if (!got || !got.title || !want.title) return false;
  return matchScore(want, got) < MUSIC.matchMin;
}
