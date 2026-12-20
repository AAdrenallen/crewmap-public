import { MUSIC } from './thresholds';
import { sameSong, type TrackRef } from './catalog';

/**
 * Crew music queue, host side (D92). Pure and immutable: every function returns a new queue.
 *
 * Fair order is round-robin across people: each person has their own FIFO, people sit in a stable rotation (the order
 * in which they first queued), and a round ends when everyone with a song waiting has had one played. Nobody gets a
 * second song in a round while someone else with a song queued has not had one. A person who joins mid-round is
 * appended to the rotation and plays in the current round; a person already served this round who queues again waits
 * for the next round (so removing and re-adding cannot jump the line). The host is a person like any other.
 */

export interface QueueItem {
  id: string;
  /** Device id of the person who queued it (the host checks this against the sender, never trusts the payload). */
  by: string;
  title: string;
  artist: string;
  /** Pasted share link, kept for display only. */
  url: string | null;
  /** D141: catalog identity when the song was picked from search. */
  ref?: TrackRef;
  /** Host clock when it was queued. */
  at: number;
}

export interface MusicQueue {
  /** Pending songs in the order they were queued (all people mixed). */
  items: QueueItem[];
  /** People in first-queued order. */
  rotation: string[];
  /** People who already had a song played in the current round. */
  served: string[];
  /** The song playing now (null = nothing from the queue). */
  current: QueueItem | null;
  /** Recent add times per person (rate limit). */
  adds: Record<string, number[]>;
}

export const emptyQueue = (): MusicQueue => ({ items: [], rotation: [], served: [], current: null, adds: {} });

export interface SongInput {
  title: string;
  artist: string;
  url?: string | null;
  ref?: TrackRef;
}

export type AddError = 'empty' | 'full' | 'userFull' | 'rate' | 'dup';

const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** Title/artist/link trimmed and capped; null when there is nothing to search for. */
export function cleanSong(input: SongInput): { title: string; artist: string; url: string | null; ref?: TrackRef } | null {
  const title = clip(input.title ?? '', MUSIC.textMax);
  const artist = clip(input.artist ?? '', MUSIC.textMax);
  const url = input.url ? clip(input.url, MUSIC.urlMax) || null : null;
  if (!title) return null;
  return input.ref ? { title, artist, url, ref: input.ref } : { title, artist, url };
}

export function addItem(q: MusicQueue, by: string, input: SongInput, id: string, now: number): { q: MusicQueue; error: AddError | null } {
  const song = cleanSong(input);
  if (!song) return { q, error: 'empty' };
  if (q.items.some((i) => i.id === id) || q.current?.id === id) return { q, error: 'dup' };
  // D141: the same song (normalized title + artist) pending or playing is refused, whoever suggested it.
  if (q.items.some((i) => sameSong(i, song)) || (q.current && sameSong(q.current, song))) return { q, error: 'dup' };
  if (q.items.length >= MUSIC.maxItems) return { q, error: 'full' };
  if (q.items.filter((i) => i.by === by).length >= MUSIC.maxPerUser) return { q, error: 'userFull' };
  const recent = (q.adds[by] ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= MUSIC.addsPerMin) return { q, error: 'rate' };
  const item: QueueItem = { id, by, ...song, at: now };
  return {
    q: {
      ...q,
      items: [...q.items, item],
      rotation: q.rotation.includes(by) ? q.rotation : [...q.rotation, by],
      adds: { ...q.adds, [by]: [...recent, now] },
    },
    error: null,
  };
}

/**
 * Removes a pending song. Guests may remove only their own (`actor` is the verified sender); the host may remove any.
 * The playing song is not removed here: the host skips it with `next`.
 */
export function removeItem(q: MusicQueue, id: string, actor: string, isHost: boolean): { q: MusicQueue; ok: boolean } {
  const it = q.items.find((i) => i.id === id);
  if (!it || (!isHost && it.by !== actor)) return { q, ok: false };
  return { q: { ...q, items: q.items.filter((i) => i.id !== id) }, ok: true };
}

/** Drops every pending song of one person (they left the session). */
export function removeUser(q: MusicQueue, by: string): MusicQueue {
  return q.items.some((i) => i.by === by) ? { ...q, items: q.items.filter((i) => i.by !== by) } : q;
}

function pickUser(items: QueueItem[], rotation: string[], served: string[]): { user: string; served: string[] } | null {
  const waiting = new Set(items.map((i) => i.by));
  if (waiting.size === 0) return null;
  const first = rotation.find((u) => waiting.has(u) && !served.includes(u));
  if (first) return { user: first, served };
  // Everyone waiting was served this round: a new round starts.
  const user = rotation.find((u) => waiting.has(u));
  return user ? { user, served: [] } : null;
}

/**
 * Starts the next song in fair order (also the host's skip: the skipped song counted as that person's turn).
 * Returns the queue with `current` set (null when nothing is waiting).
 */
export function next(q: MusicQueue): { q: MusicQueue; item: QueueItem | null } {
  const pick = pickUser(q.items, q.rotation, q.served);
  if (!pick) return { q: { ...q, current: null }, item: null };
  const item = q.items.find((i) => i.by === pick.user)!;
  return {
    q: { ...q, items: q.items.filter((i) => i.id !== item.id), served: [...pick.served, pick.user], current: item },
    item,
  };
}

/** The pending songs in the order `next` will play them. */
export function upcoming(q: MusicQueue): QueueItem[] {
  const out: QueueItem[] = [];
  let cur = q;
  for (;;) {
    const r = next(cur);
    if (!r.item) return out;
    out.push(r.item);
    cur = r.q;
  }
}
