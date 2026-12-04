import { MUSIC } from './thresholds';
import { addItem, emptyQueue, next, removeItem, removeUser, upcoming, type AddError, type MusicQueue, type QueueItem } from './queue';
import type { MusicOp, WireSong } from './ops';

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
export function hostAdd(h: HostSession, song: { title: string; artist: string; url?: string | null }, id: string, now: number): { h: HostSession; error: AddError | null } {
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

const wire = (i: QueueItem): WireSong => ({ id: i.id, by: i.by, title: i.title, artist: i.artist, url: i.url });

/** Next snapshot for the guests (bumps seq). */
export function hostSnapshot(h: HostSession, now: number): { h: HostSession; op: Extract<MusicOp, { op: 'state' }> } {
  const seq = h.seq + 1;
  return {
    h: { ...h, seq },
    op: { v: 1, op: 'state', s: h.s, t: now, seq, cur: h.queue.current ? wire(h.queue.current) : null, up: upcoming(h.queue).map(wire) },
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
      const next: GuestSession = { s: op.s, host: from, joined: true, seq: op.seq, cur: op.cur, up: op.up, at: now };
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
