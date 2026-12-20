import { MUSIC } from './thresholds';
import { catalogLookupUrl, ID_PATTERNS, type ProviderId, type TrackIds } from './catalog';
import { fromShareText } from './links';

/**
 * A pasted song link from any music service, read offline into a provider id (D148), plus the one keyless,
 * documented endpoint (if any) that gives its title and art. Guests need no app, account or key:
 * - Apple Music / iTunes: iTunes lookup by id (https://performance-partners.apple.com/search-api).
 * - Spotify: oEmbed (https://developer.spotify.com/documentation/embeds/reference/oembed): title + art, no artist.
 * - YouTube / YouTube Music: oEmbed (https://oembed.com provider list, `youtube.com/oembed`): video title + channel.
 * - SoundCloud: oEmbed (https://developers.soundcloud.com/docs/oembed): "Title by Artist" + author.
 * - Deezer, TIDAL, Amazon Music: no keyless documented metadata endpoint: the id is kept and the guest types or
 *   searches the title.
 * Short links (spotify.link, deezer.page.link, on.soundcloud.com, youtu.be is not short) are expanded by fetching
 * them once and reading the final URL.
 */

export interface SongLink {
  provider: ProviderId;
  /** The cleaned link (kept for display and for opening the exact song). */
  url: string;
  ids: TrackIds;
  /** A short link that must be expanded (fetch, read `response.url`) before it says anything. */
  short?: boolean;
  /** Keyless metadata endpoint for this link, if one exists. */
  meta?: { kind: 'oembed' | 'itunes'; url: string };
}

const SHORT_HOSTS = ['spotify.link', 'spoti.fi', 'deezer.page.link', 'link.deezer.com', 'on.soundcloud.com', 'music.amazon.com/share'];

/** First https link in a pasted text, trailing punctuation removed. */
export function firstLink(text: string): string | null {
  const m = /\bhttps?:\/\/[^\s<>"']+/i.exec(text ?? '');
  if (m) return m[0].replace(/[).,;!?]+$/, '').slice(0, MUSIC.urlMax);
  const u = /\bspotify:track:[A-Za-z0-9]{22}\b/.exec(text ?? '');
  return u ? u[0] : null;
}

const ok = (k: keyof typeof ID_PATTERNS, v: string | null | undefined): string | undefined => (v && ID_PATTERNS[k].test(v) ? v : undefined);

/** Reads a song link; null when it is not a song link of a known service (playlists, albums and artists are not songs). */
export function parseSongLink(text: string, country = 'us'): SongLink | null {
  const raw = firstLink(text);
  if (!raw) return null;
  const uri = /^spotify:track:([A-Za-z0-9]{22})$/.exec(raw);
  if (uri) return spotify(`https://open.spotify.com/track/${uri[1]}`, uri[1]!);
  let u: URL;
  try {
    u = new URL(raw.replace(/^http:/i, 'https:'));
  } catch {
    return null;
  }
  const url = u.toString().slice(0, MUSIC.urlMax);
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  if (SHORT_HOSTS.some((h) => (h.includes('/') ? `${host}${u.pathname}`.startsWith(h) : host === h))) {
    const provider: ProviderId = host.includes('spotif') ? 'spotify' : host.includes('deezer') ? 'deezer' : host.includes('soundcloud') ? 'soundcloud' : 'amazon';
    return { provider, url, ids: {}, short: true };
  }
  if (host === 'open.spotify.com') {
    // /track/<id> or /intl-xx/track/<id>
    const i = parts.indexOf('track');
    const id = ok('sp', i >= 0 ? parts[i + 1] : undefined);
    return id ? spotify(url, id) : null;
  }
  if (host === 'music.apple.com' || host === 'itunes.apple.com' || host === 'geo.music.apple.com') {
    // /<cc>/album/<slug>/<albumId>?i=<trackId>  or  /<cc>/song/<slug>/<id>  or  /<cc>/song/<id>
    let id = ok('am', u.searchParams.get('i'));
    if (!id && parts.includes('song')) id = ok('am', parts[parts.length - 1]?.replace(/^id/, ''));
    if (!id) return null;
    const lookup = catalogLookupUrl(id, country);
    return { provider: 'apple', url, ids: { am: id }, ...(lookup ? { meta: { kind: 'itunes' as const, url: lookup } } : {}) };
  }
  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtu.be') {
    const id = ok('yt', host === 'youtu.be' ? parts[0] : parts[0] === 'shorts' ? parts[1] : u.searchParams.get('v'));
    if (!id) return null;
    const watch = `https://www.youtube.com/watch?v=${id}`;
    return { provider: 'youtube', url, ids: { yt: id }, meta: { kind: 'oembed', url: `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}` } };
  }
  if (host === 'deezer.com') {
    const i = parts.indexOf('track');
    const id = ok('dz', i >= 0 ? parts[i + 1] : undefined);
    return id ? { provider: 'deezer', url, ids: { dz: id } } : null;
  }
  if (host === 'tidal.com' || host === 'listen.tidal.com') {
    const i = parts.indexOf('track');
    const id = ok('td', i >= 0 ? parts[i + 1] : undefined);
    return id ? { provider: 'tidal', url, ids: { td: id } } : null;
  }
  if (host.startsWith('music.amazon.')) {
    const id = ok('az', u.searchParams.get('trackAsin') ?? (parts[0] === 'tracks' ? parts[1] : undefined));
    return id ? { provider: 'amazon', url, ids: { az: id } } : null;
  }
  if (host === 'soundcloud.com') {
    if (parts.length !== 2 || ['discover', 'search', 'you', 'stream', 'charts'].includes(parts[0]!)) return null;
    const id = ok('sc', `${parts[0]}/${parts[1]}`);
    if (!id) return null;
    const clean = `https://soundcloud.com/${id}`;
    return { provider: 'soundcloud', url: clean, ids: { sc: id }, meta: { kind: 'oembed', url: `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(clean)}` } };
  }
  return null;
}

function spotify(url: string, id: string): SongLink {
  const clean = `https://open.spotify.com/track/${id}`;
  return { provider: 'spotify', url, ids: { sp: id }, meta: { kind: 'oembed', url: `https://open.spotify.com/oembed?url=${encodeURIComponent(clean)}` } };
}

const s = (x: unknown): string => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, MUSIC.textMax) : '');

/** YouTube channel names around the artist ("Queen - Topic", "QueenVEVO", "Queen Official"). */
const channelArtist = (a: string): string => a.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').replace(/\s+Official$/i, '').trim();

/** YouTube video-title decorations ("(Official Video)", "[Lyrics]", "| 4K"). */
const videoTitle = (t: string): string =>
  t
    .replace(/\s*[([][^)\]]*(official|video|audio|lyric|visuali[sz]er|hd|4k|mv|clip)[^)\]]*[)\]]/gi, '')
    .replace(/\s*\|.*$/, '')
    .trim();

/** Title / artist / art from an oEmbed response of the link's provider; null when it has no title. */
export function parseSongMeta(provider: ProviderId, json: unknown): { title: string; artist: string; art?: string } | null {
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  const title = s(o.title);
  if (!title) return null;
  const art = typeof o.thumbnail_url === 'string' && /^https:\/\/\S+$/.test(o.thumbnail_url) && o.thumbnail_url.length <= MUSIC.urlMax ? o.thumbnail_url : undefined;
  const author = s(o.author_name);
  const withArt = <T extends object>(x: T) => (art ? { ...x, art } : x);
  if (provider === 'youtube') {
    const clean = videoTitle(title);
    const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(clean);
    if (dash) return withArt({ title: dash[2]!.trim(), artist: dash[1]!.trim() });
    return withArt({ title: clean, artist: channelArtist(author) });
  }
  if (provider === 'soundcloud') {
    const p = fromShareText(title);
    return withArt({ title: p?.title || title, artist: p?.artist || author });
  }
  // Spotify oEmbed gives the track name only.
  return withArt({ title, artist: '' });
}

/** The exact-song link the player's phone can open for its own app (the OS routes it to the installed app). */
export function exactLink(provider: ProviderId, ids: TrackIds | undefined, country: string): string | null {
  if (!ids) return null;
  const c = /^[a-z]{2}$/i.test(country) ? country.toLowerCase() : 'us';
  switch (provider) {
    case 'spotify':
      return ids.sp ? `spotify:track:${ids.sp}` : null;
    case 'apple':
      return ids.am ? `https://music.apple.com/${c}/song/${ids.am}` : null;
    case 'youtube':
      return ids.yt ? `https://music.youtube.com/watch?v=${ids.yt}` : null;
    case 'deezer':
      return ids.dz ? `https://www.deezer.com/track/${ids.dz}` : null;
    case 'tidal':
      return ids.td ? `https://tidal.com/browse/track/${ids.td}` : null;
    case 'amazon':
      return ids.az ? `https://music.amazon.com/tracks/${ids.az}` : null;
    case 'soundcloud':
      return ids.sc ? `https://soundcloud.com/${ids.sc}` : null;
    default:
      return null;
  }
}
