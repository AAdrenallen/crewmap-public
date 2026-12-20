import { MUSIC } from './thresholds';

/**
 * Provider-neutral songs and pinned playlists for the crew music queue (D141).
 *
 * Guests search one keyless catalog that works for everyone without an app or a subscription: the iTunes Search API
 * (`https://itunes.apple.com/search`, no key, about 20 calls/min per client, official doc:
 * https://performance-partners.apple.com/search-api). A hit becomes a `TrackRef`: title, artist, album, length, art and
 * the Apple catalog id (`am`, which is also the Apple Music id). The ref rides inside the sealed queue op as an optional
 * field, so older builds keep reading title/artist and ignore it. The player's phone resolves the ref at play time:
 * each player tries the tiers of `planPlay` (D148, resolve.ts).
 */

/** Music apps a player can pick. `pkg` values are the Android package names; iOS uses its own scheme keys. */
export type ProviderId = 'spotify' | 'apple' | 'youtube' | 'deezer' | 'amazon' | 'tidal' | 'soundcloud' | 'pandora' | 'other';

export const PROVIDERS: { id: ProviderId; label: string; android: string | null; ios: string | null }[] = [
  { id: 'spotify', label: 'Spotify', android: 'com.spotify.music', ios: 'spotify' },
  { id: 'apple', label: 'Apple Music', android: 'com.apple.android.music', ios: 'music' },
  { id: 'youtube', label: 'YouTube Music', android: 'com.google.android.apps.youtube.music', ios: 'youtubemusic' },
  { id: 'deezer', label: 'Deezer', android: 'deezer.android.app', ios: 'deezer' },
  { id: 'amazon', label: 'Amazon Music', android: 'com.amazon.mp3', ios: 'amazonmusic' },
  { id: 'tidal', label: 'TIDAL', android: 'com.aspiro.tidal', ios: 'tidal' },
  { id: 'soundcloud', label: 'SoundCloud', android: 'com.soundcloud.android', ios: 'soundcloud' },
  { id: 'pandora', label: 'Pandora', android: 'com.pandora.android', ios: 'pandora' },
];

/** Provider of an installed app package / iOS scheme key; 'other' when unknown. */
export function providerOf(pkg: string | null | undefined): ProviderId {
  if (!pkg) return 'other';
  return PROVIDERS.find((p) => p.android === pkg || p.ios === pkg)?.id ?? 'other';
}

/**
 * Provider ids a song can carry (D148): `am` Apple catalog id (iTunes trackId), `sp` Spotify track id, `yt` YouTube
 * video id, `dz` Deezer, `td` TIDAL track id, `az` Amazon ASIN, `sc` SoundCloud `user/track` path. Each is checked
 * against a strict pattern before it goes into a URI or a URL.
 */
export type IdKey = 'am' | 'sp' | 'yt' | 'dz' | 'td' | 'az' | 'sc';

export const ID_PATTERNS: Record<IdKey, RegExp> = {
  am: /^\d{1,15}$/,
  sp: /^[A-Za-z0-9]{22}$/,
  yt: /^[A-Za-z0-9_-]{11}$/,
  dz: /^\d{1,15}$/,
  td: /^\d{1,15}$/,
  az: /^[A-Z0-9]{10}$/,
  sc: /^[a-z0-9_-]{1,80}\/[a-z0-9_-]{1,120}$/i,
};

export type TrackIds = Partial<Record<IdKey, string>>;

/** Only valid ids, unknown keys dropped; undefined when none. */
export function parseIds(raw: unknown): TrackIds | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const out: TrackIds = {};
  for (const k of Object.keys(ID_PATTERNS) as IdKey[]) {
    const v = o[k];
    if (typeof v === 'string' && ID_PATTERNS[k].test(v)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export interface TrackRef {
  album?: string;
  /** Length in ms. */
  dur?: number;
  /** Cover art (https only). */
  art?: string;
  /** Provider ids (D141 `am`; D148 the others). */
  ids?: TrackIds;
}

const str = (x: unknown, n: number): string => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const httpsUrl = (x: unknown): string | undefined =>
  typeof x === 'string' && /^https:\/\/[^\s]+$/i.test(x) && x.length <= MUSIC.urlMax ? x : undefined;

/** Validates a ref from the wire; undefined when absent or empty. Unknown keys are dropped. */
export function parseTrackRef(raw: unknown): TrackRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const r: TrackRef = {};
  const album = str(o.album, MUSIC.textMax);
  if (album) r.album = album;
  if (typeof o.dur === 'number' && Number.isFinite(o.dur) && o.dur > 0 && o.dur < 3 * 3_600_000) r.dur = Math.round(o.dur);
  const art = httpsUrl(o.art);
  if (art) r.art = art;
  const ids = parseIds(o.ids);
  if (ids) r.ids = ids;
  return Object.keys(r).length ? r : undefined;
}

/** Two refs for the same song merged: `a` wins on fields both have, ids are unioned (D148: link ids + catalog ids). */
export function mergeRefs(a: TrackRef | undefined, b: TrackRef | undefined): TrackRef | undefined {
  if (!a) return b;
  if (!b) return a;
  const ids = { ...b.ids, ...a.ids };
  return parseTrackRef({ ...b, ...a, ids });
}

export interface CatalogHit {
  title: string;
  artist: string;
  ref: TrackRef;
}

/** iTunes Search URL for songs (country = the user's region, 2 letters). */
export function catalogSearchUrl(term: string, country: string, limit: number = MUSIC.searchLimit): string {
  const c = /^[a-z]{2}$/i.test(country) ? country.toLowerCase() : 'us';
  const n = Math.max(1, Math.min(MUSIC.searchMax, Math.round(limit)));
  return `https://itunes.apple.com/search?media=music&entity=song&limit=${n}&country=${c}&term=${encodeURIComponent(term.trim().slice(0, MUSIC.textMax))}`;
}

/** iTunes lookup of one Apple catalog id in a storefront (D148: the player checks a guest's id in its own store). */
export function catalogLookupUrl(am: string, country: string): string | null {
  if (!ID_PATTERNS.am.test(am)) return null;
  const c = /^[a-z]{2}$/i.test(country) ? country.toLowerCase() : 'us';
  return `https://itunes.apple.com/lookup?entity=song&country=${c}&id=${am}`;
}

/** Catalog HTTP status → what the guest sees (D148): 403/429 = Apple's rate limit, wait; anything else = failed. */
export const catalogBusy = (status: number): boolean => status === 403 || status === 429 || status === 503;

/** Parses an iTunes Search response into hits (bad rows skipped, duplicates by title+artist dropped). */
export function parseCatalog(json: unknown): CatalogHit[] {
  const rows = (json as { results?: unknown })?.results;
  if (!Array.isArray(rows)) return [];
  const out: CatalogHit[] = [];
  const seen = new Set<string>();
  for (const x of rows) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    // A lookup may also return the album / artist wrapper rows (D148).
    if (o.wrapperType !== undefined && o.wrapperType !== 'track') continue;
    const title = str(o.trackName, MUSIC.textMax);
    const artist = str(o.artistName, MUSIC.textMax);
    if (!title) continue;
    const key = `${norm(title)}|${norm(artist)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ref = parseTrackRef({
      album: o.collectionName,
      dur: o.trackTimeMillis,
      art: typeof o.artworkUrl100 === 'string' ? o.artworkUrl100.replace('100x100', '300x300') : undefined,
      ids: { am: typeof o.trackId === 'number' ? String(o.trackId) : undefined },
    });
    out.push({ title, artist, ref: ref ?? {} });
  }
  return out;
}

/** Lowercase, accents and bracketed suffixes ("(Remastered 2011)", "- Live") removed: for duplicate checks. */
export function norm(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s*[([].*?[)\]]/g, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Same song already pending or playing (normalized title + artist): the host refuses a second copy. */
export function sameSong(a: { title: string; artist: string }, b: { title: string; artist: string }): boolean {
  return norm(a.title) === norm(b.title) && norm(a.artist) === norm(b.artist);
}

// --- pinned playlist -----------------------------------------------------------------------------------------------

/** The player's pinned playlist, shown to the crew. `id` = browse media id (Android) or null; `url` = share link. */
export interface PinnedPlaylist {
  app: ProviderId;
  title: string;
  art?: string;
  count?: number;
  id?: string;
  url?: string;
}

/** `local` = this phone's own stored pin: a file:// art and a browse id are kept; from the wire they are dropped. */
export function parsePinned(raw: unknown, local = false): PinnedPlaylist | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const title = str(o.title, MUSIC.textMax);
  const app = PROVIDERS.some((p) => p.id === o.app) ? (o.app as ProviderId) : 'other';
  if (!title) return undefined;
  const r: PinnedPlaylist = { app, title };
  const art = httpsUrl(o.art) ?? (local && typeof o.art === 'string' && o.art.startsWith('file://') ? o.art.slice(0, MUSIC.urlMax) : undefined);
  if (art) r.art = art;
  if (typeof o.count === 'number' && Number.isInteger(o.count) && o.count > 0 && o.count < 100_000) r.count = o.count;
  if (local && typeof o.id === 'string' && o.id && o.id.length <= MUSIC.urlMax) r.id = o.id;
  const url = httpsUrl(o.url);
  if (url) r.url = url;
  return r;
}

/** What goes on the wire to guests: no local file art, no browse id (they only mean something on the player's phone). */
export function wirePinned(p: PinnedPlaylist | null): PinnedPlaylist | undefined {
  if (!p) return undefined;
  const { id: _id, ...rest } = p;
  return parsePinned({ ...rest, art: p.art?.startsWith('https://') ? p.art : undefined });
}

/**
 * A pasted playlist share link: provider, and a title from the link slug when it has one (Apple Music
 * `/playlist/<slug>/pl.x`). Spotify playlist titles and art come from the keyless oEmbed endpoint
 * (`spotifyOembedUrl`). null = not a playlist link.
 */
export function parsePlaylistLink(text: string): { app: ProviderId; url: string; title: string } | null {
  const m = /\bhttps:\/\/[^\s<>"']+/i.exec(text);
  if (!m) return null;
  let u: URL;
  try {
    u = new URL(m[0]);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname;
  const url = m[0].slice(0, MUSIC.urlMax);
  if (host === 'open.spotify.com' && /\/playlist\/[A-Za-z0-9]+/.test(path)) return { app: 'spotify', url, title: '' };
  if (host === 'music.apple.com' && /\/playlist\//.test(path)) {
    const slug = /\/playlist\/([^/]+)\/pl\./.exec(path)?.[1] ?? '';
    return { app: 'apple', url, title: decodeSlug(slug) };
  }
  if (host === 'music.youtube.com' && u.searchParams.get('list')) return { app: 'youtube', url, title: '' };
  if (host === 'deezer.com' && /\/playlist\/\d+/.test(path)) return { app: 'deezer', url, title: '' };
  if (host === 'tidal.com' || host === 'listen.tidal.com') return /\/playlist\//.test(path) ? { app: 'tidal', url, title: '' } : null;
  if (host === 'soundcloud.com' && /\/sets\/([^/?]+)/.test(path)) {
    return { app: 'soundcloud', url, title: decodeSlug(/\/sets\/([^/?]+)/.exec(path)?.[1] ?? '') };
  }
  if (host === 'music.amazon.com' && /\/playlists\//.test(path)) return { app: 'amazon', url, title: '' };
  return null;
}

function decodeSlug(s: string): string {
  try {
    return str(decodeURIComponent(s).replace(/-/g, ' '), MUSIC.textMax);
  } catch {
    return '';
  }
}

/** Spotify's documented keyless oEmbed endpoint (https://developer.spotify.com/documentation/embeds/reference/oembed). */
export const spotifyOembedUrl = (url: string): string => `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`;

/** Title + thumbnail from an oEmbed response. */
export function parseOembed(json: unknown): { title: string; art?: string } | null {
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  const title = str(o.title, MUSIC.textMax);
  return title ? { title, art: httpsUrl(o.thumbnail_url) } : null;
}
