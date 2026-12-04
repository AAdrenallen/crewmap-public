import { describe, expect, it } from 'vitest';
import {
  MUSIC,
  addItem,
  emptyQueue,
  fromShareText,
  next,
  observe,
  parseMusicOp,
  parseSongInput,
  removeItem,
  removeUser,
  searchQuery,
  serviceOf,
  startWatch,
  trackSig,
  upcoming,
  watchStatus,
  startHosting,
  hostReceive,
  hostAdd,
  hostRemove,
  hostNext,
  hostSnapshot,
  guestReceive,
  expireGuest,
  type HostSession,
  type MusicQueue,
} from '../src/music';

let clock = 1_000_000;
let n = 0;
/** Adds songs "<user><k>" with the clock moving a minute each so the rate limit never trips unless tested. */
function add(q: MusicQueue, by: string, ...titles: string[]): MusicQueue {
  for (const title of titles) {
    clock += 60_000;
    const r = addItem(q, by, { title, artist: 'x' }, `id-${++n}-${title}`, clock);
    expect(r.error).toBeNull();
    q = r.q;
  }
  return q;
}
const titles = (q: MusicQueue) => upcoming(q).map((i) => i.title);
/** Plays every remaining song and returns the titles in play order. */
function drain(q: MusicQueue): string[] {
  const out: string[] = [];
  for (;;) {
    const r = next(q);
    if (!r.item) return out;
    out.push(r.item.title);
    q = r.q;
  }
}
const play = (q: MusicQueue) => {
  const r = next(q);
  return { q: r.q, t: r.item?.title ?? null };
};

describe('music queue: fair round-robin', () => {
  it('interleaves people, keeping each person\'s own order', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2', 'A3');
    q = add(q, 'B', 'B1', 'B2');
    q = add(q, 'C', 'C1');
    expect(titles(q)).toEqual(['A1', 'B1', 'C1', 'A2', 'B2', 'A3']);
    expect(drain(q)).toEqual(['A1', 'B1', 'C1', 'A2', 'B2', 'A3']);
  });

  it('one person with many songs does not starve someone who queues later', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6');
    let r = play(q);
    expect(r.t).toBe('A1');
    q = add(r.q, 'B', 'B1');
    expect(titles(q)).toEqual(['B1', 'A2', 'A3', 'A4', 'A5', 'A6']);
    r = play(q);
    expect(r.t).toBe('B1');
  });

  it('a person joining mid-round plays in the current round, not ahead of it and not after everyone\'s second', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2');
    q = add(q, 'B', 'B1', 'B2');
    let r = play(q); // A1
    q = add(r.q, 'C', 'C1', 'C2');
    // B has not had a song this round: B1 first, then C1 (joined mid-round), then round two.
    expect(titles(q)).toEqual(['B1', 'C1', 'A2', 'B2', 'C2']);
    r = play(q);
    expect(r.t).toBe('B1');
  });

  it('a latecomer does not get a burst of songs to "catch up"', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2', 'A3', 'A4', 'A5');
    for (let i = 0; i < 3; i++) q = next(q).q; // A1..A3 played
    q = add(q, 'B', 'B1', 'B2', 'B3', 'B4');
    expect(titles(q)).toEqual(['B1', 'A4', 'B2', 'A5', 'B3', 'B4']);
  });

  it('upcoming() always equals the sequence of next() calls, across joins and removals', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2', 'A3');
    q = add(q, 'B', 'B1');
    const check = () => expect(drain(q)).toEqual(titles(q));
    check();
    q = next(q).q;
    q = add(q, 'C', 'C1', 'C2');
    check();
    q = next(q).q;
    q = removeItem(q, upcoming(q)[0]!.id, 'host', true).q;
    check();
    q = add(q, 'B', 'B2');
    check();
    q = add(q, 'D', 'D1');
    check();
  });

  it('someone already served this round who empties and re-queues waits for the next round', () => {
    let q = add(emptyQueue(), 'A', 'A1');
    q = add(q, 'B', 'B1', 'B2');
    q = add(q, 'C', 'C1');
    q = next(q).q; // A1 played, A has nothing left
    q = add(q, 'A', 'A2');
    expect(titles(q)).toEqual(['B1', 'C1', 'A2', 'B2']);
  });

  it('removing and re-adding a song cannot jump the line', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2');
    q = add(q, 'B', 'B1');
    q = next(q).q; // A1
    const a2 = q.items.find((i) => i.title === 'A2')!;
    q = removeItem(q, a2.id, 'A', false).q;
    q = add(q, 'A', 'A2');
    expect(titles(q)).toEqual(['B1', 'A2']);
  });

  it('someone who missed their turn (had nothing queued) and queues again plays this round', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2');
    q = add(q, 'B', 'B1');
    q = add(q, 'C', 'C1', 'C2');
    q = next(q).q; // A1
    q = next(q).q; // B1, B now empty
    q = next(q).q; // C1 → round over for everyone waiting
    // New round: A2, C2. B queues now and has not been served this round.
    q = add(q, 'B', 'B2');
    expect(titles(q)).toEqual(['A2', 'B2', 'C2']);
  });

  it('host skip counts as the skipped person\'s turn', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2');
    q = add(q, 'B', 'B1');
    let r = play(q);
    expect(r.t).toBe('A1');
    r = play(r.q); // host skips A1 → B1 plays
    expect(r.t).toBe('B1');
    expect(r.q.current?.title).toBe('B1');
    expect(titles(r.q)).toEqual(['A2']);
  });

  it('the host is a participant like any guest', () => {
    let q = add(emptyQueue(), 'host', 'H1', 'H2');
    q = add(q, 'G', 'G1');
    expect(titles(q)).toEqual(['H1', 'G1', 'H2']);
  });

  it('guests remove only their own songs; the host removes any', () => {
    let q = add(emptyQueue(), 'A', 'A1');
    q = add(q, 'B', 'B1');
    const a1 = q.items[0]!.id;
    expect(removeItem(q, a1, 'B', false).ok).toBe(false);
    expect(removeItem(q, a1, 'A', false).ok).toBe(true);
    expect(removeItem(q, a1, 'host', true).ok).toBe(true);
    expect(removeItem(q, 'nope', 'host', true).ok).toBe(false);
  });

  it('removing a person drops their pending songs and keeps the rest in order', () => {
    let q = add(emptyQueue(), 'A', 'A1', 'A2');
    q = add(q, 'B', 'B1', 'B2');
    q = removeUser(q, 'A');
    expect(titles(q)).toEqual(['B1', 'B2']);
  });

  it('an empty queue plays nothing and clears current', () => {
    let q = add(emptyQueue(), 'A', 'A1');
    q = next(q).q;
    expect(q.current?.title).toBe('A1');
    const r = next(q);
    expect(r.item).toBeNull();
    expect(r.q.current).toBeNull();
  });

  it('caps: empty title, per-person cap, queue cap, rate limit, duplicate id', () => {
    const q0 = emptyQueue();
    expect(addItem(q0, 'A', { title: '   ', artist: 'x' }, 'e', 0).error).toBe('empty');
    let q = q0;
    for (let i = 0; i < MUSIC.maxPerUser; i++) q = add(q, 'A', `A${i}`);
    clock += 60_000;
    expect(addItem(q, 'A', { title: 'more', artist: '' }, 'more', clock).error).toBe('userFull');
    expect(addItem(q, 'B', { title: 'dup', artist: '' }, q.items[0]!.id, clock).error).toBe('dup');
    let r = emptyQueue();
    for (let i = 0; i < MUSIC.addsPerMin; i++) r = addItem(r, 'C', { title: `c${i}`, artist: '' }, `c${i}`, 5_000 + i).q;
    expect(addItem(r, 'C', { title: 'fast', artist: '' }, 'fast', 5_100).error).toBe('rate');
    expect(addItem(r, 'C', { title: 'later', artist: '' }, 'later', 5_000 + 60_001).error).toBeNull();
    let big = emptyQueue();
    for (let u = 0; big.items.length < MUSIC.maxItems; u++) big = add(big, `U${u}`, ...Array.from({ length: Math.min(MUSIC.maxPerUser, MUSIC.maxItems - big.items.length) }, (_, k) => `U${u}-${k}`));
    expect(addItem(big, 'Z', { title: 'z', artist: '' }, 'z', clock + 1).error).toBe('full');
  });

  it('trims and caps text', () => {
    const r = addItem(emptyQueue(), 'A', { title: `  ${'t'.repeat(300)} `, artist: ' a  b ', url: 'https://x.y/z' }, 'i', 0);
    expect(r.q.items[0]!.title.length).toBe(MUSIC.textMax);
    expect(r.q.items[0]!.artist).toBe('a b');
    expect(r.q.items[0]!.url).toBe('https://x.y/z');
  });
});

describe('music wire ops', () => {
  it('accepts valid ops and rejects malformed ones', () => {
    expect(parseMusicOp({ v: 1, op: 'open', s: 's1', t: 1 })).toEqual({ v: 1, op: 'open', s: 's1', t: 1 });
    expect(parseMusicOp({ v: 1, op: 'add', s: 's1', t: 1, song: { id: 'a', title: 'T', artist: 'A', url: null, by: 'forged' } })).toEqual({
      v: 1,
      op: 'add',
      s: 's1',
      t: 1,
      song: { id: 'a', title: 'T', artist: 'A', url: null },
    });
    expect(parseMusicOp({ v: 1, op: 'add', s: 's1', t: 1, song: { id: 'a', title: ' ', artist: 'A' } })).toBeNull();
    expect(parseMusicOp({ v: 2, op: 'open', s: 's1', t: 1 })).toBeNull();
    expect(parseMusicOp({ v: 1, op: 'dance', s: 's1', t: 1 })).toBeNull();
    expect(parseMusicOp({ v: 1, op: 'remove', s: 's1', t: 1 })).toBeNull();
    expect(parseMusicOp({ v: 1, op: 'open', s: '', t: 1 })).toBeNull();
    expect(parseMusicOp(null)).toBeNull();
  });

  it('state keeps valid songs, caps text and drops broken entries', () => {
    const op = parseMusicOp({
      v: 1,
      op: 'state',
      s: 's',
      t: 2,
      seq: 3,
      cur: { id: 'c', by: 'A', title: 'Now', artist: '', url: null },
      up: [{ id: 'u1', by: 'B', title: 'x'.repeat(500), artist: 'y' }, { id: 'u2', title: 'no by' }, 'junk'],
    });
    expect(op?.op).toBe('state');
    if (op?.op !== 'state') return;
    expect(op.cur?.title).toBe('Now');
    expect(op.up).toHaveLength(1);
    expect(op.up[0]!.title.length).toBe(MUSIC.textMax);
    expect(parseMusicOp({ v: 1, op: 'state', s: 's', t: 2, seq: 3, cur: { id: 'c' }, up: [] })).toBeNull();
  });
});

describe('song input and share links', () => {
  it('recognises services', () => {
    expect(serviceOf('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')).toBe('spotify');
    expect(serviceOf('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('youtube');
    expect(serviceOf('https://youtu.be/dQw4w9WgXcQ')).toBe('youtube');
    expect(serviceOf('https://music.apple.com/ca/song/bohemian-rhapsody/1440650711')).toBe('apple');
    expect(serviceOf('https://www.deezer.com/track/3135556')).toBe('deezer');
    expect(serviceOf('https://link.deezer.com/s/abc')).toBe('deezer');
    expect(serviceOf('https://soundcloud.com/artist/track')).toBe('soundcloud');
    expect(serviceOf('https://example.com/x')).toBe('other');
    expect(serviceOf('not a url')).toBe('other');
  });

  it('free text: "Title by Artist", "Artist - Title", plain title', () => {
    expect(parseSongInput('Bohemian Rhapsody by Queen')).toMatchObject({ title: 'Bohemian Rhapsody', artist: 'Queen', url: null, resolved: true });
    expect(parseSongInput('Queen - Bohemian Rhapsody')).toMatchObject({ title: 'Bohemian Rhapsody', artist: 'Queen' });
    expect(parseSongInput('Imagine')).toMatchObject({ title: 'Imagine', artist: '', resolved: true });
    expect(parseSongInput('   ')).toMatchObject({ title: '', resolved: false });
  });

  it('id-only links keep the link and ask for a title', () => {
    const s = parseSongInput('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc');
    expect(s).toMatchObject({ service: 'spotify', title: '', resolved: false, url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc' });
    expect(parseSongInput('https://music.youtube.com/watch?v=dQw4w9WgXcQ&feature=share')).toMatchObject({ service: 'youtube', resolved: false });
    expect(parseSongInput('https://www.deezer.com/track/3135556')).toMatchObject({ service: 'deezer', resolved: false });
  });

  it('share text around a link gives title and artist', () => {
    expect(parseSongInput('Listen to Bohemian Rhapsody by Queen on Spotify https://open.spotify.com/track/abc')).toMatchObject({
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
      service: 'spotify',
      resolved: true,
    });
    expect(parseSongInput('"Hey Jude" by The Beatles https://music.apple.com/ca/album/hey-jude/123?i=456')).toMatchObject({ title: 'Hey Jude', artist: 'The Beatles', service: 'apple' });
    expect(parseSongInput('Écoute Alors on danse par Stromae sur Deezer https://www.deezer.com/track/1')).toMatchObject({ title: 'Alors on danse', artist: 'Stromae' });
  });

  it('readable link slugs (Apple Music /song/, SoundCloud)', () => {
    expect(parseSongInput('https://music.apple.com/ca/song/bohemian-rhapsody/1440650711')).toMatchObject({ title: 'Bohemian Rhapsody', resolved: true });
    expect(parseSongInput('https://soundcloud.com/some-artist/night-drive')).toMatchObject({ title: 'Night Drive', artist: 'Some Artist' });
    // An album link's slug names the album, not the song: not used.
    expect(parseSongInput('https://music.apple.com/ca/album/a-night-at-the-opera/1440650428?i=1440650711')).toMatchObject({ resolved: false });
  });

  it('strips trailing punctuation from a pasted link', () => {
    expect(parseSongInput('try this: https://youtu.be/abc).').url).toBe('https://youtu.be/abc');
  });

  it('share text helpers', () => {
    expect(fromShareText('Check out "Yellow" by Coldplay!')).toEqual({ title: 'Yellow', artist: 'Coldplay' });
    expect(searchQuery({ title: ' Yellow ', artist: 'Coldplay ' })).toBe('Yellow Coldplay');
  });
});

describe('track-end detection', () => {
  const T = (title: string | null, playing = true, durationMs: number | null = null) => ({ title, artist: 'Art', playing, durationMs });

  it('takes the first new track after the grace as ours, then ends when the track changes', () => {
    let w = startWatch(0, T('Old song'));
    let r = observe(w, T('Old song'), 500);
    expect(r.ended).toBe(false);
    expect(r.w.sig).toBeNull();
    r = observe(r.w, T('Matched song'), 2_000);
    expect(r.w.sig).toBe(trackSig(T('Matched song')));
    w = r.w;
    // Art arriving late: same track again, no end. Pause/resume: no end.
    expect(observe(w, T('Matched song'), 3_000).ended).toBe(false);
    expect(observe(w, T('Matched song', false), 60_000).ended).toBe(false);
    expect(observe(w, T('Matched song', true), 90_000).ended).toBe(false);
    expect(observe(w, T('Autoplay next'), 200_000).ended).toBe(true);
  });

  it('ignores the new track until it is playing, and the old one inside the grace', () => {
    const w = startWatch(0, T('Old'));
    expect(observe(w, T('New', false), 2_000).w.sig).toBeNull();
    expect(observe(w, T('New'), 1_000).w.sig).toBeNull();
    expect(observe(w, T('New'), 1_600).w.sig).not.toBeNull();
  });

  it('the same song requested again is accepted after a while', () => {
    const w = startWatch(0, T('Same'));
    expect(observe(w, T('Same'), 3_000).w.sig).toBeNull();
    expect(observe(w, T('Same'), MUSIC.sameTrackMs).w.sig).toBe(trackSig(T('Same')));
  });

  it('stopping at the end of the duration counts as finished; stopping early does not', () => {
    let r = observe(startWatch(0, null), T('Song', true, 200_000), 2_000);
    expect(r.w.durationMs).toBe(200_000);
    expect(observe(r.w, T('Song', false, 200_000), 100_000).ended).toBe(false);
    expect(observe(r.w, T('Song', false, 200_000), 2_000 + 200_000 - 1_000).ended).toBe(true);
    // Duration learned on a later update.
    r = observe(startWatch(0, null), T('Song'), 2_000);
    expect(r.w.durationMs).toBeNull();
    expect(observe(r.w, T('Song', false, 100_000), 150_000).ended).toBe(true);
  });

  it('a missing session or a track without a title changes nothing', () => {
    const r = observe(startWatch(0, null), T('Song'), 2_000);
    expect(observe(r.w, null, 9_000)).toEqual({ w: r.w, ended: false });
    expect(observe(r.w, T(null), 9_000).ended).toBe(false);
  });

  it('status: waiting, playing, unconfirmed', () => {
    const w = startWatch(0, null);
    expect(watchStatus(null, 0)).toBe('waiting');
    expect(watchStatus(w, 1_000)).toBe('waiting');
    expect(watchStatus(w, MUSIC.unconfirmedMs)).toBe('unconfirmed');
    expect(watchStatus(observe(w, T('S'), 2_000).w, 99_000)).toBe('playing');
  });

  it('signature ignores case, accents and punctuation', () => {
    expect(trackSig({ title: 'Café  Del Mar!', artist: 'Énergie', playing: true })).toBe(trackSig({ title: 'cafe del mar', artist: 'energie', playing: true }));
  });
});

describe('music sessions (host and guest)', () => {
  const S = 'mq-1';
  const op = <T extends object>(o: T) => ({ v: 1 as const, s: S, t: 1, ...o });
  const join = (h: HostSession, who: string) => hostReceive(h, who, op({ op: 'join' as const }), 0).h;
  const song = (id: string, title: string) => op({ op: 'add' as const, song: { id, title, artist: '', url: null } });

  it('only invited crewmates join; only joined guests add; the guest cap holds', () => {
    let h = startHosting(S, 'H', ['H', 'A', 'B']);
    expect(h.invited).toEqual(['A', 'B']);
    expect(hostReceive(h, 'Z', op({ op: 'join' as const }), 0).effect).toMatchObject({ kind: 'rejected', error: 'notInvited' });
    expect(hostReceive(h, 'A', song('a1', 'x'), 0).effect).toMatchObject({ kind: 'rejected', error: 'notGuest' });
    h = join(h, 'A');
    expect(h.guests).toEqual(['A']);
    expect(hostReceive(h, 'A', op({ op: 'join' as const }), 0).h.guests).toEqual(['A']);
    const r = hostReceive(h, 'A', song('a1', 'x'), 0);
    expect(r.effect.kind).toBe('changed');
    expect(r.h.queue.items[0]).toMatchObject({ by: 'A', title: 'x' });
    // Another session id is ignored.
    expect(hostReceive(h, 'A', { ...song('a2', 'y'), s: 'other' }, 0).effect.kind).toBe('none');
    let many = startHosting(S, 'H', Array.from({ length: MUSIC.maxGuests + 1 }, (_, i) => `G${i}`));
    for (let i = 0; i < MUSIC.maxGuests; i++) many = join(many, `G${i}`);
    expect(hostReceive(many, `G${MUSIC.maxGuests}`, op({ op: 'join' as const }), 0).effect).toMatchObject({ error: 'full' });
  });

  it('a guest removes only their own song; leaving drops their songs', () => {
    let h = join(join(startHosting(S, 'H', ['A', 'B']), 'A'), 'B');
    h = hostReceive(h, 'A', song('a1', 'A1'), 0).h;
    h = hostReceive(h, 'B', song('b1', 'B1'), 0).h;
    expect(hostReceive(h, 'B', op({ op: 'remove' as const, id: 'a1' }), 0).effect).toMatchObject({ error: 'notOwner' });
    expect(hostReceive(h, 'A', op({ op: 'remove' as const, id: 'a1' }), 0).h.queue.items.map((i) => i.id)).toEqual(['b1']);
    const left = hostReceive(h, 'B', op({ op: 'leave' as const }), 0).h;
    expect(left.guests).toEqual(['A']);
    expect(left.queue.items.map((i) => i.id)).toEqual(['a1']);
  });

  it('host adds, removes any, skips; snapshots carry the fair order and a rising seq', () => {
    let h = join(startHosting(S, 'H', ['A']), 'A');
    h = hostAdd(h, { title: 'H1', artist: '' }, 'h1', 0).h;
    h = hostAdd(h, { title: 'H2', artist: '' }, 'h2', 60_000).h;
    h = hostReceive(h, 'A', song('a1', 'A1'), 0).h;
    let snap = hostSnapshot(h, 5);
    expect(snap.op.seq).toBe(1);
    expect(snap.op.up.map((x) => x.title)).toEqual(['H1', 'A1', 'H2']);
    h = hostRemove(snap.h, 'a1');
    h = hostNext(h).h;
    snap = hostSnapshot(h, 6);
    expect(snap.op).toMatchObject({ seq: 2, cur: { title: 'H1', by: 'H' } });
    expect(snap.op.up.map((x) => x.title)).toEqual(['H2']);
  });

  it('guest: open, then snapshots only from that host in seq order, end removes it', () => {
    let g = guestReceive([], 'H', op({ op: 'open' as const }), 10);
    expect(g.effect).toBe('opened');
    expect(g.list[0]).toMatchObject({ host: 'H', joined: false });
    const st = (seq: number, title: string) => op({ op: 'state' as const, seq, cur: null, up: [{ id: title, by: 'A', title, artist: '', url: null }] });
    g = guestReceive(g.list, 'H', st(2, 'two'), 11);
    expect(g.list[0]).toMatchObject({ joined: true, seq: 2 });
    expect(guestReceive(g.list, 'H', st(1, 'old'), 12).effect).toBe('none');
    // Someone else cannot overwrite H's queue: their snapshot is filed under their own id.
    const other = guestReceive(g.list, 'X', st(9, 'fake'), 12);
    expect(other.list.find((x) => x.host === 'H')!.up[0]!.title).toBe('two');
    expect(guestReceive(g.list, 'X', op({ op: 'end' as const }), 13).effect).toBe('none');
    expect(guestReceive(g.list, 'H', op({ op: 'end' as const }), 13)).toEqual({ list: [], effect: 'ended' });
  });

  it('guest: a new open from the same host replaces the old session; silent hosts expire', () => {
    let g = guestReceive([], 'H', op({ op: 'open' as const }), 0).list;
    g = guestReceive(g, 'H', { v: 1, op: 'open', s: 'mq-2', t: 1 }, 1).list;
    expect(g.map((x) => x.s)).toEqual(['mq-2']);
    expect(expireGuest(g, 1 + MUSIC.openTtlMs)).toEqual([]);
    expect(expireGuest(g, 1)).toBe(g);
  });
});
