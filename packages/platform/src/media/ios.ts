import { Linking } from 'react-native';
import type { MediaApp, MediaService } from '../contracts';
import { appleControl, appleMusic, appleNow, appleOnChange } from './iosMusic';

const IOS_PLAYERS: { pkg: string; label: string; scheme: string; searchUrl: ((q: string) => string) | null }[] = [
  { pkg: 'spotify', label: 'Spotify', scheme: 'spotify://', searchUrl: (q) => `spotify:search:${encodeURIComponent(q)}` },
  { pkg: 'music', label: 'Apple Music', scheme: 'music://', searchUrl: (q) => `music://music.apple.com/search?term=${encodeURIComponent(q)}` },
  { pkg: 'youtubemusic', label: 'YouTube Music', scheme: 'youtubemusic://', searchUrl: (q) => `youtubemusic://search?q=${encodeURIComponent(q)}` },
  // D141: detected and pickable; no documented search URL, so the app opens and the player picks the song there.
  { pkg: 'deezer', label: 'Deezer', scheme: 'deezer://', searchUrl: null },
  { pkg: 'amazonmusic', label: 'Amazon Music', scheme: 'amazonmusic://', searchUrl: null },
  { pkg: 'tidal', label: 'TIDAL', scheme: 'tidal://', searchUrl: null },
  { pkg: 'soundcloud', label: 'SoundCloud', scheme: 'soundcloud://', searchUrl: null },
  { pkg: 'pandora', label: 'Pandora', scheme: 'pandora://', searchUrl: null },
];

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
    if (!appleMusic || !appleDriven()) return [];
    return (await appleMusic.playlists()).map((p) => ({ id: p.id, title: p.title, subtitle: null, art: p.art, kind: 'media' as const, browsable: false, count: p.count }));
  },
  playItem: (pkg, kind, id) => {
    if (kind === 'open') {
      const want = pkg || preferredPkg || detected[0]?.pkg || 'music';
      const app = IOS_PLAYERS.find((p) => p.pkg === want);
      if (!app || !detected.some((d) => d.pkg === want)) return false;
      void Linking.openURL(app.scheme).catch(() => undefined);
      return true;
    }
    if (kind !== 'media' || !appleMusic || !appleDriven()) return false;
    void appleMusic.playPlaylist(id);
    return true;
  },
  playUri: async (_pkg, uri) => ((await Linking.openURL(uri).then(() => true).catch(() => false)) ? 'intent' : 'none'),
  appleMusic,
  // D149: iOS has no split screen for other apps; "open my player" launches the picked (else first found) app.
  openSplit: async (pkg) => {
    probeInstalled();
    const want = pkg ?? preferredPkg ?? detected[0]?.pkg ?? 'music';
    const app = IOS_PLAYERS.find((p) => p.pkg === want);
    if (!app) return 'none';
    return (await Linking.openURL(app.scheme).then(() => true).catch(() => false)) ? 'app' : 'none';
  },
  playSearch: (req) => {
    probeInstalled();
    const q = (req.query || `${req.title ?? ''} ${req.artist ?? ''}`).trim();
    if (!q) return 'none';
    const order = [
      ...(preferredPkg ? IOS_PLAYERS.filter((p) => p.pkg === preferredPkg) : []),
      ...IOS_PLAYERS.filter((p) => detected.some((d) => d.pkg === p.pkg) && p.pkg !== preferredPkg),
      ...IOS_PLAYERS.filter((p) => !detected.some((d) => d.pkg === p.pkg) && p.pkg !== preferredPkg),
    ];
    void (async () => {
      for (const p of order) {
        const can = await Linking.canOpenURL(p.scheme).catch(() => false);
        if (!can) continue;
        try {
          await Linking.openURL(p.searchUrl ? p.searchUrl(q) : p.scheme);
          return;
        } catch {
          // try next installed player
        }
      }
      await Linking.openURL(`https://music.apple.com/search?term=${encodeURIComponent(q)}`).catch(() => undefined);
    })();
    return 'intent';
  },
};
