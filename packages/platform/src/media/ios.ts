import { Linking } from 'react-native';
import type { MediaApp, MediaService } from '../contracts';

const IOS_PLAYERS: { pkg: string; label: string; scheme: string; searchUrl: (q: string) => string }[] = [
  { pkg: 'spotify', label: 'Spotify', scheme: 'spotify://', searchUrl: (q) => `spotify:search:${encodeURIComponent(q)}` },
  { pkg: 'music', label: 'Apple Music', scheme: 'music://', searchUrl: (q) => `music://music.apple.com/search?term=${encodeURIComponent(q)}` },
  { pkg: 'youtubemusic', label: 'YouTube Music', scheme: 'youtubemusic://', searchUrl: (q) => `youtubemusic://search?q=${encodeURIComponent(q)}` },
];

let preferredPkg: string | null = null;
let detected: MediaApp[] = [{ pkg: 'music', label: 'Apple Music' }];
let probed = false;

function probeInstalled(): void {
  if (probed) return;
  probed = true;
  void Promise.all(
    IOS_PLAYERS.map(async (p) => ((await Linking.canOpenURL(p.scheme).catch(() => false)) ? { pkg: p.pkg, label: p.label } : null)),
  ).then((list) => {
    const found = list.filter((x): x is MediaApp => x !== null);
    if (found.length > 0) detected = found;
  });
}

/**
 * iOS Media adapter for Crew Music Queue hosting (D92):
 * Opens tracks in Spotify, Apple Music, or YouTube Music via URL schemes; manual Next advances the queue
 * since iOS sandboxes third-party playback sessions.
 */
export const iosMedia: MediaService = {
  hasAccess: () => false,
  installed: () => {
    probeInstalled();
    return detected;
  },
  preferred: () => preferredPkg,
  setPreferred: (pkg) => {
    preferredPkg = pkg;
  },
  current: () => null,
  onChange: () => () => undefined,
  control: () => false,
  browse: async () => [],
  playItem: () => false,
  openSplit: async () => 'none',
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
          await Linking.openURL(p.searchUrl(q));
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
