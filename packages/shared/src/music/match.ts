import { MUSIC } from './thresholds';

/**
 * Song matching on the player's phone (D148): does a candidate from the player's own app (Spotify search, the
 * Android media session's now-playing) match the song a crewmate queued? Titles lose their decorations (remaster,
 * feat., live, edit, version, brackets), artists match by containment either way (lead artist vs "A, B & C"), and
 * lengths must agree within `durTolMs` when both are known. A low score is never played silently: the player picks.
 */

export interface SongKey {
  title: string;
  artist: string;
  /** Length in ms when known. */
  dur?: number | null;
}

const DECOR = /\b(remaster(ed)?|\d{4} remaster|live|edit|radio edit|single version|album version|version|mono|stereo|deluxe|explicit|clean|bonus track|acoustic|demo|mix|remix|original)\b/g;

/** Lowercase, accents gone, brackets and " - …" suffixes gone, feat. parts gone, punctuation folded. */
export function cleanTitle(s: string): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+[-–—]\s+.*$/, '')
    // Not 'with': it is part of many titles ("Stay With Me"); a bracketed "(with X)" is already gone.
    .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every artist name in a credit ("A feat. B", "A, B & C", "A x B"), cleaned. */
export function artistNames(s: string): string[] {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/\s*(?:,|;|\/|&|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bx\b|\bvs\.?)\s*/)
    .map((x) => x.replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
    .filter(Boolean);
}

const tokens = (s: string) => new Set(s.split(' ').filter((w) => w.length > 0));

/** Words that make another recording of the same song: when they differ, the match is never sure on its own. */
const VERSION = /\b(live|remix|mix|acoustic|demo|instrumental|karaoke|cover|sped up|slowed|unplugged|orchestral)\b/g;
const versionOf = (s: string): string => [...new Set((s ?? '').toLowerCase().match(VERSION) ?? [])].sort().join(',');

function titleScore(a: string, b: string): number {
  const x = cleanTitle(a);
  const y = cleanTitle(b);
  if (!x || !y) return 0;
  if (versionOf(a) !== versionOf(b)) return x === y ? 0.6 : Math.min(0.6, baseTitle(x, y));
  return baseTitle(x, y);
}

function baseTitle(x: string, y: string): number {
  if (x === y) return 1;
  const xd = x.replace(DECOR, ' ').replace(/\s+/g, ' ').trim();
  const yd = y.replace(DECOR, ' ').replace(/\s+/g, ' ').trim();
  if (xd && xd === yd) return 0.95;
  const tx = tokens(xd || x);
  const ty = tokens(yd || y);
  let inter = 0;
  for (const w of tx) if (ty.has(w)) inter++;
  const jac = inter / (tx.size + ty.size - inter);
  // "Song" vs "Song Part II" is not the same song: containment only counts a little.
  return Math.min(0.75, jac);
}

function artistScore(a: string, b: string): number {
  const x = artistNames(a);
  const y = artistNames(b);
  // No artist on one side: never enough on its own to play without asking ("Hello" has many artists).
  if (x.length === 0 || y.length === 0) return 0.3;
  // Whole words only: 'muse' is not 'museum'.
  const within = (a: string, b: string) => a.length > 3 && ` ${b} `.includes(` ${a} `);
  for (const p of x) for (const q of y) if (p === q || within(p, q) || within(q, p)) return 1;
  return 0;
}

/** 0..1: title 0.6, artist 0.3, length 0.1 (a length off by more than 3x the tolerance costs 0.3). */
export function matchScore(want: SongKey, got: SongKey): number {
  const t = titleScore(want.title, got.title);
  if (t === 0) return 0;
  const a = artistScore(want.artist, got.artist);
  let d = 0.05;
  if (want.dur && got.dur) {
    const off = Math.abs(want.dur - got.dur);
    d = off <= MUSIC.durTolMs ? 0.1 : off > 3 * MUSIC.durTolMs ? -0.3 : 0;
  }
  return Math.max(0, Math.min(1, t * 0.6 + a * 0.3 + d));
}

export interface MatchPick<T> {
  /** The candidate to play without asking; null = ask the player (or nothing matched). */
  sure: T | null;
  /** Best candidates (score ≥ matchMin), best first, at most `pickMax`. */
  top: { c: T; score: number }[];
}

/** Picks a candidate: sure only when it scores ≥ matchSure and beats the best different-titled runner-up by matchMargin. */
export function pickMatch<T extends SongKey>(want: SongKey, cands: T[]): MatchPick<T> {
  const scored = cands
    .map((c) => ({ c, score: matchScore(want, c) }))
    .filter((x) => x.score >= MUSIC.matchMin)
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best) return { sure: null, top: [] };
  const rival = scored.find((x) => x !== best && cleanTitle(x.c.title) !== cleanTitle(best.c.title));
  const sure = best.score >= MUSIC.matchSure && (!rival || best.score - rival.score >= MUSIC.matchMargin) ? best.c : null;
  return { sure, top: scored.slice(0, MUSIC.pickMax) };
}
