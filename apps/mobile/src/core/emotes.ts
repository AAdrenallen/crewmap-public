import { Asset } from 'expo-asset';
import { recordError } from './errorLog';
import { File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';
import { platform } from '@crewmap/platform';
import { QuipService, fromUtf8, utf8, type QuipMeta, type ReceivedQuip, type SavedQuip } from '@crewmap/p2p';
import {
  DrivingEmoteLimiter,
  EMOTE_LIMITS,
  validateEmote,
  type EmoteMessage,
  EMOTE_EMOJI,
  PRESET_FALLBACK,
  fromWire,
  toWire,
  type EmotePreset,
} from '@crewmap/shared/emotes';
import { catchUpCards, catchUpMode, type CatchUpCard } from '@crewmap/shared/emoteSuggest';
import { lang, t } from '@crewmap/shared/i18n';
import { audioLayers, EDGE_AUDIO, planEdgeBurst, seedOf } from '@crewmap/shared/emoteBurst';
import {
  EMOTE_COMBO,
  aggregateEmotes,
  comboPlan,
  type ComboGroup,
  type PendingEmote,
  type Streak,
  nextStreak,
  streakPop,
} from '@crewmap/shared/emoteCombo';
import type { Crews } from './crews';
import { kvGet, kvSet } from './db';
import { attachFriendLog, isMuted } from './friendPrefs';
import { memoryHooks } from './memoryHooks';
import { notifyMode, emotePopup } from '../ui/drive/driveUx';
import { friendContextNow } from './friendContext';
import { notify } from './notify';
import { useCatchUp } from './catchUp';
import { blipFor, notifyEmoteCollapsed } from './msgNotify';
import { bubbleAlert } from './alertBubble';
import { rideMuted, watchRideEnd } from './rideMutes';
import { useApp } from './store';
import { addReceived, blobUri, blobsOf, quipStore, refreshQuips } from './quips';
import { STINGS, VOICE_LINES, type Sting } from './emoteVoiceAssets';
import { maskCustomLabel, visibleBlipPreview } from './chatSpeech';
import { isBackgroundQuietDriving } from './freeDrive';

/** Non-verbal layer under each preset's announcer line (newer presets reuse their fallback's). */
const LEGACY_STING: Record<string, Sting> = {
  getMeFood: 'pop',
  areWeThereYet: 'whoosh',
  whereAreYou: 'pop',
  hurryUp: 'whoosh',
  callMe: 'pop',
  honkHonk: 'horn',
  onMyWay: 'whoosh',
  missYou: 'pop',
};
const stingOf = (p: EmotePreset): Sting => LEGACY_STING[PRESET_FALLBACK[p]] ?? 'pop';
/** High-energy emotes jump straight from calm on tap 1 to full hype on tap 2; other emotes cross-blend on tap 2 and hit full hype on tap 3+. */
const HYPE_PRESETS = new Set<EmotePreset>(['hurryUp', 'honkHonk', 'onMyWay', 'snowball', 'sleigh']);
function hypeBlend(p: EmotePreset, streakCount: number): number {
  if (streakCount <= 1) return 0;
  if (streakCount === 2) return HYPE_PRESETS.has(p) ? 1 : 0.55;
  return 1;
}
const SEEN_KEY = 'emoteSeen';

const assetUriCache = new Map<number, Promise<string>>();
function assetUri(mod: number): Promise<string> {
  let p = assetUriCache.get(mod);
  if (!p) {
    p = (async () => {
      const a = Asset.fromModule(mod);
      if (!a.localUri) await a.downloadAsync();
      return a.localUri ?? a.uri;
    })();
    assetUriCache.set(mod, p);
  }
  return p;
}

/** Smooth Life360-style gradual audio escalation from tap 1 (gentle) up to tap 8+ (full chorus). */
function stackedLevels(count: number): { stingVol: number; stingRate: number; voiceVol: number; voiceRate: number; chorusMs: number } {
  const step = Math.max(0, count - 1);
  const t = Math.min(1, step / 7);
  return {
    stingVol: 0.34 + t * 0.58,
    stingRate: Math.min(EDGE_AUDIO.maxRate, 1 + step * 0.055),
    voiceVol: 0.58 + t * 0.42,
    voiceRate: Math.min(1.18, 1 + step * 0.025),
    chorusMs: (step % 4) * 30,
  };
}

interface OutboxEntry {
  to: string;
  msg: EmoteMessage;
  t: number;
}

export class Emotes {
  private readonly limiter = new DrivingEmoteLimiter();
  /** Sender-side: last emote sent to each friend (respect their driving limit before sending). */
  private readonly sentAt = new Map<string, number>();
  private offs: (() => void)[] = [];
  /** Sender-side outbox: emotes not yet acknowledged, kept 72 h and re-sent when we are back online. */
  private outbox: OutboxEntry[] = [];
  private outboxLoaded = false;
  private readonly inflight = new Map<string, string>();
  private readonly hooked = new WeakSet<object>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushDelayMs = 30_000;
  /** Receiver-side: catch-up emotes collected until the replay goes quiet, then played as one combo per group. */
  private collected: PendingEmote[] = [];
  private readonly seenKeys = new Set<string>();
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private seenLoaded: Promise<void> | null = null;
  private seenSave: ReturnType<typeof setTimeout> | null = null;
  private cardGroups: ComboGroup[] = [];
  private streak: Streak | null = null;
  /** Optional callback fired when a `needRide` pickup request arrives (D133). */
  onPickupRequest?: (from: string, at: number) => void;
  private finaleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Combos held back while driving; played once stopped. */
  private deferred: ComboGroup[] = [];
  private quips: QuipService | null = null;

  constructor(private readonly net: Crews) {}

  start(): void {
    const r = this.net.router;
    if (!r) return;
    attachFriendLog(r);
    this.quips?.stop();
    this.quips = new QuipService({
      bus: r,
      store: quipStore,
      members: () => Object.keys(useApp.getState().allFriends),
      protocolOf: (p) => useApp.getState().allFriends[p]?.presence ?? null,
      onQuip: (q) => void this.receiveQuip(q),
      legacyEmote: async (peer, c) => {
        await this.send(peer, { preset: 'custom', clip: c.base64, clipMs: c.ms, ...(c.label ? { label: c.label } : {}) });
      },
    });
    this.quips.start();
    void refreshQuips();
    this.inflight.clear();
    if (!this.hooked.has(r)) {
      this.hooked.add(r);
      r.onDelivery((d) => {
        if (d.kind !== 'emote') return;
        const k = this.inflight.get(d.id);
        if (!k) return;
        this.inflight.delete(d.id);
        if (d.ok) void this.dropOutbox(k);
        else this.scheduleFlush();
      });
    }
    void this.flushOutbox();
    const appSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        void this.flushOutbox();
        this.scheduleCombo(0);
      }
    });
    const unsub = useApp.subscribe((s, prev) => {
      const was = prev.driving || prev.nav?.active === true;
      const isNow = s.driving || s.nav?.active === true;
      if (was && !isNow && this.deferred.length) this.playDeferred();
      if (!prev.ready && s.ready) this.scheduleCombo(0);
    });
    this.offs.push(
      () => appSub.remove(),
      unsub,
      watchRideEnd(),
      r.on(
        'emote',
        (m) => {
          let msg: EmoteMessage | null = null;
          try {
            msg = fromWire(JSON.parse(fromUtf8(m.payload)));
          } catch {
            /* malformed payload: ignore */
          }
          if (msg) void this.receive(m.sender, m.id, msg, m.sentAt);
        },
      ),
      r.on('arrival', (m) => {
        let a: { placeId?: string; placeName: string; kind: 'arrive' | 'leave' | 'drivingHome' };
        try {
          a = JSON.parse(fromUtf8(m.payload)) as typeof a;
        } catch {
          return;
        }
        if (!a || typeof a.kind !== 'string' || typeof a.placeName !== 'string') return;
        const name = this.net.doc.profile(m.sender)?.name ?? '';
        const title =
          a.kind === 'arrive'
            ? t('notif.arrived', { name, place: a.placeName })
            : a.kind === 'leave'
              ? t('notif.left', { name, place: a.placeName })
              : t('notif.drivingHome', { name });
        const { ctx, next } = friendContextNow();
        const mode = notifyMode('arrival', ctx, next);
        if (!isMuted(m.sender) && mode !== 'skip')
          void notify(title, '', {
            channel: 'circle',
            silent: mode === 'silent',
            // D142: one banner per friend + place; a leave replaces the arrival, GPS jitter does not stack.
            identifier: a.kind === 'drivingHome' ? `drivehome:${m.sender}` : `arr:${m.sender}:${a.placeId ?? a.placeName}`,
            data: {
              type: a.kind === 'arrive' ? 'arrival' : a.kind === 'leave' ? 'departure' : 'moment',
              friendId: m.sender,
              ...(a.placeId ? { placeId: a.placeId } : {}),
              ...(a.placeName ? { placeName: a.placeName } : {}),
            },
          });
      }),
    );
  }

  stop(): void {
    this.quips?.stop();
    for (const o of this.offs) o();
    this.offs = [];
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.quietTimer) clearTimeout(this.quietTimer);
    if (this.seenSave) clearTimeout(this.seenSave);
    if (this.finaleTimer) clearTimeout(this.finaleTimer);
    this.flushTimer = this.quietTimer = this.seenSave = this.finaleTimer = null;
    this.cardGroups = [];
  }

  /** Whether the friend is driving right now (from their presence). */
  isDriving(friendId: string): boolean {
    const p = useApp.getState().allFriends[friendId]?.presence;
    return !!p && p.act === 'automotive' && Date.now() - p.t < 5 * 60_000;
  }

  /** ms until we may send to a driving friend again (0 = no timeout; recipients can mute per crewmate). */
  cooldown(_friendId: string): number {
    return 0;
  }

  /**
   * Instant local sound feedback when YOU send/spam an emote (Life360-style): starts gentle on tap 1 and
   * gradually stacks volume, pitch, and chorus layers in SoundPool across rapid taps without ever cutting out.
   */
  playSendPreview(preset: EmotePreset, streakCount = 1): void {
    const s = useApp.getState();
    const driving = s.driving || s.nav?.active === true;
    if (driving && (!s.settings.drivingEmoteSound || s.settings.voice !== 'on')) return;
    const lv = stackedLevels(streakCount);
    const scale = driving ? 0.55 : 1;
    if (!driving) {
      void assetUri(STINGS[stingOf(preset)]).then((stingUri) => {
        if (stingUri) void platform.audio.playClip(stingUri, { duckUnderVoice: false, volume: lv.stingVol * scale, rate: lv.stingRate });
      });
    }
    void this.playVoiceTiered(preset, streakCount, {
      driving,
      volume: lv.voiceVol * scale,
      rate: lv.voiceRate,
      chorusMs: driving ? 0 : lv.chorusMs,
    });
  }

  async send(to: string, msg: EmoteMessage, opts?: { bypassCooldown?: boolean; haptic?: boolean }): Promise<boolean> {
    if (validateEmote(msg) || (!opts?.bypassCooldown && this.cooldown(to) > 0)) return false;
    this.sentAt.set(to, Date.now());
    // A chat emote (D139) brings its own key (= its chat id, the same for every crewmate); otherwise a fresh one.
    const k = msg.k ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const full: EmoteMessage = { ...msg, k };
    await this.loadOutbox();
    this.outbox.push({ to, msg: full, t: Date.now() });
    await this.saveOutbox();
    // No router yet (engine still starting, e.g. "Send back" right after a cold start): it waits in the outbox for start().
    if (this.net.router) await this.transmitEmote(to, full, k);
    memoryHooks.sent(to, msg.preset);
    if (opts?.haptic !== false) platform.haptics.play('bounce');
    return true;
  }

  private async transmitEmote(to: string, msg: EmoteMessage, k: string): Promise<void> {
    const r = this.net.router;
    // In flight per recipient: one key may go to several crewmates (D139 crew chat emotes).
    const key = `${to}|${k}`;
    if (!r || [...this.inflight.values()].includes(key)) return;
    const id = await r.sendTo(to, 'emote', utf8(JSON.stringify(toWire(msg))));
    this.inflight.set(id, key);
  }

  private async loadOutbox(): Promise<void> {
    if (this.outboxLoaded) return;
    this.outboxLoaded = true;
    const saved = await kvGet<OutboxEntry[]>('emoteOutbox', []);
    this.outbox = [...saved, ...this.outbox];
  }

  private saveOutbox(): Promise<void> {
    return kvSet('emoteOutbox', this.outbox);
  }

  /** `key` = `to|k` (one crew chat emote is one outbox entry per crewmate). */
  private async dropOutbox(key: string): Promise<void> {
    this.outbox = this.outbox.filter((e) => `${e.to}|${e.msg.k}` !== key);
    await this.saveOutbox();
  }

  /** Re-send everything not yet acknowledged (relays keep it 72 h; the recipient dedupes by `k`). */
  async flushOutbox(): Promise<void> {
    await this.loadOutbox();
    const cutoff = Date.now() - EMOTE_COMBO.outboxMs;
    const before = this.outbox.length;
    this.outbox = this.outbox.filter((e) => e.t > cutoff);
    if (this.outbox.length !== before) await this.saveOutbox();
    for (const e of this.outbox) if (e.msg.k) await this.transmitEmote(e.to, e.msg, e.msg.k);
    if (this.outbox.length) this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushDelayMs = Math.min(this.flushDelayMs * 2, 10 * 60_000);
      void this.flushOutbox();
    }, this.flushDelayMs);
  }

  /** Send a saved quip to one friend or the whole crew ('crew'). Honours the driving cooldown and the crew policy. */
  async sendQuip(to: string, q: SavedQuip): Promise<'ok' | 'cooldown' | 'slow' | 'failed'> {
    if (!this.net.router || !this.quips) return 'failed';
    if (to !== 'crew' && this.cooldown(to) > 0) return 'cooldown';
    const blobs = await blobsOf(q);
    if (!blobs) return 'failed';
    const meta: QuipMeta = { by: q.by, ...(q.cap ? { cap: q.cap } : {}), ...(q.emoji ? { emoji: q.emoji } : {}), ...(q.a ? { a: q.a } : {}), ...(q.i ? { i: q.i } : {}) };
    const r = await this.quips.send(to, meta, blobs);
    if (!r.ok) return r.reason === 'rate limited' ? 'slow' : 'failed';
    if (to !== 'crew') this.sentAt.set(to, Date.now());
    platform.haptics.play('bounce');
    return 'ok';
  }

  /** A friend's quip with all blobs held: popup/sound under the emote driving policy, inbox for "Save to my quips". */
  private async receiveQuip(q: ReceivedQuip): Promise<void> {
    addReceived({ id: q.id, from: q.from, meta: q.meta, at: Date.now() });
    const s = useApp.getState();
    const driving = s.driving || s.nav?.active === true;
    const name = this.net.doc.profile(q.from)?.name ?? '';
    const label = q.meta.cap ?? q.meta.emoji ?? t('emote.custom');
    const safeLabel = maskCustomLabel(q.meta.cap ?? q.meta.emoji, t('emote.custom'), s.settings.hideChatPreviews);
    const fc = friendContextNow();
    if (AppState.currentState !== 'active') {
      const mode = notifyMode('emote', fc.ctx, fc.next);
      if (!isMuted(q.from) && !rideMuted(q.from) && mode !== 'skip')
        void notifyEmoteCollapsed({ from: q.from, name, preset: 'custom', emoji: q.meta.emoji ?? EMOTE_EMOJI.custom, label: safeLabel, silent: mode === 'silent' });
      if (!isMuted(q.from) && !rideMuted(q.from) && mode !== 'skip') this.bubble(q.from, q.meta.cap ? `${q.meta.emoji ?? EMOTE_EMOJI.custom} ${safeLabel}` : safeLabel);
      if (!isMuted(q.from) && !rideMuted(q.from)) {
        this.collected.push({ id: `${q.from}:quip:${q.k}`, from: q.from, preset: 'custom', label, sentAt: q.sentAt });
        this.scheduleCombo(EMOTE_COMBO.quietMs);
      }
      return;
    }
    if (rideMuted(q.from)) return this.logMuted(q.from);
    if (Date.now() - q.sentAt > EMOTE_COMBO.freshMs || !this.limiter.allow(q.from, Date.now(), driving)) return;
    const clipUri = q.meta.a ? await blobUri(q.meta.a, true) : null;
    const imageUri = q.meta.i ? await blobUri(q.meta.i, false) : null;
    const shown = emotePopup(fc.ctx, fc.next, s.settings.drivingEmotePopups);
    const preview = visibleBlipPreview(label, s.settings.hideChatPreviews);
    if (!shown && (!driving || s.settings.drivingEmotePopups)) blipFor({ thread: q.from, from: q.from, name, kind: 'quip', viewing: false, muted: isMuted(q.from), overlayShown: false, ...(preview !== undefined ? { preview } : {}) });
    if (shown) {
      useApp.getState().set({
        emotes: [
          ...useApp.getState().emotes,
          {
            id: `quip-${q.from}-${q.k}`,
            from: q.from,
            msg: { preset: 'custom', label },
            at: Date.now(),
            quip: { id: q.id, meta: q.meta, ...(imageUri ? { imageUri } : {}) },
            ...(clipUri ? { clipUri } : {}),
          },
        ],
      });
    }
    // Sound only when the emote policy allows it and not in background quiet-driving mode.
    if (clipUri && !isBackgroundQuietDriving() && (!driving || (s.settings.drivingEmoteSound && s.settings.voice === 'on'))) void platform.audio.playClip(clipUri, { duckUnderVoice: driving });
    platform.haptics.play('bounce');
  }

  /** Record a custom clip (≤ 5 s, size-capped) → base64. */
  async recordClip(onStart?: () => void): Promise<{ clip: string; clipMs: number } | null> {
    if (
      (await platform.audio.micPermission()) !== 'granted' &&
      (await platform.audio.requestMic()) !== 'granted'
    )
      return null;
    const r = await platform.audio.record(EMOTE_LIMITS.maxClipMs, onStart);
    try {
      // A tap that is too short to be a shout is dropped.
      if (!r.uri || r.durationMs < 400 || r.bytes > EMOTE_LIMITS.maxClipBytes) return null;
      const clip = await new File(r.uri).base64();
      return { clip, clipMs: Math.min(r.durationMs, EMOTE_LIMITS.maxClipMs) };
    } finally {
      if (r.uri) {
        try { new File(r.uri).delete(); } catch { /* ignore */ }
      }
    }
  }

  stopRecording(): Promise<void> {
    return platform.audio.stopRecording();
  }

  /** D139: the bubble half of a chat emote whose live copy arrived (set by the engine to Chat.addPairedBubble). */
  onPairedEmote?: (from: string, msg: EmoteMessage, sentAt: number) => void;

  /** D139: a paired chat emote line arrived: run its effect, deduped with the live copy by sender:k. */
  receivePaired(from: string, k: string, preset: EmotePreset, sentAt: number): void {
    void this.receive(from, k, { preset, k }, sentAt).catch(() => undefined);
  }

  private async receive(from: string, id: string, msg: EmoteMessage, sentAt: number): Promise<void> {
    if (validateEmote(msg)) return;
    // Dedupe by the sender's key (re-sent copies), never by emote type: rapid repeats all count.
    const key = `${from}:${msg.k ?? id}`;
    await this.loadSeen();
    if (this.seenKeys.has(key)) return;
    this.seenKeys.add(key);
    if (this.seenKeys.size > EMOTE_COMBO.seenCap) this.seenKeys.delete(this.seenKeys.values().next().value as string);
    this.saveSeenSoon();
    // Sent from a chat: make sure its bubble exists too (the chat line may be late, or never come).
    if (typeof msg.th === 'string') this.onPairedEmote?.(from, msg, sentAt);
    if (msg.preset === 'needRide' && !isMuted(from) && !rideMuted(from)) {
      this.onPickupRequest?.(from, sentAt);
    }
    // Away: the system notification goes out now (a JS timer may never fire while backgrounded), collapsed per sender.
    if (AppState.currentState !== 'active') this.notifyAway(from, msg);
    // Live and in the foreground: play right away. Anything else (catch-up replay, background) is collected.
    if (Date.now() - sentAt > EMOTE_COMBO.freshMs || AppState.currentState !== 'active') {
      this.collected.push({
        id: key,
        from,
        preset: msg.preset,
        ...(msg.preset === 'custom' ? { label: msg.label ?? t('emote.custom') } : {}),
        sentAt,
      });
      this.scheduleCombo(EMOTE_COMBO.quietMs);
      return;
    }
    await this.playLive(from, id, msg);
  }

  private scheduleCombo(ms: number): void {
    if (!this.collected.length) return;
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      this.settleCollected();
    }, ms);
  }

  private notifyAway(from: string, msg: EmoteMessage): void {
    const fc = friendContextNow();
    const mode = notifyMode('emote', fc.ctx, fc.next);
    if (isMuted(from) || rideMuted(from) || mode === 'skip') return;
    const hide = useApp.getState().settings.hideChatPreviews;
    const label = msg.preset === 'custom' ? maskCustomLabel(msg.label, t('emote.custom'), hide) : t(`emote.${msg.preset}`);
    void notifyEmoteCollapsed({ from, name: this.net.doc.profile(from)?.name ?? '', preset: msg.preset, emoji: EMOTE_EMOJI[msg.preset], label, silent: mode === 'silent' });
    this.bubble(from, `${EMOTE_EMOJI[msg.preset]} ${label}`);
  }

  /** Alert bubble over other apps (D85) for an emote received while away, under the driving-popup setting. */
  private bubble(from: string, line: string): void {
    const s = useApp.getState();
    if (!s.settings.drivingEmotePopups) return;
    const f = this.net.doc.profile(from);
    bubbleAlert({ kind: 'emote', id: from, title: f?.name ?? '', body: line, ...(f ? { color: f.car.color } : {}), path: `/friend/${encodeURIComponent(from)}` });
  }

  private loadSeen(): Promise<void> {
    this.seenLoaded ??= kvGet<string[]>(SEEN_KEY, []).then(
      (keys) => {
        for (const k of keys) this.seenKeys.add(k);
      },
      () => undefined,
    );
    return this.seenLoaded;
  }

  private saveSeenSoon(): void {
    if (this.seenSave) return;
    this.seenSave = setTimeout(() => {
      this.seenSave = null;
      void kvSet(SEEN_KEY, [...this.seenKeys].slice(-EMOTE_COMBO.seenCap)).catch(() => undefined);
    }, 2000);
  }

  /** Replay went quiet: once foreground and booted, celebrate what was missed (the notifications already went out). */
  private settleCollected(): void {
    if (!this.collected.length) return;
    // Background: keep collecting, AppState 'active' re-arms this. Not ready: the store's ready flip re-arms it.
    if (AppState.currentState !== 'active' || !useApp.getState().ready) return;
    const summary = aggregateEmotes(this.collected, Date.now());
    this.collected = [];
    if (summary.stale.length) {
      const digest = { ...useApp.getState().emoteDigest };
      for (const st of summary.stale) {
        const prev = digest[st.from];
        digest[st.from] = { count: (prev?.count ?? 0) + st.count, latestAt: Math.max(prev?.latestAt ?? 0, st.latestAt) };
      }
      useApp.getState().set({ emoteDigest: digest });
    }
    const live = summary.groups.filter((g) => {
      if (!rideMuted(g.from)) return true;
      this.logMuted(g.from, g.count, g.latestAt);
      return false;
    });
    if (!live.length) return;
    const s = useApp.getState();
    const mode = catchUpMode({ driving: s.driving, navigating: s.nav?.active === true, soundWhileDriving: s.settings.drivingEmoteSound && s.settings.voice === 'on' });
    this.cardGroups = [...this.cardGroups, ...live];
    useCatchUp.getState().enqueue(catchUpCards(live), mode.style, mode.sound);
    // Driving: the toast is all; the big combos wait until we stop.
    if (mode.style === 'toast') for (const g of live) if (g.count > 1) this.deferred.push(g);
  }

  /** The fanfare shows a sender's card: burst (and sound when allowed) for their biggest group; the card carries the total. */
  playCard(c: CatchUpCard, sound: boolean): void {
    const mine = this.cardGroups.filter((g) => g.from === c.from).sort((x, y) => y.count - x.count);
    this.cardGroups = this.cardGroups.filter((g) => g.from !== c.from);
    const top = mine[0];
    if (top) void this.playCombo(top, sound);
  }

  /** Ride-muted emotes are not shown or played, only counted into the friend's emote digest. */
  private logMuted(from: string, count = 1, at = Date.now()): void {
    const digest = { ...useApp.getState().emoteDigest };
    const prev = digest[from];
    digest[from] = { count: (prev?.count ?? 0) + count, latestAt: Math.max(prev?.latestAt ?? 0, at) };
    useApp.getState().set({ emoteDigest: digest });
  }

  private comboItem(g: ComboGroup, count: number) {
    return {
      id: `combo-${g.from}-${g.preset}-${g.latestAt}`,
      from: g.from,
      msg: { preset: g.preset, ...(g.label ? { label: g.label } : {}) } as EmoteMessage,
      at: Date.now(),
      count,
    };
  }

  private playDeferred(): void {
    const list = this.deferred;
    this.deferred = [];
    for (const g of list) {
      if (rideMuted(g.from)) this.logMuted(g.from, g.count, g.latestAt);
      else void this.playCombo(g);
    }
  }

  private async playCombo(g: ComboGroup, sound = true): Promise<void> {
    // Front of the queue: the overlay shows it now, in sync with the sound and haptics below.
    const item = this.comboItem(g, g.count);
    useApp.getState().set({ emotes: [item, ...useApp.getState().emotes] });
    const plan = comboPlan(g.count);
    plan.offsetsMs.forEach((off, i) => setTimeout(() => {
      if (!isBackgroundQuietDriving()) platform.haptics.play(i === plan.bursts - 1 ? 'success' : 'bounce');
    }, off));
    if (g.preset === 'custom' || !sound) return;
    // Announcer line first, then escalating stings under the cascade (same planner as the overlay), cheer finale.
    const screen = { w: 400, h: 800 };
    const layers = audioLayers(planEdgeBurst({ screen, count: g.count, driving: false, occupied: [], seed: seedOf(item.id) }), g.count);
    void this.playVoiceTiered(g.preset, g.count, { driving: false, volume: 0.9, rate: 1, chorusMs: 0 });
    const sting = await assetUri(STINGS[stingOf(g.preset)]);
    for (const l of layers) setTimeout(() => {
      if (!isBackgroundQuietDriving()) void platform.audio.playClip(sting, { duckUnderVoice: false, volume: l.volume, rate: l.rate });
    }, l.delayMs + 250);
    if (g.count >= 3) {
      const cheer = await assetUri(STINGS.cheer);
      setTimeout(() => {
        if (!isBackgroundQuietDriving()) void platform.audio.playClip(cheer, { duckUnderVoice: false, volume: 0.6 });
      }, plan.durationMs - 600);
    }
  }

  /** Rapid repeats from one sender grow the existing popup into a running combo. True when it handled this one. */
  private async liveStreak(from: string, id: string, msg: EmoteMessage): Promise<boolean> {
    const st = nextStreak(this.streak, from, msg.preset, Date.now(), id);
    this.streak = st;
    if (this.finaleTimer) clearTimeout(this.finaleTimer);
    this.finaleTimer = setTimeout(() => {
      // Quiet again: finale for a streak worth celebrating.
      if (!isBackgroundQuietDriving() && this.streak?.id === st.id && st.count >= 3) {
        platform.haptics.play('success');
        void assetUri(STINGS.cheer).then((u) => {
          if (!isBackgroundQuietDriving()) return platform.audio.playClip(u, { duckUnderVoice: false, volume: 0.6 });
        });
      }
      this.finaleTimer = null;
    }, EMOTE_COMBO.liveQuietMs);
    if (!st.continued || msg.preset === 'custom') return false;
    const pop = streakPop(st.count);
    const cur = useApp.getState().emotes;
    const i = cur.findIndex((e) => e.id === st.id);
    if (i < 0) return false;
    {
      const next = cur.slice();
      next[i] = { ...cur[i]!, count: st.count, live: true, at: Date.now() };
      useApp.getState().set({ emotes: next });
    }
    platform.haptics.play('bounce');
    if (pop.sound) {
      // Gradually stack BOTH the announcer voice and escalating sting so overlapping emotes chorus & grow fuller together.
      const lv = stackedLevels(st.count);
      const stingUri = await assetUri(STINGS[stingOf(msg.preset)]);
      if (stingUri) void platform.audio.playClip(stingUri, { duckUnderVoice: false, volume: Math.max(lv.stingVol, pop.volume * 0.85), rate: lv.stingRate });
      void this.playVoiceTiered(msg.preset, st.count, { driving: false, volume: lv.voiceVol, rate: lv.voiceRate, chorusMs: lv.chorusMs });
    }
    return true;
  }

  private async playLive(from: string, id: string, msg: EmoteMessage): Promise<void> {
    const s = useApp.getState();
    const driving = s.driving || s.nav?.active === true;
    const fc = friendContextNow();
    const name = this.net.doc.profile(from)?.name ?? '';
    if (rideMuted(from)) {
      this.logMuted(from);
      return;
    }
    if (!this.limiter.allow(from, Date.now(), driving)) return;
    if (!driving && AppState.currentState === 'active' && (await this.liveStreak(from, id, msg))) return;
    let clipUri: string | undefined;
    if (msg.preset === 'custom' && msg.clip) {
      // A full disk costs the sound, never the emote.
      try {
        const f = new File(Paths.cache, `emote-${id.replace(/[^a-z0-9]/gi, '')}.m4a`);
        f.create({ overwrite: true });
        await f.write(msg.clip, { encoding: 'base64' });
        clipUri = f.uri;
      } catch (e) {
        recordError('js', e);
      }
    }
    const storedMsg = clipUri && msg.clip ? { ...msg, clip: undefined } : msg;
    const showPopup = emotePopup(fc.ctx, fc.next, s.settings.drivingEmotePopups);
    const playSound = !isBackgroundQuietDriving() && (!driving || (s.settings.drivingEmoteSound && s.settings.voice === 'on'));
    if (showPopup) {
      useApp
        .getState()
        .set({
          emotes: [
            ...useApp.getState().emotes,
            { id, from, msg: storedMsg, at: Date.now(), ...(clipUri ? { clipUri } : {}) },
          ],
        });
    } else if (AppState.currentState === 'active' && (!driving || s.settings.drivingEmotePopups)) {
      const emLabel = msg.preset === 'custom' ? (msg.label ?? t('emote.custom')) : t(`emote.${msg.preset}`);
      const preview = msg.preset === 'custom' ? visibleBlipPreview(emLabel, s.settings.hideChatPreviews) : emLabel;
      blipFor({ thread: from, from, name, kind: 'emote', viewing: false, muted: isMuted(from), overlayShown: false, ...(preview !== undefined ? { preview } : {}) });
    }
    if (playSound) {
      // Start gently on tap 1 so rapid follow-ups build up smoothly; while driving, duck announcer line under nav voice.
      const lv = stackedLevels(1);
      if (clipUri) {
        void platform.audio.playClip(clipUri, { duckUnderVoice: driving, volume: driving ? 0.45 : lv.voiceVol });
      } else if (msg.preset !== 'custom') {
        void this.playVoiceTiered(msg.preset, 1, { driving, volume: driving ? 0.45 : lv.voiceVol, rate: 1, chorusMs: 0 });
      }
      if (!driving && !clipUri && msg.preset !== 'custom') {
        const sting = await assetUri(STINGS[stingOf(msg.preset)]);
        void platform.audio.playClip(sting, { duckUnderVoice: false, volume: lv.stingVol });
      }
    }
  }

  /**
   * Transitions smoothly from calm (index 0) on tap 1 -> cross-layered calm+hype on tap 2 -> full hype (index 1) on tap 3+
   * (or immediate hype on tap 2 for high-urgency presets like Hurry up / Honk honk / On my way).
   */
  private async playVoiceTiered(
    p: EmotePreset,
    streakCount: number,
    opts: { driving: boolean; volume: number; rate: number; chorusMs: number },
  ): Promise<void> {
    const list = VOICE_LINES[lang()][p];
    if (!list.length) return;
    const blend = list.length > 1 ? hypeBlend(p, streakCount) : 0;
    const fire = (uri: string, vol: number, delayMs: number) => {
      const run = () => void platform.audio.playClip(uri, { duckUnderVoice: opts.driving, volume: Math.min(1, vol), rate: opts.rate });
      if (delayMs > 0) setTimeout(run, delayMs);
      else run();
    };
    if (blend <= 0) {
      const calmUri = await assetUri(list[0]!);
      fire(calmUri, opts.volume, opts.chorusMs);
    } else if (blend >= 1) {
      const hypeUri = await assetUri(list[1]!);
      fire(hypeUri, opts.volume, opts.chorusMs);
    } else {
      const [calmUri, hypeUri] = await Promise.all([assetUri(list[0]!), assetUri(list[1]!)]);
      fire(calmUri, opts.volume * (1 - blend * 0.45), opts.chorusMs);
      fire(hypeUri, opts.volume * (0.35 + blend * 0.65), opts.chorusMs + 22);
    }
  }
}
