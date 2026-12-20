import { describe, expect, it } from 'vitest';
import { MUSIC, addItem, hostTake, restoreHost, catalogBusy, catalogLookupUrl, catalogSearchUrl, emptyQueue, exactLink, guestReceive, hostSnapshot, matchScore, parseCatalog, parseMusicOp, parsePlaylistLink, parseSongLink, parseSongMeta, parseTrackRef, pickMatch, planPlay, startHosting, wirePinned, wrongSong } from '../src/music';

// D141: provider-neutral songs, pinned playlist, keyless catalog.
describe('music catalog (D141)', () => {
  it('parses iTunes hits into refs and drops duplicates', () => {
    const hits = parseCatalog({
      results: [
        { trackName: 'Bohemian Rhapsody', artistName: 'Queen', collectionName: 'A Night at the Opera', trackTimeMillis: 354000, trackId: 1440806041, artworkUrl100: 'https://a.example/100x100bb.jpg' },
        { trackName: 'Bohemian Rhapsody (Remastered 2011)', artistName: 'Queen', trackId: 2 },
        { artistName: 'no title' },
      ],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.ref).toEqual({ album: 'A Night at the Opera', dur: 354000, art: 'https://a.example/300x300bb.jpg', ids: { am: '1440806041' } });
  });

  it('carries the ref through add and state, and older ops still parse', () => {
    const add = parseMusicOp({ v: 1, op: 'add', s: 'mq1', t: 1, song: { id: 's1', title: 'X', artist: 'Y', url: null, ref: { ids: { am: '12' }, art: 'http://insecure' } } });
    expect(add && add.op === 'add' && add.song.ref).toEqual({ ids: { am: '12' } });
    const old = parseMusicOp({ v: 1, op: 'add', s: 'mq1', t: 1, song: { id: 's1', title: 'X', artist: 'Y', url: null } });
    expect(old && old.op === 'add' && old.song.ref).toBeUndefined();
    let h = { ...startHosting('mq1', 'me', ['g']), app: 'spotify' as const, pin: { app: 'spotify' as const, title: 'Road', id: 'local', art: 'file:///x.png' } };
    h = { ...h, queue: addItem(h.queue, 'me', { title: 'X', artist: 'Y', ref: { ids: { am: '12' } } }, 's1', 1).q };
    const snap = parseMusicOp(JSON.parse(JSON.stringify(hostSnapshot({ ...h, guests: ['g'] }, 2).op)));
    expect(snap && snap.op === 'state' && snap.pl).toEqual({ app: 'spotify', title: 'Road' });
    const g = guestReceive([], 'me', snap!, 3).list[0]!;
    expect(g.app).toBe('spotify');
    // D148: upcoming songs go out lean (no ids); the playing song keeps them.
    expect(g.up[0]!.ref).toBeUndefined();
  });

  it('refuses the same song twice', () => {
    const q = addItem(emptyQueue(), 'a', { title: 'Hello', artist: 'Adele' }, '1', 0).q;
    expect(addItem(q, 'b', { title: 'hello (Live)', artist: 'ADELE' }, '2', 1).error).toBe('dup');
  });

  it('resolves play per provider and parses playlist links', () => {
    expect(planPlay({ title: 'X', artist: 'Y', ref: { ids: { am: '12' } } }, { os: 'android', app: 'apple', session: false, nativeApple: false }, 'fr')[0]).toEqual({ tier: 'id', url: 'https://music.apple.com/fr/song/12' });
    expect(planPlay({ title: 'X', artist: 'Y', ref: { ids: { am: '12' } } }, { os: 'android', app: 'spotify', session: true, nativeApple: false }, 'fr')[0]).toEqual({ tier: 'session', query: 'X Y' });
    expect(parsePlaylistLink('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=1')?.app).toBe('spotify');
    expect(parsePlaylistLink('https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb')?.title).toBe('todays hits');
    expect(parsePlaylistLink('https://open.spotify.com/track/abc')).toBeNull();
    expect(wirePinned(null)).toBeUndefined();
  });
});

// D148: any guest, any catalog, any player.
describe('music v2: links, matching, tiers, Spotify (D148)', () => {
  it('reads song ids from every service link, rejects non-songs', () => {
    expect(parseSongLink('listen https://open.spotify.com/intl-fr/track/4uLU6hMCjMI75M1A2tKUQC?si=x')).toMatchObject({ provider: 'spotify', ids: { sp: '4uLU6hMCjMI75M1A2tKUQC' }, meta: { kind: 'oembed' } });
    expect(parseSongLink('https://music.apple.com/us/album/bohemian-rhapsody/1440806041?i=1440806768', 'fr')).toMatchObject({ provider: 'apple', ids: { am: '1440806768' }, meta: { kind: 'itunes', url: expect.stringContaining('country=fr&id=1440806768') } });
    expect(parseSongLink('https://music.apple.com/gb/song/bohemian-rhapsody/1440806768')?.ids).toEqual({ am: '1440806768' });
    expect(parseSongLink('https://youtu.be/fJ9rUzIMcZQ?t=3')?.ids).toEqual({ yt: 'fJ9rUzIMcZQ' });
    expect(parseSongLink('https://music.youtube.com/watch?v=fJ9rUzIMcZQ&list=x')?.ids).toEqual({ yt: 'fJ9rUzIMcZQ' });
    expect(parseSongLink('https://www.deezer.com/fr/track/3135556')?.ids).toEqual({ dz: '3135556' });
    expect(parseSongLink('https://tidal.com/browse/track/77646168')?.ids).toEqual({ td: '77646168' });
    expect(parseSongLink('https://music.amazon.com/albums/B00X?trackAsin=B00ABCDE12')?.ids).toEqual({ az: 'B00ABCDE12' });
    expect(parseSongLink('https://soundcloud.com/some-artist/a-track')?.ids).toEqual({ sc: 'some-artist/a-track' });
    expect(parseSongLink('https://spotify.link/AbCdEf')).toMatchObject({ provider: 'spotify', short: true });
    expect(parseSongLink('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M')).toBeNull();
    expect(parseSongLink('https://open.spotify.com/track/short')).toBeNull();
    expect(parseTrackRef({ ids: { sp: 'bad id', yt: 'fJ9rUzIMcZQ', zz: '1' } })).toEqual({ ids: { yt: 'fJ9rUzIMcZQ' } });
  });

  it('reads oEmbed titles per provider', () => {
    expect(parseSongMeta('youtube', { title: 'Queen - Bohemian Rhapsody (Official Video Remastered)', author_name: 'Queen Official' })).toEqual({ title: 'Bohemian Rhapsody', artist: 'Queen' });
    expect(parseSongMeta('youtube', { title: 'Bohemian Rhapsody', author_name: 'Queen - Topic', thumbnail_url: 'https://i.ytimg.com/x.jpg' })).toEqual({ title: 'Bohemian Rhapsody', artist: 'Queen', art: 'https://i.ytimg.com/x.jpg' });
    expect(parseSongMeta('soundcloud', { title: 'A Track by Some Artist', author_name: 'Some Artist' })).toEqual({ title: 'A Track', artist: 'Some Artist' });
    expect(parseSongMeta('spotify', { title: 'Bohemian Rhapsody' })).toEqual({ title: 'Bohemian Rhapsody', artist: '' });
    expect(parseSongMeta('spotify', {})).toBeNull();
  });

  it('matches decorated titles and refuses to guess', () => {
    const want = { title: 'Bohemian Rhapsody', artist: 'Queen', dur: 354_000 };
    expect(matchScore(want, { title: 'Bohemian Rhapsody - Remastered 2011', artist: 'Queen', dur: 355_000 })).toBeGreaterThanOrEqual(MUSIC.matchSure);
    expect(matchScore({ title: 'Stay', artist: 'Rihanna' }, { title: 'Stay (feat. Mikky Ekko)', artist: 'Rihanna, Mikky Ekko' })).toBeGreaterThanOrEqual(MUSIC.matchSure);
    expect(matchScore(want, { title: 'Bohemian Rhapsody', artist: 'Queen', dur: 600_000 })).toBeLessThan(MUSIC.matchSure);
    expect(matchScore(want, { title: 'Under Pressure', artist: 'Queen' })).toBeLessThan(MUSIC.matchMin);
    // No artist known: never sure on its own.
    const hello = pickMatch({ title: 'Hello', artist: '' }, [{ title: 'Hello', artist: 'Adele' }, { title: 'Hello', artist: 'Lionel Richie' }]);
    expect(hello.sure).toBeNull();
    expect(hello.top).toHaveLength(2);
    expect(pickMatch(want, [{ title: 'Bohemian Rhapsody', artist: 'Queen', dur: 354_500 }]).sure?.artist).toBe('Queen');
    expect(wrongSong(want, { title: 'Under Pressure', artist: 'Queen' })).toBe(true);
    expect(wrongSong(want, { title: 'Bohemian Rhapsody (Live Aid)', artist: 'Queen' })).toBe(false);
    expect(wrongSong(want, null)).toBe(false);
    // Review fixes: 'with' is part of titles, another version is never sure, artists match whole words.
    expect(matchScore({ title: 'Stay With Me', artist: 'Sam Smith' }, { title: 'Stay', artist: 'Sam Smith' })).toBeLessThan(MUSIC.matchSure);
    expect(pickMatch({ title: 'Wonderwall', artist: 'Oasis', dur: null }, [{ title: 'Wonderwall - Live', artist: 'Oasis', dur: 250_000 }]).sure).toBeNull();
    expect(matchScore({ title: 'Uprising', artist: 'Muse' }, { title: 'Uprising', artist: 'Museum Band' })).toBeLessThan(MUSIC.matchSure);
  });

  it('plans tiers best first for each player', () => {
    const song = { title: 'X', artist: 'Y', ref: { ids: { am: '12', sp: '4uLU6hMCjMI75M1A2tKUQC' } } };
    const base = { os: 'android' as const, session: true, nativeApple: false };
    expect(planPlay(song, { ...base, app: 'spotify' }, 'fr').map((s) => s.tier)).toEqual(['id', 'session', 'open']);
    expect(planPlay(song, { ...base, app: 'spotify' }, 'fr')[0]).toEqual({ tier: 'id', url: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' });
    expect(planPlay({ title: 'X', artist: 'Y' }, { ...base, app: 'spotify' }, 'fr').map((s) => s.tier)).toEqual(['session', 'open']);
    expect(planPlay(song, { ...base, os: 'ios', app: 'apple', session: false, nativeApple: true }, 'fr').map((s) => s.tier)).toEqual(['native', 'id', 'open']);
    // The guest's Apple id is missing in the player's storefront: not used.
    expect(planPlay(song, { ...base, app: 'apple', amHere: null }, 'fr').map((s) => s.tier)).toEqual(['session', 'open']);
    const open = planPlay({ title: 'X', artist: 'Y' }, { ...base, os: 'ios', app: 'youtube', session: false }, 'fr');
    expect(open).toEqual([{ tier: 'open', url: 'https://music.youtube.com/search?q=X%20Y', query: 'X Y' }]);
    expect(exactLink('deezer', { dz: '3135556' }, 'fr')).toBe('https://www.deezer.com/track/3135556');
  });

  it('pages the catalog by limit and keeps a full snapshot under the hub envelope', () => {
    expect(catalogSearchUrl('a', 'fr', 999)).toContain(`limit=${MUSIC.searchMax}`);
    expect(catalogLookupUrl('12x', 'fr')).toBeNull();
    expect(catalogBusy(429) && catalogBusy(403) && !catalogBusy(500)).toBe(true);
    expect(parseCatalog({ results: [{ wrapperType: 'collection', trackName: 'Album' }, { wrapperType: 'track', trackName: 'T', artistName: 'A' }] })).toHaveLength(1);
    let h = { ...startHosting('mq1', 'me', []), guests: ['g'] };
    const big = { album: 'a'.repeat(100), dur: 1, art: `https://${'x'.repeat(280)}`, ids: { am: '1'.repeat(15), sp: 'a'.repeat(22), yt: 'b'.repeat(11), dz: '2'.repeat(15), td: '3'.repeat(15), az: 'A'.repeat(10), sc: `${'c'.repeat(80)}/${'d'.repeat(120)}` } };
    for (let i = 0; i < MUSIC.maxItems; i++) {
      const by = `user-${String(i % 12).padStart(58, '0')}`;
      h = { ...h, queue: { ...addItem(h.queue, by, { title: `${i}${'t'.repeat(97)}`, artist: 'r'.repeat(100), url: `https://${'u'.repeat(290)}`, ref: big }, `${'i'.repeat(58)}${i}`, i * 60_000).q, adds: {} } };
    }
    const op = hostSnapshot(h, 1).op;
    expect(op.up.length).toBe(MUSIC.maxItems);
    expect(op.up[0]!.url).toBeNull();
    // Sealed box (+48 B) in base64 (x4/3) plus the envelope's own fields must stay under 72 kB.
    expect((JSON.stringify(op).length + 48) * (4 / 3) + 1_000).toBeLessThan(72_000);
  });

  it('takes the song pushed ahead and restores a saved host session', () => {
    let h = startHosting('mq1', 'me', ['g']);
    h = { ...h, queue: addItem(addItem(h.queue, 'a', { title: 'One', artist: 'A' }, '1', 0).q, 'b', { title: 'Two', artist: 'B' }, '2', 1).q };
    const t = hostTake(h, '2');
    expect(t.item?.id).toBe('2');
    expect(t.h.queue.current?.id).toBe('2');
    expect(t.h.queue.items.map((i) => i.id)).toEqual(['1']);
    expect(t.h.queue.served).toEqual(['b']);
    expect(hostTake(h, 'nope').item).toBeNull();
    const saved = JSON.parse(JSON.stringify({ h: t.h, at: 1000 }));
    const back = restoreHost(saved, 'me', 2000)!;
    expect(back.queue.items.map((i) => i.title)).toEqual(['One']);
    expect(back.queue.current?.title).toBe('Two');
    expect(back.seq).toBeGreaterThan(t.h.seq + 100);
    expect(restoreHost(saved, 'someone-else', 2000)).toBeNull();
    expect(restoreHost(saved, 'me', 1000 + MUSIC.openTtlMs + 1)).toBeNull();
    expect(restoreHost({ h: { ...saved.h, queue: { items: [{ id: 'x' }, 7] } }, at: 1000 }, 'me', 2000)?.queue.items).toEqual([]);
  });
});
