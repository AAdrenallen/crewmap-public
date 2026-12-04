import { MUSIC } from './thresholds';

/**
 * Song input from free text or a pasted share link (D92), parsed offline. Spotify, YouTube Music and Deezer track
 * links carry only an id, so the title comes from the share text around the link when there is one ("Title by
 * Artist", "Artist - Title", quoted titles); an Apple Music `/song/<slug>/` link and a SoundCloud `<artist>/<track>`
 * link carry readable slugs. When nothing gives a title, `resolved` is false and the guest types it (the link is kept).
 */

export type MusicService = 'spotify' | 'youtube' | 'apple' | 'deezer' | 'soundcloud' | 'tidal' | 'other';

export interface ParsedSong {
  title: string;
  artist: string;
  url: string | null;
  service: MusicService | null;
  /** A title was found (from text or the link); false = the guest must type one. */
  resolved: boolean;
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+/i;

export function serviceOf(url: string): MusicService {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'other';
  }
  if (host === 'open.spotify.com' || host === 'spotify.link' || host.endsWith('.spotify.com')) return 'spotify';
  if (host === 'music.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') return 'youtube';
  if (host === 'music.apple.com' || host === 'itunes.apple.com') return 'apple';
  if (host === 'deezer.com' || host.endsWith('.deezer.com') || host === 'deezer.page.link') return 'deezer';
  if (host === 'soundcloud.com' || host === 'on.soundcloud.com' || host === 'm.soundcloud.com') return 'soundcloud';
  if (host === 'tidal.com' || host === 'listen.tidal.com') return 'tidal';
  return 'other';
}

const unslug = (s: string) => {
  let d = s;
  try {
    d = decodeURIComponent(s);
  } catch {
    // keep the raw slug
  }
  return d.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
};

const titleCase = (s: string) => s.replace(/(^|\s)(\p{Ll})/gu, (_m, sp: string, c: string) => sp + c.toUpperCase());

/** Title / artist readable from the link path alone (no network). */
export function fromLinkPath(url: string, service: MusicService): { title: string; artist: string } | null {
  let parts: string[];
  try {
    parts = new URL(url).pathname.split('/').filter(Boolean);
  } catch {
    return null;
  }
  if (service === 'apple') {
    // /<cc>/song/<slug>/<id>
    const i = parts.indexOf('song');
    const slug = i >= 0 ? parts[i + 1] : undefined;
    if (slug && !/^\d+$/.test(slug)) return { title: titleCase(unslug(slug)), artist: '' };
  }
  if (service === 'soundcloud' && parts.length === 2 && !['discover', 'search', 'you', 'stream'].includes(parts[0]!)) {
    return { title: titleCase(unslug(parts[1]!)), artist: titleCase(unslug(parts[0]!)) };
  }
  return null;
}

const LEAD_RE = /^(?:listen to|check out|écoute(?:z)?|regarde(?:z)?|i'?m listening to|now playing:?|écoute ce titre)\s+/i;
const TAIL_RE = /\s+(?:on|sur)\s+(?:spotify|youtube(?: music)?|apple music|deezer|soundcloud|tidal)\b.*$/i;

/** "Title by Artist", "Title par Artist", "Artist - Title", or a quoted title; null when the text has no song. */
export function fromShareText(text: string): { title: string; artist: string } | null {
  let s = text.replace(/\s+/g, ' ').trim().replace(/[!.,;:]+$/, '');
  s = s.replace(LEAD_RE, '').replace(TAIL_RE, '').trim();
  if (!s) return null;
  const quoted = /^["“«]\s*(.+?)\s*["”»](?:\s+(?:by|par|de)\s+(.+))?$/i.exec(s);
  if (quoted) return { title: quoted[1]!.trim(), artist: (quoted[2] ?? '').trim() };
  const by = /^(.+?)\s+(?:by|par)\s+(.+)$/i.exec(s);
  if (by) return { title: by[1]!.trim(), artist: by[2]!.trim() };
  // YouTube convention: "Artist - Title".
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(s);
  if (dash) return { title: dash[2]!.trim(), artist: dash[1]!.trim() };
  return { title: s, artist: '' };
}

const cap = (s: string) => s.slice(0, MUSIC.textMax);

/** Parses what a guest typed or pasted into the song field. */
export function parseSongInput(text: string): ParsedSong {
  const raw = (text ?? '').trim();
  const m = URL_RE.exec(raw);
  if (!m) {
    const p = raw ? fromShareText(raw) : null;
    return { title: cap(p?.title ?? ''), artist: cap(p?.artist ?? ''), url: null, service: null, resolved: !!p?.title };
  }
  const url = m[0].replace(/[).,;!?]+$/, '').slice(0, MUSIC.urlMax);
  const service = serviceOf(url);
  const rest = (raw.slice(0, m.index) + ' ' + raw.slice(m.index + m[0].length)).trim();
  const p = (rest ? fromShareText(rest) : null) ?? fromLinkPath(url, service);
  return { title: cap(p?.title ?? ''), artist: cap(p?.artist ?? ''), url, service, resolved: !!p?.title };
}

/** The search string the player's music app gets (title first, then artist). */
export const searchQuery = (s: { title: string; artist: string }): string => `${s.title} ${s.artist}`.replace(/\s+/g, ' ').trim();
