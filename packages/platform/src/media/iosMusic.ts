import { requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { AppleMusicPlayer, MediaAction, NowPlaying } from '../contracts';

/** D148: `ios/CrewmapMusicModule.swift` (systemMusicPlayer). null on binaries built before D148 and in tests. */
interface CrewmapMusicNative {
  auth(): 'granted' | 'denied' | 'undetermined';
  requestAuth(): Promise<'granted' | 'denied' | 'undetermined'>;
  playStoreId(id: string, mode: 'now' | 'next'): Promise<boolean>;
  playlists(): Promise<{ id: string; title: string; count: number; art?: string | null }[]>;
  playPlaylist(id: string): Promise<boolean>;
  nowPlaying(): Promise<NativeMusicNow | null>;
  control(action: string): Promise<boolean>;
  addListener(event: 'onMusic', cb: (e: NativeMusicNow & { none?: boolean }) => void): EventSubscription;
}

interface NativeMusicNow {
  title?: string;
  artist?: string;
  art?: string | null;
  duration?: number;
  playing?: boolean;
}

const mod = requireOptionalNativeModule<CrewmapMusicNative>('CrewmapMusic');

const toNow = (e: NativeMusicNow | null | undefined): NowPlaying | null =>
  e
    ? {
        pkg: 'music',
        app: 'Apple Music',
        title: e.title ?? null,
        artist: e.artist ?? null,
        art: e.art ?? null,
        playing: !!e.playing,
        canPrev: true,
        canNext: true,
        canNextPlaylist: false,
        durationMs: typeof e.duration === 'number' && e.duration > 0 ? Math.round(e.duration) : null,
      }
    : null;

const safe = async <T>(f: () => Promise<T>, d: T): Promise<T> => {
  try {
    return await f();
  } catch {
    return d;
  }
};

export const appleMusic: AppleMusicPlayer | null = mod
  ? {
      auth: () => {
        try {
          return mod.auth();
        } catch {
          return 'denied';
        }
      },
      requestAuth: () => safe(() => mod.requestAuth(), 'denied' as const),
      playStoreId: (id, mode) => safe(() => mod.playStoreId(id, mode), false),
      // Not `safe`: a failed read must not look like an empty library.
      playlists: async () => (await mod.playlists()).map((p) => ({ id: p.id, title: p.title, count: p.count, art: p.art ?? null })),
      playPlaylist: (id) => safe(() => mod.playPlaylist(id), false),
    }
  : null;

/** Last known Music now-playing (the module is main-thread async; `current()` must stay synchronous). */
let last: NowPlaying | null = null;
let refreshing = false;
let refreshGen = 0;

const listeners = new Set<(np: NowPlaying | null) => void>();
let nativeSub: { remove(): void } | null = null;

function sameNow(a: NowPlaying | null, b: NowPlaying | null): boolean {
  return (
    a?.title === b?.title &&
    a?.artist === b?.artist &&
    a?.art === b?.art &&
    a?.playing === b?.playing &&
    a?.durationMs === b?.durationMs
  );
}

function refresh(): void {
  if (!mod || refreshing) return;
  refreshing = true;
  const gen = refreshGen;
  void mod
    .nowPlaying()
    .then((e) => {
      if (gen !== refreshGen) return;
      const next = toNow(e);
      if (sameNow(next, last)) return;
      last = next;
      for (const cb of [...listeners]) cb(last);
    })
    .catch(() => undefined)
    .finally(() => {
      refreshing = false;
    });
}

/** Now playing in the Music app (null without the module or nothing loaded); refreshed in the background. */
export function appleNow(): NowPlaying | null {
  refresh();
  return last;
}

export function appleOnChange(cb: (np: NowPlaying | null) => void): () => void {
  if (!mod) return () => undefined;
  const listener = (np: NowPlaying | null) => cb(np);
  listeners.add(listener);
  if (!nativeSub) {
    nativeSub = mod.addListener('onMusic', (e) => {
      refreshGen++;
      last = e.none ? null : toNow(e);
      for (const fn of [...listeners]) fn(last);
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && nativeSub) {
      nativeSub.remove();
      nativeSub = null;
    }
  };
}

export function appleControl(action: MediaAction): boolean {
  if (!mod || action === 'nextPlaylist') return false;
  void mod.control(action).catch(() => false);
  return true;
}
