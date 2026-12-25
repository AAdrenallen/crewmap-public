import type { MediaAction, MediaBrowseItem, MediaOpenResult, MediaService, NowPlaying } from '../contracts';
import { native, type NativeNowPlaying } from '../native';
import { BrowseError } from './browseError';

const toNow = (e: NativeNowPlaying | null): NowPlaying | null =>
  e
    ? {
        pkg: e.pkg,
        app: e.app ?? null,
        title: e.title ?? null,
        artist: e.artist ?? null,
        art: e.art ?? null,
        playing: !!e.playing,
        canPrev: !!e.canPrev,
        canNext: !!e.canNext,
        canNextPlaylist: !!e.canNextPlaylist,
        durationMs: typeof e.duration === 'number' && e.duration > 0 ? e.duration : null,
      }
    : null;

let watchers = 0;

/**
 * Kotlin `MediaBridge`: MediaSessionManager.getActiveSessions with the NavStatusListener component (Notification
 * Access). Session callbacks run only while someone subscribes. Track info stays in memory on this device.
 */
export const androidMedia: MediaService = {
  hasAccess: () => native.mediaHasAccess(),
  installed: () => native.mediaInstalled(),
  preferred: () => native.mediaPreferred(),
  setPreferred: (pkg) => native.mediaSetPreferred(pkg),
  current: () => toNow(native.mediaCurrent()),
  onChange: (cb) => {
    const sub = native.addListener('onMedia', (e) => cb(e.none ? null : toNow(e)));
    if (watchers++ === 0) native.mediaStart();
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      sub.remove();
      if (--watchers === 0) native.mediaStop();
    };
  },
  control: (action: MediaAction) => native.mediaControl(action),
  browse: async (pkg, parentId) => {
    if (typeof native.mediaBrowse !== 'function') return [];
    const raw = (await native.mediaBrowse(pkg ?? null, parentId ?? null)) ?? [];
    const items = raw
      .filter((x) => x.kind !== 'failed')
      .map((x) => ({
        id: x.id,
        title: x.title,
        subtitle: x.subtitle ?? null,
        art: x.art ?? null,
        kind: (x.kind === 'queue' || x.kind === 'folder' || x.kind === 'search' ? x.kind : 'media') as MediaBrowseItem['kind'],
        browsable: !!x.browsable,
      }));
    // MediaBridge.kt marks a player that refused, failed or took too long; its queue items still come along.
    if (items.length < raw.length) throw new BrowseError(items);
    return items;
  },
  playItem: (pkg, kind, id) => {
    if (typeof native.mediaPlayItem !== 'function') return false;
    try {
      return native.mediaPlayItem(pkg, kind, id);
    } catch {
      return false;
    }
  },
  playSearch: (song, pkg) => {
    try {
      if (typeof native.mediaPlaySearch === 'function') {
        const r = native.mediaPlaySearch(pkg ?? null, song.query, song.title || null, song.artist || null);
        return r === 'session' || r === 'intent' ? r : 'none';
      }
      // Dev client built before D92: plain-query play-from-search through the older bridge (no title/artist extras).
      if (typeof native.mediaPlayItem === 'function') return native.mediaPlayItem(pkg ?? null, 'search', song.query) ? 'session' : 'none';
    } catch {
      // fall through
    }
    return 'none';
  },
  playUri: async (pkg, uri) => {
    // D148: binaries built before D148 have no 'uri' kind in mediaPlayItem (it returns false): the caller falls back.
    if (typeof native.mediaPlayItem !== 'function') return 'none';
    try {
      return native.mediaPlayItem(pkg ?? null, 'uri', uri) ? 'intent' : 'none';
    } catch {
      return 'none';
    }
  },
  appleMusic: null,
  openSplit: async (pkg) => {
    const r = await native.mediaOpenSplit(pkg ?? null);
    return (r === 'split' || r === 'app' ? r : 'none') satisfies MediaOpenResult;
  },
};
