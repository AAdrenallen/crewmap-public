import { AppState, Linking } from 'react-native';
import { create } from 'zustand';
import { platform, type MediaBrowseItem, type MediaSearchResult, type NowPlaying } from '@crewmap/platform';
import { openMusic, peerSupports, type DeviceIdentity, type Incoming } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import {
  MUSIC,
  PROVIDERS,
  catalogBusy,
  catalogLookupUrl,
  catalogSearchUrl,
  mergeRefs,
  parseCatalog,
  parseOembed,
  parsePinned,
  parsePlaylistLink,
  parseSongLink,
  parseSongMeta,
  pickMatch,
  planPlay,
  providerOf,
  restoreHost,
  searchLink,
  spotifyOembedUrl,
  trackSig,
  upcoming,
  wrongSong,
  type CatalogHit,
  type PinnedPlaylist,
  type PlayerCaps,
  type ProviderId,
  type Tier,
  type TrackRef,
  expireGuest,
  guestReceive,
  hostAdd,
  hostNext,
  hostReceive,
  hostRemove,
  hostSnapshot,
  hostTake,
  observe,
  searchQuery,
  startHosting,
  startWatch,
  watchStatus,
  type AddError,
  type GuestSession,
  type HostSession,
  type MusicOp,
  type SessionTrack,
  type TrackWatch,
  type WatchStatus,
} from '@crewmap/shared/music';
import type { Crews } from './crews';
import { kvGet, kvSet } from './db';
import { recordError } from './errorLog';
import { friendContextNow } from './friendContext';
import { isMuted } from './friendPrefs';
import { isBackgroundQuietDriving } from './freeDrive';
import { notify } from './notify';
import { useApp } from './store';
import { notifyMode } from '../ui/drive/driveUx';

/**
 * Crew music queue on the phone (D92, D141, D148, D149). The player phone hosts: it announces the queue to a crew (sealed
 * `open`, no songs), guests who join get fair-ordered snapshots, and each song plays in the player's own app through
 * the best tier available (`planPlay`): exact id, Apple Music system player
 * (iOS module), Android media session, or the app's search page with a one-tap prompt. Track ends come from the
 * app's media session (Android Notification Access / iOS Music module) or Spotify's player state; otherwise the host
 * taps Next. The player's session is saved on this phone (3 h) so a killed app comes back hosting. The music app's
 * own now-playing info stays on the host phone (privacy rule); only the queued text is shared.
 */

const TICK_MS = 5_000;

/** A candidate the player picks when the match is unsure (D148). */
export interface PickCand {
  title: string;
  artist: string;
  art?: string;
  ref?: TrackRef;
}

interface MusicView {
  host: HostSession | null;
  /** The host started playback: songs play as they come and as tracks end. */
  running: boolean;
  status: WatchStatus;
  /** Last play attempt ('none' = no app could play it). */
  lastPlay: MediaSearchResult | null;
  guests: GuestSession[];
  /** Host deviceId whose playback this car is auto-matching across the convoy (null = off). */
  syncHost: string | null;
  /** Last song id auto-played via convoy sync (prevents re-triggering on snapshot heartbeats). */
  lastSyncedSongId: string | null;
  /** D141: the player's pinned playlist (kept across sessions on this phone only). */
  pin: PinnedPlaylist | null;
  /** D148: tier each song was played with on this phone (song id → tier). */
  tiers: Record<string, Tier>;
  /** D148: song already handed to the player app's own queue (cannot be taken back). */
  ahead: string | null;
  /** D148: unsure match: the player picks one of these (or skips). */
  choice: { id: string; cands: PickCand[] } | null;
  /** D148: nothing could start it by itself: one tap opens the app's search for it. */
  prompt: { id: string; url: string; app: ProviderId } | null;
  /** D148: the app started a different song than the queued one. */
  wrong: string | null;
}

export const useMusic = create<MusicView>(() => ({
  host: null,
  running: false,
  status: 'waiting',
  lastPlay: null,
  guests: [],
  syncHost: null,
  lastSyncedSongId: null,
  pin: null,
  tiers: {},
  ahead: null,
  choice: null,
  prompt: null,
  wrong: null,
}));

const PIN_KEY = 'music.pin';
const HOST_KEY = 'music.host';
const AM_KEY = 'music.am';
const PREF_KEY = 'music.pref';
const FETCH_MS = 8_000;
const SAVE_MS = 2_000;

/** Two-letter store region from the device locale (iTunes Search / Apple Music links); 'us' when unknown. */
export function storeCountry(): string {
  const loc = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
  return /[-_]([A-Za-z]{2})\b/.exec(loc)?.[1]?.toLowerCase() ?? 'us';
}

async function fetchJson(url: string): Promise<{ status: number; json: unknown; url: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_MS);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    const json = res.ok ? ((await res.json().catch(() => null)) as unknown) : null;
    return { status: res.status, json, url: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url: string): Promise<unknown> {
  const r = await fetchJson(url);
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return r.json;
}

export type SearchErr = 'busy' | 'offline' | 'fail';

let busyUntil = 0;

/**
 * Keyless song search for anyone (D141, D148): the iTunes Search catalog, no app or subscription needed. `limit` grows
 * with "More" (documented max 200, no documented offset). Apple's rate limit (403/429) pauses searches for a minute.
 */
export async function searchCatalog(term: string, limit: number = MUSIC.searchLimit): Promise<{ hits: CatalogHit[]; err: SearchErr | null }> {
  if (term.trim().length < 2) return { hits: [], err: null };
  if (Date.now() < busyUntil) return { hits: [], err: 'busy' };
  try {
    const r = await fetchJson(catalogSearchUrl(term, storeCountry(), limit));
    if (r.status === 200) return { hits: parseCatalog(r.json), err: null };
    if (catalogBusy(r.status)) {
      busyUntil = Date.now() + MUSIC.searchBackoffMs;
      return { hits: [], err: 'busy' };
    }
    return { hits: [], err: 'fail' };
  } catch {
    return { hits: [], err: 'offline' };
  }
}

/** A pasted song link, resolved keylessly (D148): provider ids always; title, artist, art when the provider documents a keyless endpoint. */
export interface LinkedSong {
  provider: ProviderId;
  url: string;
  title: string;
  artist: string;
  ref: TrackRef;
}

export async function resolveSongLink(text: string): Promise<LinkedSong | 'notSong' | 'offline'> {
  let l = parseSongLink(text, storeCountry());
  if (!l) return 'notSong';
  try {
    if (l.short) {
      // Short links redirect to the full link: follow once, read the final URL.
      const r = await fetchJson(l.url);
      const full = parseSongLink(r.url, storeCountry());
      if (!full || full.short) return 'notSong';
      l = full;
    }
    const base: LinkedSong = { provider: l.provider, url: l.url, title: '', artist: '', ref: { ids: l.ids } };
    if (!l.meta) return base;
    const json = await getJson(l.meta.url);
    if (l.meta.kind === 'itunes') {
      const hit = parseCatalog(json)[0];
      return hit ? { ...base, title: hit.title, artist: hit.artist, ref: mergeRefs(hit.ref, base.ref) ?? base.ref } : base;
    }
    const m = parseSongMeta(l.provider, json);
    return m ? { ...base, title: m.title, artist: m.artist, ref: mergeRefs(m.art ? { art: m.art } : undefined, base.ref) ?? base.ref } : base;
  } catch {
    return l.short ? 'offline' : { provider: l.provider, url: l.url, title: '', artist: '', ref: { ids: l.ids } };
  }
}

export type HostAvailability = 'ok' | 'notHost' | 'noAccess';

/** How the pinned playlist comes back after crew songs (D148): by itself, restarted from the top, or by a tap. */
export type PinFlow = 'resumes' | 'restarts' | 'manual';

const newId = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const track = (np: NowPlaying | null): SessionTrack | null =>
  np ? { title: np.title, artist: np.artist, playing: np.playing, durationMs: np.durationMs } : null;

type Song = { title: string; artist: string; url: string | null; ref?: TrackRef };

export class MusicQueues {
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private snapTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSnapAt = 0;
  private watch: TrackWatch | null = null;
  /** Bumped by every play request: a slower, older request must not arm a watch for a song no longer current. */
  private gen = 0;
  /** A push-ahead is in flight (one at a time). */
  private pushing = false;
  /** D148: the song pushed into the player app's own queue ahead of time. */
  private aheadInfo: { id: string } | null = null;
  private mediaOff: (() => void) | null = null;
  private appStateOff: { remove(): void } | null = null;
  /** D148: Apple ids checked in this phone's storefront (iTunes data, kept 30 days). */
  private amCache: Record<string, { v: string | null; at: number }> = {};
  private amLoaded = false;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
  ) {}

  private prefTouched = false;
  private resetGen = 0;

  start(): void {
    const gen = this.resetGen;
    void kvGet<string | null>(PREF_KEY, null).then((saved) => {
      if (gen !== this.resetGen || this.prefTouched) return;
      if (typeof saved === 'string' && saved) platform.media.setPreferred(saved);
    });
    void kvGet<unknown>(PIN_KEY, null).then((raw) => {
      if (gen !== this.resetGen) return;
      const pin = parsePinned(raw, true) ?? null;
      if (pin && !useMusic.getState().pin) useMusic.setState({ pin });
    });
    const r = this.crews.router;
    if (!r || this.offs.length) return;
    this.offs.push(r.on('music', (m) => this.onMessage(m)));
    // D148: a player phone whose app was killed comes back hosting the same session (guests keep their copy).
    void kvGet<unknown>(HOST_KEY, null).then((raw) => {
      if (gen !== this.resetGen) return;
      const h = restoreHost(raw, this.me.deviceId, Date.now());
      if (!h || useMusic.getState().host) return;
      useMusic.setState({ host: h, running: false, status: 'waiting', lastPlay: null });
      this.sendSnapshot();
    });
    // D141 resync: back in the foreground (phone unlocked, app restored), joined guests re-join (the host answers with
    // a fresh snapshot, join is idempotent) and a host re-sends its snapshot, so iOS and Android peers that missed
    // messages while suspended catch up without waiting for the heartbeat.
    const fg = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      const s = useMusic.getState();
      const now = Date.now();
      for (const g of s.guests) if (g.joined && now - g.at > MUSIC.resyncMs) void this.join(g.host);
      if (s.host && s.host.guests.length > 0 && now - this.lastSnapAt > MUSIC.resyncMs) this.sendSnapshot();
    });
    this.offs.push(() => fg.remove());
    // The tick runs only while a queue exists (hosting or a known guest session): no idle wake-ups.
    this.offs.push(
      useMusic.subscribe((s, prev) => {
        this.syncTimer();
        if (s.host !== prev.host) this.scheduleSave();
      }),
    );
    this.syncTimer();
  }

  private syncTimer(): void {
    const s = useMusic.getState();
    const any = !!s.host || s.guests.length > 0;
    if (any && !this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    else if (!any && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  stop(): void {
    for (const o of this.offs) o();
    this.offs = [];
    this.stopWatching();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.snapTimer) clearTimeout(this.snapTimer);
    this.snapTimer = null;
    this.flushSave();
  }

  /** Delete account / wipe. */
  reset(): void {
    this.stopWatching();
    if (this.snapTimer) clearTimeout(this.snapTimer);
    this.snapTimer = null;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.resetGen++;
    this.prefTouched = false;
    platform.media.setPreferred(null);
    this.amCache = {};
    useMusic.setState({ host: null, running: false, status: 'waiting', lastPlay: null, guests: [], syncHost: null, lastSyncedSongId: null, pin: null, tiers: {}, ahead: null, choice: null, prompt: null, wrong: null });
    for (const k of [PIN_KEY, HOST_KEY, AM_KEY, PREF_KEY]) void kvSet(k, null).catch(() => undefined);
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flushSave(), SAVE_MS);
  }

  private flushSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const h = useMusic.getState().host;
    void kvSet(HOST_KEY, h ? { h, at: Date.now() } : null).catch(() => undefined);
  }

  // --- host ------------------------------------------------------------------------------------------------------

  /** Whether this phone can be the player: Android (auto-advance with Notification Access) or iOS (manual Next via deep-link). */
  hostAvailability(): HostAvailability {
    return platform.media.hasAccess() ? 'ok' : 'noAccess';
  }

  /** Opens a queue for one crew: every crewmate whose build knows the kind gets a sealed `open`. */
  async host(crewId: string): Promise<boolean> {
    const cur = useMusic.getState().host;
    if (cur) return true;
    const all = useApp.getState().allFriends;
    const invited = Object.values(all)
      .filter((f) => f.crews.includes(crewId) && peerSupports(f.presence, 'musicQueue') !== false)
      .map((f) => f.profile.deviceId);
    const h = { ...startHosting(newId('mq'), this.me.deviceId, invited), app: this.playerApp(), pin: useMusic.getState().pin };
    useMusic.setState({ host: h, running: false, status: 'waiting', lastPlay: null, tiers: {}, ahead: null, choice: null, prompt: null, wrong: null });
    const op: MusicOp = { v: 1, op: 'open', s: h.s, t: Date.now() };
    const sent = await Promise.all(invited.map((id) => this.send(id, op)));
    return invited.length === 0 || sent.some(Boolean);
  }

  /** Ends the queue: guests and invited crewmates are told; the saved session is dropped. */
  endHosting(): void {
    const h = useMusic.getState().host;
    if (!h) return;
    const op: MusicOp = { v: 1, op: 'end', s: h.s, t: Date.now() };
    for (const id of new Set([...h.invited, ...h.guests])) void this.send(id, op);
    this.stopWatching();
    if (this.snapTimer) clearTimeout(this.snapTimer);
    this.snapTimer = null;
    useMusic.setState({ host: null, running: false, status: 'waiting', lastPlay: null, tiers: {}, ahead: null, choice: null, prompt: null, wrong: null });
    this.flushSave();
  }

  hostQueue(song: Song): AddError | null {
    const h = useMusic.getState().host;
    if (!h) return 'empty';
    const r = hostAdd(h, song, newId('s'), Date.now());
    if (r.error) return r.error;
    this.setHost(r.h);
    this.maybeStart();
    return null;
  }

  hostRemoveSong(id: string): void {
    const h = useMusic.getState().host;
    // The song already handed to the player app cannot be taken back from its queue.
    if (h && id !== useMusic.getState().ahead) this.setHost(hostRemove(h, id));
  }

  /** Starts playback (first tap) or skips to the next song in fair order. */
  playNext(): void {
    const h = useMusic.getState().host;
    if (!h) return;
    this.gen++;
    const ahead = this.aheadInfo;
    this.aheadInfo = null;
    useMusic.setState({ ahead: null, choice: null, prompt: null, wrong: null });
    // A song already in the player app's own queue: skip to it there instead of starting another.
    if (ahead && h.queue.items.some((i) => i.id === ahead.id)) {
      this.takeAhead(ahead, true);
      return;
    }
    const r = hostNext(h);
    this.setHost(r.h);
    useMusic.setState({ running: true });
    this.stopWatching();
    if (!r.item) {
      useMusic.setState({ status: 'waiting' });
      void this.afterDrain();
      return;
    }
    const before = platform.media.hasAccess() ? track(platform.media.current()) : null;
    useMusic.setState({ status: 'waiting' });
    const gen = ++this.gen;
    void this.playSong(r.item, r.item.id, gen).then((p) => {
      if (gen === this.gen) this.armWatch(p.tier, before);
    });
  }

  /** The leader picked one of the unsure candidates. */
  pickCandidate(c: PickCand): void {
    const s = useMusic.getState();
    const id = s.choice?.id;
    const cur = s.host?.queue.current;
    useMusic.setState({ choice: null });
    if (!id || !cur || cur.id !== id) return;
    const gen = ++this.gen;
    const before = platform.media.hasAccess() ? track(platform.media.current()) : null;
    // D149: the picked catalog song (title, artist, Apple id) is played in the leader's app like any other song.
    void this.playSong({ title: c.title, artist: c.artist, url: null, ...(c.ref ? { ref: c.ref } : {}) }, id, gen, false).then((p) => {
      if (gen === this.gen) this.armWatch(p.tier, before);
    });
  }

  /** "Different song?": open the app's search for the queued song (the leader picks it there). */
  retryInApp(): void {
    const cur = useMusic.getState().host?.queue.current;
    if (!cur) return;
    const app = this.playerApp();
    const url = searchLink(app, searchQuery(cur), storeCountry(), platform.os);
    useMusic.setState({ wrong: null });
    if (url) this.openPrompt({ id: cur.id, url, app });
  }

  /** The one-tap prompt: opens the player's app on the song's search page. */
  openPrompt(p: { id: string; url: string; app: ProviderId }): void {
    useMusic.setState({ prompt: null });
    void Linking.openURL(p.url).catch((e: unknown) => recordError('js', e));
  }

  // --- resolution tiers (D148) -----------------------------------------------------------------------------------

  /** The provider the player plays with: the picked app, else the active session's app, else Apple Music on iOS. */
  playerApp(): ProviderId {
    const pref = platform.media.preferred();
    if (pref) return providerOf(pref);
    const cur = platform.media.current();
    if (cur?.pkg) return providerOf(cur.pkg);
    if (platform.os === 'ios') return 'apple';
    const first = platform.media.installed().find((a) => providerOf(a.pkg) !== 'other');
    return first ? providerOf(first.pkg) : 'other';
  }

  private playerPkg(app: ProviderId): string | null {
    const pref = platform.media.preferred();
    if (pref && providerOf(pref) === app) return pref;
    const p = PROVIDERS.find((x) => x.id === app);
    return (platform.os === 'android' ? p?.android : p?.ios) ?? pref;
  }

  private caps(app: ProviderId, amHere: string | null | undefined): PlayerCaps {
    const am = platform.media.appleMusic;
    return {
      os: platform.os,
      app,
      session: platform.os === 'android',
      nativeApple: platform.os === 'ios' && !!am && am.auth() === 'granted',
      ...(amHere !== undefined ? { amHere } : {}),
    };
  }

  /** The guest's Apple id in this phone's storefront (a song can be missing or have another id here). */
  private async amHere(am: string): Promise<string | null | undefined> {
    if (!this.amLoaded) {
      this.amLoaded = true;
      const raw = await kvGet<Record<string, { v: string | null; at: number }> | null>(AM_KEY, null).catch(() => null);
      if (raw && typeof raw === 'object') this.amCache = { ...raw, ...this.amCache };
    }
    const now = Date.now();
    const c = this.amCache[am];
    if (c && now - c.at < MUSIC.resolveKeepMs) return c.v;
    const url = catalogLookupUrl(am, storeCountry());
    if (!url) return null;
    try {
      const r = await fetchJson(url);
      if (r.status !== 200) return undefined;
      const hit = parseCatalog(r.json)[0];
      const v = hit?.ref.ids?.am ?? null;
      const keys = Object.keys(this.amCache);
      if (keys.length >= MUSIC.resolveMax) delete this.amCache[keys[0]!];
      this.amCache[am] = { v, at: now };
      void kvSet(AM_KEY, this.amCache).catch(() => undefined);
      return v;
    } catch {
      return undefined;
    }
  }

  private setTier(id: string | null, tier: Tier): Tier {
    if (id) useMusic.setState((s) => ({ tiers: { ...s.tiers, [id]: tier } }));
    return tier;
  }

  /**
   * Plays one song in this phone's music app through the best tier that works (D148, no login: D149). Returns the tier
   * (null when the leader has to pick an unsure match, nothing could take it, or a newer request took over). `gen` =
   * the play request this belongs to (null for convoy matching, never superseded).
   */
  private async playSong(song: Song, id: string | null, gen: number | null, ask = true): Promise<{ tier: Tier | null }> {
    const live = () => gen === null || gen === this.gen;
    const none = { tier: null };
    const app = this.playerApp();
    // D149: a song known only by its title (a pasted link that gave no artist) is matched in the keyless iTunes
    // catalog first, so the leader's app searches title + artist; unsure = the leader picks from up to 3.
    if (!song.artist.trim() && !(app === 'spotify' && song.ref?.ids?.sp)) {
      const r = await this.catalogResolve(song, id, ask);
      if (r === 'ask' || !live()) return none;
      if (r) song = r;
    }
    const am = song.ref?.ids?.am;
    const steps = planPlay(song, this.caps(app, app === 'apple' && am ? await this.amHere(am) : undefined), storeCountry());
    const pkg = this.playerPkg(app);
    for (const st of steps) {
      if (!live()) return none;
      try {
        switch (st.tier) {
          case 'native':
            if (await platform.media.appleMusic?.playStoreId(st.am, 'now')) return this.played(id, 'native', 'intent');
            break;
          case 'id':
            if ((await this.openExact(pkg, st.url)) !== 'none') return this.played(id, 'id', 'intent');
            break;
          case 'session': {
            const res = platform.media.playSearch({ query: st.query, title: song.title, artist: song.artist }, pkg);
            if (res !== 'none') return this.played(id, 'session', res);
            break;
          }
          case 'open':
            if (!st.url) break;
            if (id) {
              useMusic.setState({ prompt: { id, url: st.url, app } });
              this.upNextNote(song);
            } else {
              void Linking.openURL(st.url).catch(() => undefined);
            }
            return this.played(id, 'open', 'intent');
        }
      } catch (e) {
        recordError('js', e);
      }
    }
    if (live()) useMusic.setState({ lastPlay: 'none' });
    return none;
  }

  private played(id: string | null, tier: Tier, res: MediaSearchResult): { tier: Tier } {
    useMusic.setState({ lastPlay: res });
    return { tier: this.setTier(id, tier) };
  }

  /** Exact song link in the player's app: Android hands it to that app (session or intent); iOS opens it. */
  private async openExact(pkg: string | null, url: string): Promise<MediaSearchResult> {
    if (platform.media.playUri) return platform.media.playUri(pkg, url);
    const ok = await Linking.openURL(url).then(
      () => true,
      () => false,
    );
    return ok ? 'intent' : 'none';
  }

  /** Title-only song: the iTunes catalog match (sure), 'ask' (the leader picks), or null (play by title). */
  private async catalogResolve(song: Song, id: string | null, ask: boolean): Promise<Song | 'ask' | null> {
    let hits: CatalogHit[];
    try {
      const r = await fetchJson(catalogSearchUrl(song.title, storeCountry()));
      if (r.status !== 200) return null;
      hits = parseCatalog(r.json);
    } catch {
      return null;
    }
    const m = pickMatch({ title: song.title, artist: song.artist, dur: song.ref?.dur ?? null }, hits.map((h) => ({ ...h, dur: h.ref.dur ?? null })));
    if (m.sure) return { title: m.sure.title, artist: m.sure.artist, url: song.url, ref: mergeRefs(song.ref, m.sure.ref) };
    if (!ask || !id || m.top.length === 0 || useMusic.getState().host?.queue.current?.id !== id) return null;
    useMusic.setState({ choice: { id, cands: m.top.map(({ c }) => ({ title: c.title, artist: c.artist, ref: c.ref, ...(c.ref.art ? { art: c.ref.art } : {}) })) } });
    return 'ask';
  }

  /** iOS / backgrounded player: the open tier needs a tap, so say which song is up (not while driving: D142). */
  private upNextNote(song: Song): void {
    if (AppState.currentState === 'active' || isBackgroundQuietDriving()) return;
    void notify(t('mq.upNextNote', { title: song.title }), song.artist, { channel: 'circle', data: { type: 'music' } });
  }

  /** Starts watching for the end of the song just played, with the source that tier offers. */
  private armWatch(tier: Tier | null, before: SessionTrack | null): void {
    if (!tier) return;
    this.watch = startWatch(Date.now(), before);
    this.startWatching();
  }

  /** The song pushed ahead has started (or Next skipped to it): it becomes current. */
  private takeAhead(a: { id: string }, skip: boolean): void {
    const h = useMusic.getState().host;
    if (!h) return;
    const r = hostTake(h, a.id);
    if (!r.item) {
      this.playNext();
      return;
    }
    this.setHost(r.h);
    useMusic.setState({ running: true, status: 'playing', ahead: null });
    this.stopWatching();
    if (skip) {
      // Next tapped while the pushed song waits in the app's queue: skip to it there.
      void platform.media.control('next');
    }
    const np = track(platform.media.current());
    this.watch = { firedAt: Date.now(), before: null, sig: skip ? null : trackSig(np), startedAt: Date.now(), durationMs: np?.durationMs ?? null };
    this.startWatching();
    // Already identified: hand the following song to Music now (after a skip it happens on identification).
    if (!skip) void this.pushAhead();
  }

  /**
   * Pushes the next crew song into Apple Music's own queue (`prepend`) while the current one plays, so the app chains
   * them without CrewMap and resumes the pinned playlist after the last one.
   */
  private async pushAhead(): Promise<void> {
    const h = useMusic.getState().host;
    if (!h || this.aheadInfo || !useMusic.getState().running) return;
    const nextItem = upcoming(h.queue)[0];
    if (!nextItem || this.pushing) return;
    const gen = this.gen;
    // Still the same song playing, nothing pushed meanwhile, and the song still waiting (not removed or started).
    const still = () => gen === this.gen && !this.aheadInfo && !!useMusic.getState().host?.queue.items.some((i) => i.id === nextItem.id);
    this.pushing = true;
    try {
      const am = nextItem.ref?.ids?.am ? await this.amHere(nextItem.ref.ids.am) : null;
      if (!am || !still() || !(await platform.media.appleMusic?.playStoreId(am, 'next'))) return;
      this.aheadInfo = { id: nextItem.id };
      this.setTier(nextItem.id, 'native');
      useMusic.setState({ ahead: nextItem.id });
    } finally {
      this.pushing = false;
    }
  }


  /** The current song ended: the pushed-ahead song if any, else the next one in fair order. */
  private onEnded(): void {
    const a = this.aheadInfo;
    this.aheadInfo = null;
    if (a && useMusic.getState().host?.queue.items.some((i) => i.id === a.id)) {
      this.takeAhead(a, false);
      return;
    }
    useMusic.setState({ ahead: null });
    this.playNext();
  }

  /** Crew queue empty: bring the pinned playlist back where the app does not do it by itself. */
  private async afterDrain(): Promise<void> {
    const s = useMusic.getState();
    if (!s.pin || !s.running) return;
    if (this.pinFlow() === 'resumes') {
      // Music keeps its own queue going after our songs; start the pin only when nothing plays.
      if (platform.media.current()) return;
    }
    if (this.pinFlow() !== 'manual') this.playPinned();
  }

  /** How the pinned playlist continues after crew songs on this phone. */
  pinFlow(): PinFlow {
    const p = useMusic.getState().pin;
    if (!p) return 'manual';
    if (platform.os === 'ios' && p.app === 'apple' && p.id && platform.media.hasAccess()) return 'resumes';
    if (platform.os === 'android' && p.id) return 'restarts';
    return 'manual';
  }

  // --- player app + pinned playlist (D141, D148) ------------------------------------------------------------------

  /** D149: launches the player's music app from CrewMap (plain launch on Android, never the nav overlay; iOS scheme). */
  async openPlayer(): Promise<boolean> {
    const pkg = this.playerPkg(this.playerApp());
    if (platform.os === 'android') return platform.media.playItem(pkg, 'open', '');
    return (await platform.media.openSplit(pkg ?? undefined).catch(() => 'none' as const)) !== 'none';
  }

  /** Picks this phone's music app (null = follow the active one); the crew sees it with the next snapshot. */
  setPlayerApp(pkg: string | null): void {
    this.prefTouched = true;
    platform.media.setPreferred(pkg);
    void kvSet(PREF_KEY, pkg).catch(() => undefined);
    const h = useMusic.getState().host;
    if (h) this.setHost({ ...h, app: this.playerApp() });
  }

  /**
   * Playlists of the player's app. Android: its media browser (root, then one level into folders such as
   * "Playlists" / "Recently played"). iOS: Apple Music library playlists through the Music module.
   */
  async playlists(): Promise<MediaBrowseItem[]> {
    const pkg = platform.media.preferred();
    try {
      const root = await platform.media.browse(pkg, null);
      const out = root.filter((i) => i.kind === 'media' || i.kind === 'search');
      for (const f of root.filter((i) => i.browsable).slice(0, 4)) {
        if (out.length >= MUSIC.playlistsMax) break;
        const kids = await platform.media.browse(pkg, f.id).catch(() => []);
        out.push(...kids.filter((i) => !out.some((o) => o.id === i.id)));
      }
      return out.slice(0, MUSIC.playlistsMax);
    } catch (e) {
      recordError('js', e);
      return [];
    }
  }

  pin(p: PinnedPlaylist | null): void {
    useMusic.setState({ pin: p });
    void kvSet(PIN_KEY, p).catch(() => undefined);
    const h = useMusic.getState().host;
    if (h) this.setHost({ ...h, pin: p });
  }

  pinBrowsed(item: MediaBrowseItem): void {
    const app = platform.os === 'ios' ? 'apple' : providerOf(platform.media.preferred());
    const art = item.art && (item.art.startsWith('https://') || item.art.startsWith('file://')) ? item.art : undefined;
    this.pin({ app, title: item.title, id: item.id, ...(art ? { art } : {}), ...(item.count ? { count: item.count } : {}) });
  }

  /** Pins a pasted playlist share link. Spotify titles and art come from its keyless oEmbed; false = not a playlist link. */
  async pinLink(text: string, typedTitle: string): Promise<boolean> {
    const l = parsePlaylistLink(text);
    if (!l) return false;
    let title = typedTitle.trim() || l.title;
    let art: string | undefined;
    if (l.app === 'spotify') {
      const o = await getJson(spotifyOembedUrl(l.url)).then(parseOembed).catch(() => null);
      if (o) {
        title = typedTitle.trim() || o.title;
        art = o.art;
      }
    }
    const p = parsePinned({ app: l.app, title: title || t('mq.playlist'), url: l.url, art });
    if (!p) return false;
    this.pin(p);
    return true;
  }

  /** Starts the pinned playlist in the player's app: Apple Music library id, Android browse id, else the link. */
  playPinned(): boolean {
    const p = useMusic.getState().pin;
    if (!p) return false;
    if (p.id && !p.id.startsWith('spotify:') && platform.media.playItem(platform.media.preferred(), 'media', p.id)) return true;
    if (p.url) {
      void Linking.openURL(p.url).catch((e: unknown) => recordError('js', e));
      return true;
    }
    return false;
  }

  /** Stops auto-advancing (the music app keeps playing whatever it plays). */
  pause(): void {
    useMusic.setState({ running: false });
    this.stopWatching();
  }

  private maybeStart(): void {
    const s = useMusic.getState();
    if (s.running && s.host && !s.host.queue.current && s.host.queue.items.length > 0) this.playNext();
  }

  private setHost(h: HostSession): void {
    useMusic.setState({ host: h });
    this.scheduleSnapshot();
  }

  private scheduleSnapshot(): void {
    if (this.snapTimer) return;
    this.snapTimer = setTimeout(() => {
      this.snapTimer = null;
      this.sendSnapshot();
    }, MUSIC.snapshotDebounceMs);
  }

  private sendSnapshot(): void {
    const h = useMusic.getState().host;
    if (!h || h.guests.length === 0) return;
    const r = hostSnapshot(h, Date.now());
    useMusic.setState({ host: r.h });
    this.lastSnapAt = Date.now();
    for (const g of r.h.guests) void this.send(g, r.op);
  }

  private startWatching(): void {
    if (this.mediaOff || !platform.media.hasAccess()) return;
    this.mediaOff = platform.media.onChange((np) => this.onTrack(np));
  }

  private stopWatching(): void {
    this.watch = null;
    this.mediaOff?.();
    this.mediaOff = null;
  }

  private onTrack(np: NowPlaying | null): void {
    if (!this.watch || !useMusic.getState().running) return;
    const wasIdentified = !!this.watch.sig;
    const r = observe(this.watch, track(np), Date.now());
    this.watch = r.w;
    const status = watchStatus(r.w, Date.now());
    if (status !== useMusic.getState().status) useMusic.setState({ status });
    if (r.ended) {
      this.onEnded();
      return;
    }
    if (!wasIdentified && r.w.sig) {
      const s = useMusic.getState();
      const cur = s.host?.queue.current;
      if (!cur) return;
      // Never play a wrong song silently: a session that started something else is flagged for the leader.
      if (s.tiers[cur.id] === 'session' && wrongSong({ title: cur.title, artist: cur.artist, dur: cur.ref?.dur ?? null }, np ? { title: np.title ?? '', artist: np.artist ?? '', dur: np.durationMs } : null)) {
        useMusic.setState({ wrong: cur.id });
      }
      if (s.tiers[cur.id] === 'native') void this.pushAhead();
    }
  }

  private tick(): void {
    const now = Date.now();
    const s = useMusic.getState();
    const guests = expireGuest(s.guests, now);
    if (guests !== s.guests) useMusic.setState({ guests });
    if (s.host && this.watch) {
      const status = watchStatus(this.watch, now);
      if (status !== s.status) useMusic.setState({ status });
    }
    if (s.host && s.host.guests.length > 0 && now - this.lastSnapAt >= MUSIC.heartbeatMs) this.sendSnapshot();
  }

  /** Re-reads Notification Access when the app comes back from the system settings screen. */
  watchAccess(cb: (ok: boolean) => void): () => void {
    this.appStateOff?.remove();
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      const ok = platform.media.hasAccess();
      cb(ok);
      if (ok && useMusic.getState().running && this.watch) this.startWatching();
    });
    this.appStateOff = sub;
    return () => sub.remove();
  }

  // --- guest -----------------------------------------------------------------------------------------------------

  join(host: string): Promise<boolean> {
    const g = useMusic.getState().guests.find((x) => x.host === host);
    return g ? this.send(host, { v: 1, op: 'join', s: g.s, t: Date.now() }) : Promise.resolve(false);
  }

  leave(host: string): void {
    const g = useMusic.getState().guests.find((x) => x.host === host);
    if (!g) return;
    void this.send(host, { v: 1, op: 'leave', s: g.s, t: Date.now() });
    useMusic.setState((st) => ({
      guests: st.guests.filter((x) => x !== g),
      syncHost: st.syncHost === host ? null : st.syncHost,
      lastSyncedSongId: st.syncHost === host ? null : st.lastSyncedSongId,
    }));
  }

  /** Toggle auto-matching another convoy car's currently playing song in this car's preferred music app. */
  setConvoySync(host: string | null): void {
    useMusic.setState({ syncHost: host, lastSyncedSongId: null });
    if (host) this.matchHostNow(host);
  }

  /** Immediately plays the host car's current convoy track in this phone's preferred music app. */
  matchHostNow(host: string): void {
    const g = useMusic.getState().guests.find((x) => x.host === host);
    const cur = g?.cur;
    if (!cur) return;
    useMusic.setState({ lastSyncedSongId: cur.id });
    void this.playSong(cur, null, null);
  }

  queueTo(host: string, song: Song): Promise<boolean> {
    const g = useMusic.getState().guests.find((x) => x.host === host);
    if (!g) return Promise.resolve(false);
    return this.send(host, { v: 1, op: 'add', s: g.s, t: Date.now(), song: { id: newId('s'), ...song } });
  }

  removeFrom(host: string, id: string): void {
    const g = useMusic.getState().guests.find((x) => x.host === host);
    if (g) void this.send(host, { v: 1, op: 'remove', s: g.s, t: Date.now(), id });
  }

  // --- wire ------------------------------------------------------------------------------------------------------

  private send(to: string, op: MusicOp): Promise<boolean> {
    return this.crews.companionSend(to, 'music', () => op).catch((e: unknown) => {
      recordError('js', e);
      return false;
    });
  }

  private onMessage(m: Incoming): void {
    const op = openMusic(this.me, m.payload);
    if (!op) return;
    const now = Date.now();
    const h = useMusic.getState().host;
    if (op.op === 'join' || op.op === 'leave' || op.op === 'add' || op.op === 'remove') {
      if (!h) return;
      // The song already handed to the player app's own queue cannot be taken back (D148).
      if (op.op === 'remove' && op.id === useMusic.getState().ahead) return;
      const r = hostReceive(h, m.sender, op, now);
      if (r.h !== h) useMusic.setState({ host: r.h });
      if (r.effect.kind === 'joined') {
        // The new guest gets the snapshot right away; the others get it with the next change.
        const snap = hostSnapshot(r.h, now);
        useMusic.setState({ host: snap.h });
        void this.send(r.effect.who, snap.op);
      } else if (r.effect.kind === 'changed') {
        this.scheduleSnapshot();
        this.maybeStart();
      }
      return;
    }
    const res = guestReceive(useMusic.getState().guests, m.sender, op, now);
    if (res.effect === 'none') return;
    const prevSync = useMusic.getState();
    useMusic.setState({ guests: res.list });
    // Convoy cross-car sync: when matching this host car and the current track changed, auto-play it here.
    if (prevSync.syncHost === m.sender) {
      const updated = res.list.find((x) => x.host === m.sender);
      if (updated?.cur && updated.cur.id !== prevSync.lastSyncedSongId) {
        useMusic.setState({ lastSyncedSongId: updated.cur.id });
        void this.playSong(updated.cur, null, null);
      }
    }
    if (res.effect !== 'opened' || isMuted(m.sender)) return;
    const name = useApp.getState().allFriends[m.sender]?.profile.name ?? '';
    if (!name) return;
    const { ctx, next } = friendContextNow();
    const mode = notifyMode('ask', ctx, next);
    if (mode === 'skip') return;
    void notify(t('mq.opened', { name }), '', { channel: 'circle', silent: mode === 'silent', data: { type: 'music' } });
  }
}
