import { decodeEmoteChat, encodeEmoteChat, type EmoteMessage, type EmotePreset } from '@crewmap/shared/emotes';
import { crewOfThread, crewThread, validateChat, type ChatMessage, type StoredChat } from './chat';

/**
 * An emote sent from a chat (D139) travels as two messages that share one id: the chat line (`em: 1`, kind `chat`)
 * and the live emote (kind `emote`, key `k` = that id, `th` = its thread). The receiver makes one bubble and one
 * effect from whichever copy arrives first: the bubble is deduped by chat id in the chat store, the effect by
 * `sender:k` in the emote pipeline. Unpaired messages (older senders: no `em`, random `k`, no `th`) keep the old
 * behaviour, so nothing doubles across versions.
 */
export const EMOTE_CHAT_DM = 'dm';

export interface PairedEmote {
  chat: ChatMessage;
  emote: EmoteMessage;
}

/** Sender: both copies for an emote tapped in `thread` (a friend's deviceId or `crew:<id>`). */
export function pairedEmote(o: { id: string; from: string; thread: string; preset: EmotePreset; label: string; now: number }): PairedEmote {
  const crewId = crewOfThread(o.thread);
  return {
    chat: { id: o.id, from: o.from, to: crewId ? null : o.thread, text: encodeEmoteChat(o.preset, o.label), t: o.now, em: 1 },
    emote: { preset: o.preset, k: o.id, th: crewId ? crewThread(crewId) : EMOTE_CHAT_DM },
  };
}

/** The key both copies share in the emote pipeline's dedupe. */
export const emoteEffectKey = (from: string, k: string): string => `${from}:${k}`;

/** Receiver, chat copy: the effect it stands for (keyed by the chat id), or null when it is not a paired emote. */
export function effectFromChat(m: ChatMessage): { preset: EmotePreset; k: string } | null {
  if (m.em !== 1 || m.att) return null;
  const preset = decodeEmoteChat(m.text);
  return preset ? { preset, k: m.id } : null;
}

/**
 * Receiver, emote copy: the bubble it stands for, or null when unpaired, custom, or its crew thread is not one I share
 * with the sender (`sharesCrew`). `label` is the preset's name in my language (the chat copy, if it comes, is a
 * duplicate by id and is dropped).
 */
export function bubbleFromEmote(
  from: string,
  msg: EmoteMessage,
  sentAt: number,
  o: { me: string; label: string; sharesCrew: (crewId: string) => boolean },
): StoredChat | null {
  if (msg.preset === 'custom' || typeof msg.th !== 'string' || typeof msg.k !== 'string') return null;
  let thread: string;
  if (msg.th === EMOTE_CHAT_DM) thread = from;
  else {
    const crewId = crewOfThread(msg.th);
    if (!crewId || !o.sharesCrew(crewId)) return null;
    thread = msg.th;
  }
  const chat: ChatMessage = { id: msg.k, from, to: thread === from ? o.me : null, text: encodeEmoteChat(msg.preset, o.label), t: sentAt, em: 1 };
  if (!validateChat(chat)) return null;
  return { ...chat, thread, mine: false, status: 'delivered', read: false };
}
