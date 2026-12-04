import { buildPostcard, type PostcardScene, type PostcardSong } from '@crewmap/shared/trips';
import { t } from '@crewmap/shared/i18n';
import { DEFAULT_CAR } from '@crewmap/shared/avatar';
import * as db from './db';
import { recordError } from './errorLog';
import { friendFixesBetween } from './memories';
import { useMusic } from './musicQueue';
import { useApp } from './store';

/**
 * 3D postcard (D112), app side. Keeps a small log of the crew music queue's queued text (never the music app's own
 * now-playing info) so a postcard can name the drive's top song, and assembles a scene from my saved drive plus the
 * crewmate fixes this phone already recorded for memories (exact precision only, D68).
 */

const SONG_KEY = 'postcard.songs';
const SONG_MAX = 200;
const SONG_KEEP_MS = 3 * 86_400_000;

let songs: (PostcardSong & { id: string })[] = [];
let unsub: (() => void) | null = null;
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function note(id: string, title: string, artist: string, at: number): boolean {
  if (!title.trim() || songs.some((s) => s.id === id)) return false;
  songs.push({ id, title, ...(artist.trim() ? { artist } : {}), at });
  return true;
}

function persistSoon(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const cutoff = Date.now() - SONG_KEEP_MS;
    songs = songs.filter((s) => s.at >= cutoff).slice(-SONG_MAX);
    void db.kvSet(SONG_KEY, songs).catch((e: unknown) => recordError('js', e));
  }, 2_000);
}

/** Starts logging queued songs (idempotent; a store listener only, no timer while nothing changes). */
export function startSongLog(): void {
  if (unsub) return;
  if (!loaded) {
    loaded = true;
    void db.kvGet<typeof songs>(SONG_KEY, []).then(
      (s) => {
        const seen = new Set(s.map((x) => x.id));
        songs = [...s, ...songs.filter((x) => !seen.has(x.id))].slice(-SONG_MAX);
      },
      () => undefined,
    );
  }
  unsub = useMusic.subscribe((m, prev) => {
    if (m.host === prev.host && m.guests === prev.guests) return;
    const now = Date.now();
    let added = false;
    const cur = m.host?.queue.current;
    if (cur) added = note(cur.id, cur.title, cur.artist, cur.at) || added;
    for (const it of m.host?.queue.items ?? []) added = note(it.id, it.title, it.artist, it.at) || added;
    for (const g of m.guests) for (const s of [g.cur, ...g.up]) if (s) added = note(s.id, s.title, s.artist, now) || added;
    if (added) persistSoon();
  });
}

/** Forgets the log (account wipe). */
export function resetSongLog(): void {
  unsub?.();
  unsub = null;
  loaded = false;
  songs = [];
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
}

export type PostcardSource = { trip: string } | { from: number; with: string[] };

/** The scene for a saved drive, or for my drive that overlaps a convoy session; null when there is none yet. */
export async function loadPostcard(src: PostcardSource, title: (startedAt: number) => string): Promise<PostcardScene | null> {
  let tripId: string | null = 'trip' in src ? src.trip : null;
  if (!tripId && 'from' in src) {
    const rows = await db.tripSummaries(src.from - 3 * 3_600_000);
    // Pick the trip whose start is closest to the convoy start among trips ending after convoy start.
    const hits = rows.filter((r) => r.endedAt >= src.from);
    hits.sort((a, b) => Math.abs(a.startedAt - src.from) - Math.abs(b.startedAt - src.from));
    tripId = hits[0]?.id ?? null;
  }
  if (!tripId) return null;
  const trip = await db.loadTrip(tripId);
  if (!trip || trip.points.length < 2) return null;
  const slack = 5 * 60_000;
  const fixes = await friendFixesBetween(trip.startedAt - slack, trip.endedAt + slack);
  const st = useApp.getState();
  const me = st.me;
  const only = 'with' in src ? new Set(src.with) : null;
  const crew = Object.entries(fixes)
    .filter(([id]) => !only || only.has(id))
    .map(([id, f]) => {
      const p = st.allFriends[id]?.profile;
      return { id, name: p?.name ?? '—', rideId: (p?.car ?? DEFAULT_CAR).model, avatarId: id, fixes: f };
    });
  return buildPostcard({
    trip: { startedAt: trip.startedAt, endedAt: trip.endedAt, distanceM: trip.distanceM, durationS: trip.durationS, points: trip.points },
    me: { id: me?.deviceId ?? 'me', name: t('mem.you'), rideId: (me?.car ?? DEFAULT_CAR).model, avatarId: me?.deviceId ?? 'me' },
    crew,
    songs,
    title: title(trip.startedAt),
  });
}
