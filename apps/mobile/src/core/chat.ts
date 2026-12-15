import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { chatNotif, notifIdFor } from '@crewmap/shared/messaging';
import { platform } from '@crewmap/platform';
import {
  CHAT_MAX_CHARS,
  ChatStore,
  crewOfThread,
  decodeChat,
  encodeChat,
  hex,
  sodium,
  threadOf,
  unb64,
  type ChatMessage,
  type DeviceIdentity,
  type StoredChat,
} from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { decodeRideCard } from '@crewmap/shared/driving';
import { decodeEmoteChat } from '@crewmap/shared/emotes';
import type { Crews } from './crews';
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
        if (!id) return;
        this.pending.delete(d.id);
        if (d.ok) this.delivered.add(id);
        else if (this.delivered.has(id)) return;
        void chatDb.setStatus(id, d.ok ? 'delivered' : 'failed').then(() => this.bump());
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
    const msg: ChatMessage = {
      id: hex(sodium().randombytes_buf(12)),
      from: this.me.deviceId,
      to: crewId ? null : thread,
      text,
      t: Date.now(),
      ...(att ? { att } : {}),
    };
    let envId = '';
    if (crewId) {
      envId = await this.crews.broadcastIn(crewId, 'chat', encodeChat(msg));
    } else {
      const pk = this.crews.boxPkOf(thread);
      if (pk) envId = (await this.crews.router?.sendTo(thread, 'chat', encodeChat(msg, unb64(pk)))) ?? '';
    }
    const row: StoredChat = { ...msg, thread, mine: true, status: envId ? 'sent' : 'failed', read: true };
    // Register pending ack before persisting so fast direct-link acks are never missed.
    if (envId && !crewId) this.pending.set(envId, msg.id);
    await this.store.add(row);
    this.bump();
    return !!envId;
  }

  /** Re-transmit a failed message in place (updates its delivery status without duplicating the row). */
  async retry(row: StoredChat): Promise<boolean> {
    if (!row.mine || row.status !== 'failed' || this.retrying.has(row.id) || this.delivered.has(row.id)) return false;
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
      };
      let envId = '';
      if (crewId) {
        envId = await this.crews.broadcastIn(crewId, 'chat', encodeChat(msg));
      } else {
        const pk = this.crews.boxPkOf(row.thread);
        if (pk) envId = (await this.crews.router?.sendTo(row.thread, 'chat', encodeChat(msg, unb64(pk)))) ?? '';
      }
      if (!envId) return false;
      if (!crewId) this.pending.set(envId, row.id);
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

  private async receive(payload: Uint8Array, sender: string, crewId: string): Promise<void> {
    const m = decodeChat(payload, sender, this.me);
    if (!m || m.from === this.me.deviceId) return;
    const thread = threadOf(m, this.me.deviceId, crewId);
    const s = useApp.getState();
    const viewing = s.chatOpen === thread && AppState.currentState === 'active';
    if (!(await this.store.add({ ...m, thread, mine: false, status: 'delivered', read: viewing }))) return;
    await this.refreshUnread();
    this.bump();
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
