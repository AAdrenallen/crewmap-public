import { Linking } from 'react-native';
import { providerOf, searchLink } from '@crewmap/shared/music';
import type { MediaApp, MediaService } from '../contracts';
import { BrowseError } from './browseError';
import { appleControl, appleMusic, appleNow, appleOnChange } from './iosMusic';

const IOS_PLAYERS: { pkg: string; label: string; scheme: string }[] = [
  { pkg: 'spotify', label: 'Spotify', scheme: 'spotify://' },
  { pkg: 'music', label: 'Apple Music', scheme: 'music://' },
  { pkg: 'youtubemusic', label: 'YouTube Music', scheme: 'youtubemusic://' },
  { pkg: 'deezer', label: 'Deezer', scheme: 'deezer://' },
  { pkg: 'amazonmusic', label: 'Amazon Music', scheme: 'amazonmusic://' },
  { pkg: 'tidal', label: 'TIDAL', scheme: 'tidal://' },
  { pkg: 'soundcloud', label: 'SoundCloud', scheme: 'soundcloud://' },
  { pkg: 'pandora', label: 'Pandora', scheme: 'pandora://' },
];

const deviceRegion = (): string => {
  try {
    const loc = Intl.DateTimeFormat().resolvedOptions().locale;
    const m = /[-_]([A-Z]{2})\b/.exec(loc);
    return m ? m[1]!.toLowerCase() : 'us';
  } catch {
    return 'us';
  }
};

const playerSearchUrl = (pkg: string, query: string): string | null => searchLink(providerOf(pkg), query, deviceRegion(), 'ios');

const ALLOWED_MUSIC_HOSTS = new Set([
  'open.spotify.com',
  'music.apple.com',
  'music.youtube.com',
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'deezer.com',
  'www.deezer.com',
  'music.amazon.com',
  'listen.tidal.com',
  'tidal.com',
  'soundcloud.com',
  'm.soundcloud.com',
  'pandora.com',
  'www.pandora.com',
  'song.link',
  'odesli.co',
]);

const sanitizeMusicUri = (uri: string): string | null => {
  const clean = uri.trim();
  if (/^spotify:(track|album|playlist|search):[A-Za-z0-9_:%+.-]+$/i.test(clean)) return clean;
  try {
    const u = new URL(clean);
    if (u.protocol === 'https:' && ALLOWED_MUSIC_HOSTS.has(u.hostname.toLowerCase())) return clean;
  } catch {
    return null;
  }
  return null;
};

let preferredPkg: string | null = null;
let detected: MediaApp[] = [{ pkg: 'music', label: 'Apple Music' }];
let probed = false;
const appListeners = new Set<(apps: MediaApp[]) => void>();

function probeInstalled(): void {
  if (probed) return;
  probed = true;
  void Promise.all(
    IOS_PLAYERS.map(async (p) => ((await Linking.canOpenURL(p.scheme).catch(() => false)) ? { pkg: p.pkg, label: p.label } : null)),
  ).then((list) => {
    const found = list.filter((x): x is MediaApp => x !== null);
    if (found.length > 0) {
      detected = found;
      for (const cb of appListeners) cb(detected);
    }
  });
}

/** D148: the Music app is the player (preferred, or Automatic) and the Swift module has library access. */
const appleDriven = (): boolean => !!appleMusic && (preferredPkg === null || preferredPkg === 'music') && appleMusic.auth() === 'granted';

/**
 * iOS Media adapter for Crew Music Queue hosting (D92, D148):
 * Apple Music with the CrewmapMusic Swift module: now playing, track ends, controls, library playlists and exact
 * catalog songs through systemMusicPlayer. Other apps: URL schemes / links (foreground only); manual Next, since iOS
 * sandboxes third-party playback sessions.
 */
export const iosMedia: MediaService = {
  hasAccess: () => appleDriven(),
  installed: () => {
    probeInstalled();
    return detected;
  },
  onAppsChange: (cb) => {
    appListeners.add(cb);
    if (probed) cb(detected);
    else probeInstalled();
    return () => appListeners.delete(cb);
  },
  preferred: () => preferredPkg,
  setPreferred: (pkg) => {
    preferredPkg = pkg;
  },
  current: () => (appleDriven() ? appleNow() : null),
  // Only while the Music app is the player: another app picked must not see Music events.
  onChange: (cb) => appleOnChange((np) => cb(appleDriven() ? np : null)),
  control: (action) => (appleDriven() ? appleControl(action) : false),
  browse: async () => {
    if (!appleMusic || !appleDriven()) throw new BrowseError([]);
    return (await appleMusic.playlists()).map((p) => ({ id: p.id, title: p.title, subtitle: null, art: p.art, kind: 'media' as const, browsable: false, count: p.count }));
  },
  playItem: (pkg, kind, id) => {
    if (kind === 'open') {
      probeInstalled();
      const want = pkg || preferredPkg || detected[0]?.pkg || 'music';
      const app = IOS_PLAYERS.find((p) => p.pkg === want);
      if (!app || (probed && !detected.some((d) => d.pkg === want))) return false;
      void Linking.canOpenURL(app.scheme)
        .then((can) => (can ? Linking.openURL(app.scheme) : undefined))
        .catch(() => undefined);
      return true;
    }
    if (kind === 'search') {
      return iosMedia.playSearch({ query: id, title: id, artist: '' }, pkg) !== 'none';
    }
    if (kind !== 'media' || !appleMusic || !appleDriven()) return false;
    void appleMusic.playPlaylist(id);
    return true;
  },
  playUri: async (_pkg, uri) => {
    const clean = sanitizeMusicUri(uri);
    if (!clean) return 'none';
    return (await Linking.openURL(clean).then(() => true).catch(() => false)) ? 'intent' : 'none';
  },
  appleMusic,
  // D149: iOS has no split screen for other apps; "open my player" launches the picked (else first found) app.
  openSplit: async (pkg) => {
    probeInstalled();
    const want = pkg ?? preferredPkg ?? detected[0]?.pkg ?? 'music';
    const app = IOS_PLAYERS.find((p) => p.pkg === want);
    if (!app) return 'none';
    const can = await Linking.canOpenURL(app.scheme).catch(() => false);
    if (!can) return 'none';
    return (await Linking.openURL(app.scheme).then(() => true).catch(() => false)) ? 'app' : 'none';
  },
  playSearch: (req, pkg) => {
    probeInstalled();
    const q = (req.query || `${req.title ?? ''} ${req.artist ?? ''}`).trim();
    if (!q) return 'none';
    const firstPkg = pkg ?? preferredPkg;
    const seen = new Set<string>();
    const order = [
      ...(firstPkg ? IOS_PLAYERS.filter((p) => p.pkg === firstPkg) : []),
      ...(preferredPkg && preferredPkg !== firstPkg ? IOS_PLAYERS.filter((p) => p.pkg === preferredPkg) : []),
      ...IOS_PLAYERS.filter((p) => detected.some((d) => d.pkg === p.pkg)),
      ...IOS_PLAYERS,
    ].filter((p) => {
      if (seen.has(p.pkg)) return false;
      seen.add(p.pkg);
      return true;
    });
    void (async () => {
      for (const p of order) {
        const url = playerSearchUrl(p.pkg, q);
        const can = await Linking.canOpenURL(p.scheme).catch(() => false);
        if (!can) continue;
        try {
          await Linking.openURL(url ?? p.scheme);
          return;
        } catch {
          // try next installed player
        }
      }
      await Linking.openURL(`https://music.apple.com/${deviceRegion()}/search?term=${encodeURIComponent(q)}`).catch(() => undefined);
    })();
    return 'intent';
  },
};
