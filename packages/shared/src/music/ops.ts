import { MUSIC } from './thresholds';

/**
 * Crew music queue wire ops (D92), carried sealed to one recipient (kind 'music'). Host → crewmate: `open` (a queue
 * is running, join to see it; no songs or names), `state` (the fair-ordered snapshot, only to joined guests), `end`.
 * Guest → host: `join`, `add`, `remove`, `leave`. The sender is the verified envelope sender, never a payload field.
 */

export interface WireSong {
  id: string;
  by: string;
  title: string;
  artist: string;
  url: string | null;
}

export type MusicOp =
  | { v: 1; op: 'open'; s: string; t: number }
  | { v: 1; op: 'state'; s: string; t: number; seq: number; cur: WireSong | null; up: WireSong[] }
  | { v: 1; op: 'end'; s: string; t: number }
  | { v: 1; op: 'join'; s: string; t: number }
  | { v: 1; op: 'leave'; s: string; t: number }
  | { v: 1; op: 'add'; s: string; t: number; song: { id: string; title: string; artist: string; url: string | null } }
  | { v: 1; op: 'remove'; s: string; t: number; id: string };

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const idOk = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64;
const str = (x: unknown, n: number): string => (typeof x === 'string' ? x.slice(0, n) : '');

function song(raw: unknown, needBy: boolean): WireSong | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!idOk(o.id) || (needBy && !idOk(o.by))) return null;
  const title = str(o.title, MUSIC.textMax).trim();
  if (!title) return null;
  const url = typeof o.url === 'string' && o.url ? o.url.slice(0, MUSIC.urlMax) : null;
  return { id: o.id, by: needBy ? (o.by as string) : '', title, artist: str(o.artist, MUSIC.textMax).trim(), url };
}

/** Validates a decrypted op; null when malformed or unknown (newer builds may add ops). */
export function parseMusicOp(raw: unknown): MusicOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || !idOk(o.s) || !finite(o.t)) return null;
  const { s, t } = o as { s: string; t: number };
  switch (o.op) {
    case 'open':
    case 'end':
    case 'join':
    case 'leave':
      return { v: 1, op: o.op, s, t };
    case 'state': {
      if (!finite(o.seq) || !Array.isArray(o.up)) return null;
      const cur = o.cur == null ? null : song(o.cur, true);
      if (o.cur != null && !cur) return null;
      const up: WireSong[] = [];
      for (const x of o.up.slice(0, MUSIC.maxItems)) {
        const w = song(x, true);
        if (w) up.push(w);
      }
      return { v: 1, op: 'state', s, t, seq: o.seq, cur, up };
    }
    case 'add': {
      const w = song(o.song, false);
      return w ? { v: 1, op: 'add', s, t, song: { id: w.id, title: w.title, artist: w.artist, url: w.url } } : null;
    }
    case 'remove':
      return idOk(o.id) ? { v: 1, op: 'remove', s, t, id: o.id } : null;
    default:
      return null;
  }
}
