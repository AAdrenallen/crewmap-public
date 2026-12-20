import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { chatNotif, notifIdFor } from '@crewmap/shared/messaging';
import { platform } from '@crewmap/platform';
import {
  CHAT_MAX_CHARS,
  ChatStore,
  crewOfThread,
  bubbleFromEmote,
  decodeChat,
  effectFromChat,
  encodeChat,
  hex,
  pairedEmote,
  shownStatus,
  sodium,
  threadOf,
  unb64,
  type ChatMessage,
  type DeviceIdentity,
  type StoredChat,
} from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { decodeRideCard } from '@crewmap/shared/driving';
import { decodeEmoteChat, type EmoteMessage, type EmotePreset } from '@crewmap/shared/emotes';
import type { Crews } from './crews';
import type { Emotes } from './emotes';
import { chatDb } from './db';
import { say } from './nav';
import { isMuted } from './friendPrefs';
import { notifyMode } from '../ui/drive/driveUx';
import { friendContextNow } from './friendContext';
import { notify } from './notify';
import { blipFor, useBlips } from './msgNotify';
import { bubbleAlert } from './alertBubble';
import { rideMuted } from './rideMutes';
import { useApp } from './store';
import { canSpeakChatNow, ChatSpeechQueue, formatChatSpeech, visibleBlipPreview } from './chatSpeech';

/**
 * Chat (1:1 and crew). Messages ride router kind `chat` through the crew's policy; 1:1 text is sealed to the
 * recipient (see packages/p2p/src/chat.ts). History lives only in the local `chat` table.
 */
export class Chat {
  readonly store = new ChatStore(chatDb);
  /** Envelope id → chat id, for delivery acks (this session). */
  private readonly pending = new Map<string, string>();
  /** Chat ids already confirmed delivered this session (prevents a late failed retry from downgrading). */
  private readonly delivered = new Set<string>();
  /** In-flight retry guard per chat id (prevents duplicate sends on rapid double-tap). */
  private readonly retrying = new Set<string>();
  /** Acks seen before their send resolved (envelope id → ok). */
  private readonly earlyAcks = new Map<string, boolean>();
  /** Set by the engine: carries the live half of an emote sent from a chat (D139). */
  emotes: Emotes | null = null;
  private readonly speechQueue = new ChatSpeechQueue();
  private offs: (() => void)[] = [];
  private deliveryHooked = false;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
  ) {}

  start(): void {
    const r = this.crews.router;
    if (!r) return;
    this.stop();
    this.offs.push(
      r.on('chat', (m, crewId) => void this.receive(m.payload, m.sender, crewId)),
      useApp.subscribe((s) => {
        if (!s.settings.readChatAloud || s.settings.voice !== 'on') {
          this.speechQueue.clear();
          return;
        }
        const nextM = s.nav?.active ? (s.nav.progress?.next?.distanceM ?? null) : null;
        for (const item of this.speechQueue.flush(nextM, Date.now())) say(item.text, 'guidance', item.names);
      }),
    );
    if (!this.deliveryHooked) {
      this.deliveryHooked = true;
      r.onDelivery((d) => {
        if (d.kind !== 'chat') return;
        const id = this.pending.get(d.id);
        if (!id) {
          // An ack that beat sendTo's promise: `track` applies it once the envelope id is known (bounded).
          this.earlyAcks.set(d.id, d.ok);
          if (this.earlyAcks.size > 64) this.earlyAcks.delete(this.earlyAcks.keys().next().value as string);
          return;
        }
        this.pending.delete(d.id);
        this.applyDelivery(id, d.ok);
      });
    }
    void this.refreshUnread();
  }

  stop(): void {
    for (const o of this.offs) o();
    this.offs = [];
    this.speechQueue.clear();
  }

  /** Send text to a thread (friend deviceId or `crew:<id>`). Returns false when no crew may carry it. */
  /** `att`: a route / location card (D93); `raw` is its plain-text fallback for older builds. */
  async send(thread: string, raw: string, att?: ChatMessage['att']): Promise<boolean> {
    const text = raw.trim().slice(0, CHAT_MAX_CHARS);
    if (!text) return false;
    const crewId = crewOfThread(thread);
    return this.sendMsg(thread, {
      id: hex(sodium().randombytes_buf(12)),
      from: this.me.deviceId,
      to: crewId ? null : thread,
      text,
      t: Date.now(),
      ...(att ? { att } : {}),
    });
  }

  /**
   * An emote tapped in a chat (D139): one chat line and one live emote per recipient, sharing one id, so every
   * recipient gets exactly one bubble and one effect whichever copy arrives first (packages/p2p/src/emoteChat.ts).
   */
  async sendEmote(thread: string, preset: EmotePreset): Promise<boolean> {
    const crewId = crewOfThread(thread);
    const { chat, emote } = pairedEmote({ id: hex(sodium().randombytes_buf(12)), from: this.me.deviceId, thread, preset, label: t(`emote.${preset}`), now: Date.now() });
    const to = crewId ? (useApp.getState().crews.find((c) => c.id === crewId)?.memberIds ?? []).filter((m) => m !== this.me.deviceId) : [thread];
    for (const m of to) void this.emotes?.send(m, emote, { haptic: false }).catch(() => undefined);
    return this.sendMsg(thread, chat);
  }

  /** Local echo first (`pending`), then the network; delivery never moves backwards. */
  private async sendMsg(thread: string, msg: ChatMessage): Promise<boolean> {
    const crewId = crewOfThread(thread);
    await this.store.add({ ...msg, thread, mine: true, status: 'pending', read: true });
    this.bump();
    // A throw: the row is already shown, it turns failed and one tap retries it (no lost text, no duplicate).
    const envId = await this.transmit(thread, msg).catch(() => '');
    if (!this.delivered.has(msg.id)) await chatDb.setStatus(msg.id, envId ? 'sent' : 'failed');
    this.bump();
    if (envId && !crewId) this.track(envId, msg.id);
    return !!envId;
  }

  private async transmit(thread: string, msg: ChatMessage): Promise<string> {
    const crewId = crewOfThread(thread);
    if (crewId) return this.crews.broadcastIn(crewId, 'chat', encodeChat(msg));
    const pk = this.crews.boxPkOf(thread);
    return pk ? ((await this.crews.router?.sendTo(thread, 'chat', encodeChat(msg, unb64(pk)))) ?? '') : '';
  }

  /** Delivery tracking for a 1:1 send; an ack that beat `sendTo`'s promise (fast direct link) is applied now. */
  private track(envId: string, chatId: string): void {
    const early = this.earlyAcks.get(envId);
    if (early === undefined) {
      this.pending.set(envId, chatId);
      return;
    }
    this.earlyAcks.delete(envId);
    this.applyDelivery(chatId, early);
  }

  private applyDelivery(chatId: string, ok: boolean): void {
    if (ok) this.delivered.add(chatId);
    else if (this.delivered.has(chatId)) return;
    void chatDb.setStatus(chatId, ok ? 'delivered' : 'failed').then(() => this.bump());
  }

  /** Re-transmit a failed (or cut-off pending) message in place (updates its status without duplicating the row). */
  async retry(row: StoredChat): Promise<boolean> {
    if (!row.mine || shownStatus(row, Date.now()) !== 'failed' || this.retrying.has(row.id) || this.delivered.has(row.id)) return false;
    this.retrying.add(row.id);
    try {
      const crewId = crewOfThread(row.thread);
      const msg: ChatMessage = {
        id: row.id,
        from: row.from,
        to: row.to,
        text: row.text,
        t: Date.now(),
        ...(row.att ? { att: row.att } : {}),
        // `em` is not persisted: a retried emote line goes out unpaired; its live copy (72 h emote outbox) still carries the effect.
      };
      const envId = await this.transmit(row.thread, msg);
      if (!envId) {
        if (row.status === 'pending') await chatDb.setStatus(row.id, 'failed');
        this.bump();
        return false;
      }
      if (!crewId) this.track(envId, row.id);
      if (!this.delivered.has(row.id)) await chatDb.setStatus(row.id, 'sent');
      this.bump();
      return true;
    } finally {
      this.retrying.delete(row.id);
    }
  }

  thread(thread: string): Promise<StoredChat[]> {
    return this.store.thread(thread);
  }

  async markRead(thread: string): Promise<void> {
    await this.store.markRead(thread);
    await this.refreshUnread();
    useBlips.getState().dismiss(thread);
    void Notifications.dismissNotificationAsync(notifIdFor('chat', thread)).catch(() => undefined);
  }

  async purge(retentionDays: number): Promise<void> {
    await this.store.purge(retentionDays, Date.now());
    await this.refreshUnread();
  }

  async deleteThread(thread: string): Promise<void> {
    await this.store.deleteThread(thread);
    await this.refreshUnread();
    this.bump();
  }

  async refreshUnread(): Promise<void> {
    useApp.getState().set({ chatUnread: await this.store.unread() });
  }

  private bump(): void {
    useApp.getState().set({ chatRev: useApp.getState().chatRev + 1 });
  }

  /**
   * D139: the live emote copy of a chat emote arrived (possibly before or without its chat line): store its bubble.
   * The chat line, if it comes, is the same id and is dropped as a duplicate. No notice here: the emote makes it.
   */
  async addPairedBubble(from: string, msg: EmoteMessage, sentAt: number): Promise<void> {
    if (msg.preset === 'custom') return;
    const s = useApp.getState();
    const row = bubbleFromEmote(from, msg, sentAt, {
      me: this.me.deviceId,
      label: t(`emote.${msg.preset}`),
      sharesCrew: (crewId) => !!s.crews.find((c) => c.id === crewId)?.memberIds.includes(from),
    });
    if (!row) return;
    const viewing = s.chatOpen === row.thread && AppState.currentState === 'active';
    if (!(await this.store.add({ ...row, read: viewing }))) return;
    await this.refreshUnread();
    this.bump();
  }

  private async receive(payload: Uint8Array, sender: string, crewId: string): Promise<void> {
    const m = decodeChat(payload, sender, this.me);
    if (!m || m.from === this.me.deviceId) return;
    const thread = threadOf(m, this.me.deviceId, crewId);
    const s = useApp.getState();
    const viewing = s.chatOpen === thread && AppState.currentState === 'active';
    if (!(await this.store.add({ ...m, thread, mine: false, status: 'delivered', read: viewing }))) return;
    await this.refreshUnread();
    this.bump();
    // D139: a paired emote line also stands for its live emote (deduped with the emote copy by sender:id).
    const fx = effectFromChat(m);
    if (fx) this.emotes?.receivePaired(m.from, fx.k, fx.preset, m.t);
    if (viewing) return;
    // Emote messages (1:1 and crew) are paired with live emote packets (which play sound/pop/notification); avoid double-notifying.
    if (!m.att && decodeEmoteChat(m.text) !== null) return;
    const name = this.crews.doc.profile(m.from)?.name ?? s.allFriends[m.from]?.profile.name ?? '';
    const crewName = m.to === null ? (s.crews.find((c) => c.id === crewId)?.name ?? '') : '';
    const title = crewName ? t('notif.chatCrew', { name, crew: crewName }) : name;
    const driving = s.driving || s.nav?.active === true;
    const shownText = decodeRideCard(m.text) ? t('rideCard.title') : m.text;
    // While driving: silent, never read aloud unless the owner opted in (and voice is fully on).
    const { ctx, next } = friendContextNow();
    // Ride mutes ('Mute {name}' / 'Mute all', until the ride ends) silence chat notices too.
    const muted = isMuted(m.from) || rideMuted(m.from);
    const foreground = AppState.currentState === 'active';
    // Foreground: the chat bubble (with smooth message snippet unless previews are hidden) plus a quiet banner; background: one updating notification.
    if (foreground) {
      const preview = visibleBlipPreview(shownText, s.settings.hideChatPreviews);
      blipFor({ thread, from: m.from, name, kind: crewName ? 'chatCrew' : 'chat1', viewing, muted, ...(preview !== undefined ? { preview } : {}) });
    }
    if (!(foreground && viewing) && !muted && notifyMode('chat', ctx, next) !== 'skip') {
      const n = chatNotif(
        { title, text: shownText, unread: useApp.getState().chatUnread[thread] ?? 1, hidePreview: s.settings.hideChatPreviews },
        { count: (k) => t('notif.newMsgs', { n: String(k) }), hidden: t('notif.newMsg') },
      );
      void notify(n.title, n.body, {
        channel: 'circle',
        silent: foreground || notifyMode('chat', ctx, next) === 'silent',
        identifier: notifIdFor('chat', thread),
        data: { type: 'chat', chatId: thread, friendId: m.from },
      }).catch(() => undefined);
      // Away and driving: also the alert bubble over the navigation app (D85; previews hidden = "New message").
      if (!foreground) {
        const color = s.allFriends[m.from]?.profile.car.color;
        bubbleAlert({
          kind: 'message',
          id: thread,
          title,
          body: visibleBlipPreview(shownText, s.settings.hideChatPreviews) ?? t('notif.newMsg'),
          ...(color ? { color } : {}),
          path: `/chat/${encodeURIComponent(thread)}`,
        });
      }
    }
    if (driving && !muted && s.settings.voice === 'on' && s.settings.readChatAloud) {
      const speech = formatChatSpeech({ name, crewName, text: shownText });
      if (speech.text) {
        if (canSpeakChatNow(next)) say(speech.text, 'guidance', speech.names);
        else this.speechQueue.push({ ...speech, at: Date.now() });
      }
    } else if (!driving && AppState.currentState === 'active') platform.haptics.play('bounce');
  }
}
