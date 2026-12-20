import { MUSIC } from './thresholds';
import { addItem, cleanSong, emptyQueue, next, removeItem, removeUser, upcoming, type AddError, type MusicQueue, type QueueItem } from './queue';
import type { MusicOp, WireSong } from './ops';
import { PROVIDERS, parsePinned, parseTrackRef, wirePinned, type PinnedPlaylist, type ProviderId, type TrackRef } from './catalog';

/**
 * Crew music queue sessions (D92). The host phone owns the queue; guests hold a read-only copy from the latest
 * snapshot. Every check uses the verified sender id: only the host's snapshots count, only invited crewmates join,
 * only joined guests add, and a guest removes only their own songs.
 */

// --- host ---------------------------------------------------------------------------------------------------------

export interface HostSession {
  s: string;
  /** The host's own device id (a participant like any guest). */
  me: string;
  queue: MusicQueue;
  /** Crewmates who were told about the queue and may join. */
  invited: string[];
  /** Joined guests: they receive snapshots. */
  guests: string[];
  seq: number;
  /** D141: the player's music app and pinned playlist, shown to guests. */
  app?: ProviderId;
  pin?: PinnedPlaylist | null;
}

export const startHosting = (s: string, me: string, invited: string[]): HostSession => ({
  s,
  me,
  queue: emptyQueue(),
  invited: invited.filter((x) => x !== me),
  guests: [],
  seq: 0,
});

export type HostEffect =
  | { kind: 'none' }
  /** Queue or guest list changed: send a snapshot to every guest. */
  | { kind: 'changed' }
  /** A guest joined: everyone gets the snapshot (the new guest first). */
  | { kind: 'joined'; who: string }
  | { kind: 'rejected'; who: string; error: AddError | 'notGuest' | 'notInvited' | 'full' | 'notOwner' };

export function hostReceive(h: HostSession, from: string, op: MusicOp, now: number): { h: HostSession; effect: HostEffect } {
  if (op.s !== h.s || from === h.me) return { h, effect: { kind: 'none' } };
  switch (op.op) {
    case 'join': {
      if (h.guests.includes(from)) return { h, effect: { kind: 'joined', who: from } };
      if (!h.invited.includes(from)) return { h, effect: { kind: 'rejected', who: from, error: 'notInvited' } };
      if (h.guests.length >= MUSIC.maxGuests) return { h, effect: { kind: 'rejected', who: from, error: 'full' } };
      return { h: { ...h, guests: [...h.guests, from] }, effect: { kind: 'joined', who: from } };
    }
    case 'leave':
      if (!h.guests.includes(from)) return { h, effect: { kind: 'none' } };
      return { h: { ...h, guests: h.guests.filter((g) => g !== from), queue: removeUser(h.queue, from) }, effect: { kind: 'changed' } };
    case 'add': {
      if (!h.guests.includes(from)) return { h, effect: { kind: 'rejected', who: from, error: 'notGuest' } };
      const r = addItem(h.queue, from, op.song, op.song.id, now);
      if (r.error) return { h, effect: { kind: 'rejected', who: from, error: r.error } };
      return { h: { ...h, queue: r.q }, effect: { kind: 'changed' } };
    }
    case 'remove': {
      if (!h.guests.includes(from)) return { h, effect: { kind: 'none' } };
      const r = removeItem(h.queue, op.id, from, false);
      return r.ok ? { h: { ...h, queue: r.q }, effect: { kind: 'changed' } } : { h, effect: { kind: 'rejected', who: from, error: 'notOwner' } };
    }
    default:
      return { h, effect: { kind: 'none' } };
  }
}

/** The host queues a song (id chosen by the caller). */
export function hostAdd(h: HostSession, song: { title: string; artist: string; url?: string | null; ref?: TrackRef }, id: string, now: number): { h: HostSession; error: AddError | null } {
  const r = addItem(h.queue, h.me, song, id, now);
  return r.error ? { h, error: r.error } : { h: { ...h, queue: r.q }, error: null };
}

export function hostRemove(h: HostSession, id: string): HostSession {
  const r = removeItem(h.queue, id, h.me, true);
  return r.ok ? { ...h, queue: r.q } : h;
}

/** Starts the next song in fair order (the host's Next / Skip, or the detected end of a track). */
export function hostNext(h: HostSession): { h: HostSession; item: QueueItem | null } {
  const r = next(h.queue);
  return { h: { ...h, queue: r.q }, item: r.item };
}

/**
 * D148: the song already handed to the player's app ahead of time (Spotify queue, Apple Music `prepend`) has started:
 * it becomes the current song and counts as its owner's turn, whatever the fair order says now.
 */
export function hostTake(h: HostSession, id: string): { h: HostSession; item: QueueItem | null } {
  const item = h.queue.items.find((i) => i.id === id);
  if (!item) return { h, item: null };
  const q = h.queue;
  const served = q.served.includes(item.by) ? [item.by] : [...q.served, item.by];
  return { h: { ...h, queue: { ...q, items: q.items.filter((i) => i.id !== id), served, current: item } }, item };
}

/** What the player phone keeps so a killed app comes back hosting (D148): the session plus when it was saved. */
export interface SavedHost {
  h: HostSession;
  at: number;
}

const ids = (x: unknown, n: number): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64).slice(0, n) : [];

function savedItem(x: unknown): QueueItem | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (typeof o.id !== 'string' || typeof o.by !== 'string' || !o.id || !o.by || o.id.length > 64 || o.by.length > 64) return null;
  const s = cleanSong({ title: typeof o.title === 'string' ? o.title : '', artist: typeof o.artist === 'string' ? o.artist : '', url: typeof o.url === 'string' ? o.url : null, ref: parseTrackRef(o.ref) });
  if (!s) return null;
  return { id: o.id, by: o.by, ...s, at: typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : 0 };
}

/** A saved host session, validated; null when absent, malformed, someone else's, or older than the open TTL. */
export function restoreHost(raw: unknown, me: string, now: number): HostSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const { h, at } = raw as { h?: Record<string, unknown>; at?: unknown };
  if (!h || typeof at !== 'number' || now - at > MUSIC.openTtlMs || now < at - 60_000) return null;
  if (typeof h.s !== 'string' || !h.s || h.s.length > 64 || h.me !== me || typeof h.seq !== 'number') return null;
  const q = (h.queue ?? {}) as Record<string, unknown>;
  const items = Array.isArray(q.items) ? q.items.slice(0, MUSIC.maxItems).map(savedItem).filter((i): i is QueueItem => !!i) : [];
  const app = PROVIDERS.some((p) => p.id === h.app) ? (h.app as ProviderId) : undefined;
  return {
    s: h.s,
    me,
    // Saved up to 2 s after the last snapshot: jump ahead so guests never drop the restored one as old.
    seq: h.seq + 1000,
    invited: ids(h.invited, 200),
    guests: ids(h.guests, MUSIC.maxGuests),
    queue: { items, rotation: ids(q.rotation, 200), served: ids(q.served, 200), current: savedItem(q.current), adds: {} },
    ...(app ? { app } : {}),
    pin: parsePinned(h.pin, true) ?? null,
  };
}

const wire = (i: QueueItem): WireSong => ({ id: i.id, by: i.by, title: i.title, artist: i.artist, url: i.url, ...(i.ref ? { ref: i.ref } : {}) });

/**
 * D148: upcoming songs go out lean (title, artist, art, length): guests show nothing else, and a 60-song snapshot must
 * stay under the hub's 72 kB envelope. The playing song keeps its link and ids (convoy matching plays it).
 */
const wireLean = (i: QueueItem): WireSong => {
  const ref = i.ref ? { ...(i.ref.art ? { art: i.ref.art } : {}), ...(i.ref.dur ? { dur: i.ref.dur } : {}) } : undefined;
  return { id: i.id, by: i.by, title: i.title, artist: i.artist, url: null, ...(ref && Object.keys(ref).length ? { ref } : {}) };
};

/** Next snapshot for the guests (bumps seq). */
export function hostSnapshot(h: HostSession, now: number): { h: HostSession; op: Extract<MusicOp, { op: 'state' }> } {
  const seq = h.seq + 1;
  return {
    h: { ...h, seq },
    op: { v: 1, op: 'state', s: h.s, t: now, seq, cur: h.queue.current ? wire(h.queue.current) : null, up: upcoming(h.queue).map(wireLean), ...(h.app ? { app: h.app } : {}), ...(wirePinned(h.pin ?? null) ? { pl: wirePinned(h.pin ?? null) } : {}) },
  };
}

// --- guest --------------------------------------------------------------------------------------------------------

export interface GuestSession {
  s: string;
  host: string;
  /** True once a snapshot arrived (I joined). */
  joined: boolean;
  seq: number;
  cur: WireSong | null;
  up: WireSong[];
  /** Last message from the host (open or snapshot). */
  at: number;
  /** D141: the player's music app and pinned playlist (absent from older hosts). */
  app?: ProviderId;
  pl?: PinnedPlaylist;
}

export type GuestEffect = 'none' | 'opened' | 'updated' | 'ended';

/** One live session per host: a newer `open` from the same host replaces the old one. */
export function guestReceive(list: GuestSession[], from: string, op: MusicOp, now: number): { list: GuestSession[]; effect: GuestEffect } {
  const mine = list.find((x) => x.host === from);
  switch (op.op) {
    case 'open': {
      if (mine?.s === op.s) return { list: list.map((x) => (x === mine ? { ...x, at: now } : x)), effect: 'none' };
      const fresh: GuestSession = { s: op.s, host: from, joined: false, seq: 0, cur: null, up: [], at: now };
      return { list: [...list.filter((x) => x.host !== from), fresh], effect: 'opened' };
    }
    case 'state': {
      if (mine && mine.s !== op.s && mine.joined) return { list, effect: 'none' };
      if (mine?.s === op.s && op.seq <= mine.seq) return { list, effect: 'none' };
      const next: GuestSession = { s: op.s, host: from, joined: true, seq: op.seq, cur: op.cur, up: op.up, at: now, ...(op.app ? { app: op.app } : {}), ...(op.pl ? { pl: op.pl } : {}) };
      return { list: [...list.filter((x) => x.host !== from), next], effect: 'updated' };
    }
    case 'end':
      if (mine?.s !== op.s) return { list, effect: 'none' };
      return { list: list.filter((x) => x !== mine), effect: 'ended' };
    default:
      return { list, effect: 'none' };
  }
}

/** Drops sessions the host has gone silent on. */
export function expireGuest(list: GuestSession[], now: number): GuestSession[] {
  const keep = list.filter((x) => now - x.at < (x.joined ? MUSIC.guestStaleMs : MUSIC.openTtlMs));
  return keep.length === list.length ? list : keep;
}
