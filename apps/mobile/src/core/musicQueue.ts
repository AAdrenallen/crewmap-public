import { AppState } from 'react-native';
import { create } from 'zustand';
import { platform, type MediaSearchResult, type NowPlaying } from '@crewmap/platform';
import { openMusic, peerSupports, type DeviceIdentity, type Incoming } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import {
  MUSIC,
  expireGuest,
  guestReceive,
  hostAdd,
  hostNext,
  hostReceive,
  hostRemove,
  hostSnapshot,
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
import { recordError } from './errorLog';
import { friendContextNow } from './friendContext';
import { isMuted } from './friendPrefs';
import { notify } from './notify';
import { useApp } from './store';
import { notifyMode } from '../ui/drive/driveUx';

/**
 * Crew music queue on the phone (D92). The player phone hosts: it announces the queue to a crew (sealed `open`, no
 * songs), guests who join get fair-ordered snapshots, and songs play through the player's own music app by search
 * (`platform.media.playSearch`). Track ends come from the app's media session (Notification Access); without it the
 * host taps Next. Nothing is stored: a queue lives in memory and ends when the host ends it or the app is wiped.
 * The music app's own now-playing info stays on the host phone (privacy rule); only the queued text is shared.
 */

const TICK_MS = 5_000;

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
}

export const useMusic = create<MusicView>(() => ({
  host: null,
  running: false,
  status: 'waiting',
  lastPlay: null,
  guests: [],
  syncHost: null,
  lastSyncedSongId: null,
}));

export type HostAvailability = 'ok' | 'notHost' | 'noAccess';

const newId = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const track = (np: NowPlaying | null): SessionTrack | null =>
  np ? { title: np.title, artist: np.artist, playing: np.playing, durationMs: np.durationMs } : null;

export class MusicQueues {
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private snapTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSnapAt = 0;
  private watch: TrackWatch | null = null;
  private mediaOff: (() => void) | null = null;
  private appStateOff: { remove(): void } | null = null;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
  ) {}

  start(): void {
    const r = this.crews.router;
    if (!r || this.offs.length) return;
    this.offs.push(r.on('music', (m) => this.onMessage(m)));
    // The tick runs only while a queue exists (hosting or a known guest session): no idle wake-ups.
    this.offs.push(useMusic.subscribe(() => this.syncTimer()));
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
  }

  /** Delete account / wipe. */
  reset(): void {
    this.stopWatching();
    if (this.snapTimer) clearTimeout(this.snapTimer);
    this.snapTimer = null;
    useMusic.setState({ host: null, running: false, status: 'waiting', lastPlay: null, guests: [], syncHost: null, lastSyncedSongId: null });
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
    const h = startHosting(newId('mq'), this.me.deviceId, invited);
    useMusic.setState({ host: h, running: false, status: 'waiting', lastPlay: null });
    const op: MusicOp = { v: 1, op: 'open', s: h.s, t: Date.now() };
    const sent = await Promise.all(invited.map((id) => this.send(id, op)));
    return invited.length === 0 || sent.some(Boolean);
  }

  /** Ends the queue: guests and invited crewmates are told; nothing is kept. */
  endHosting(): void {
    const h = useMusic.getState().host;
    if (!h) return;
    const op: MusicOp = { v: 1, op: 'end', s: h.s, t: Date.now() };
    for (const id of new Set([...h.invited, ...h.guests])) void this.send(id, op);
    this.stopWatching();
    if (this.snapTimer) clearTimeout(this.snapTimer);
    this.snapTimer = null;
    useMusic.setState({ host: null, running: false, status: 'waiting', lastPlay: null });
  }

  hostQueue(song: { title: string; artist: string; url: string | null }): AddError | null {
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
    if (h) this.setHost(hostRemove(h, id));
  }

  /** Starts playback (first tap) or skips to the next song in fair order. */
  playNext(): void {
    const h = useMusic.getState().host;
    if (!h) return;
    const r = hostNext(h);
    this.setHost(r.h);
    useMusic.setState({ running: true });
    if (!r.item) {
      this.stopWatching();
      useMusic.setState({ status: 'waiting' });
      return;
    }
    const before = platform.media.hasAccess() ? track(platform.media.current()) : null;
    const res = platform.media.playSearch({ query: searchQuery(r.item), title: r.item.title, artist: r.item.artist });
    useMusic.setState({ lastPlay: res, status: 'waiting' });
    this.watch = startWatch(Date.now(), before);
    this.startWatching();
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
    const r = observe(this.watch, track(np), Date.now());
    this.watch = r.w;
    const status = watchStatus(r.w, Date.now());
    if (status !== useMusic.getState().status) useMusic.setState({ status });
    if (r.ended) this.playNext();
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
      const ok = platform.os === 'android' && platform.media.hasAccess();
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
  matchHostNow(host: string): MediaSearchResult {
    const g = useMusic.getState().guests.find((x) => x.host === host);
    const cur = g?.cur;
    if (!cur) return 'none';
    const res = platform.media.playSearch({ query: searchQuery(cur), title: cur.title, artist: cur.artist });
    useMusic.setState({ lastPlay: res, lastSyncedSongId: cur.id });
    return res;
  }

  queueTo(host: string, song: { title: string; artist: string; url: string | null }): Promise<boolean> {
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
        const playRes = platform.media.playSearch({
          query: searchQuery(updated.cur),
          title: updated.cur.title,
          artist: updated.cur.artist,
        });
        useMusic.setState({ lastPlay: playRes, lastSyncedSongId: updated.cur.id });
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
