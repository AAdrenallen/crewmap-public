/**
 * Pure helpers for spoken incoming chat (`readChatAloud`) and notification/blip preview masking (`hideChatPreviews`).
 * Kept free of React Native / Expo imports so Vitest tests run directly in Node.
 */

export const CHAT_SPEECH = {
  /** Hold spoken chat when the next navigation maneuver is closer than this (m). */
  maneuverQuietM: 250,
  /** Drop deferred chat speech older than this (ms). */
  maxAgeMs: 60_000,
  /** Cap queued utterances while near a turn so a burst does not talk over the whole next block. */
  maxQueued: 3,
} as const;

export interface SpokenChatItem {
  text: string;
  names: string[];
  at: number;
}

/**
 * Formats an incoming chat message for TTS while driving, preserving sender/crew names for `namesOwnVoice`.
 */
export function formatChatSpeech(o: { name: string; crewName?: string; text: string }): { text: string; names: string[] } {
  const sender = o.name.trim();
  const crew = o.crewName?.trim() ?? '';
  const body = o.text.trim();
  if (!body) return { text: '', names: [] };
  const names: string[] = [];
  if (sender) names.push(sender);
  if (crew) names.push(crew);
  const prefix = sender && crew ? `${sender}, ${crew}` : sender || crew;
  return { text: prefix ? `${prefix}. ${body}` : body, names };
}

/** True when navigation is clear of an imminent maneuver so spoken chat will not interrupt turn guidance. */
export function canSpeakChatNow(nextManeuverM: number | null, quietM: number = CHAT_SPEECH.maneuverQuietM): boolean {
  return nextManeuverM === null || nextManeuverM >= quietM;
}

/** Queues spoken chat messages near a turn and releases fresh ones once clear. */
export class ChatSpeechQueue {
  private items: SpokenChatItem[] = [];

  push(item: SpokenChatItem): void {
    if (!item.text) return;
    this.items.push(item);
    if (this.items.length > CHAT_SPEECH.maxQueued) {
      this.items.splice(0, this.items.length - CHAT_SPEECH.maxQueued);
    }
  }

  flush(nextManeuverM: number | null, now: number): SpokenChatItem[] {
    if (!canSpeakChatNow(nextManeuverM) || this.items.length === 0) return [];
    const fresh = this.items.filter((x) => now - x.at <= CHAT_SPEECH.maxAgeMs);
    this.items = [];
    return fresh;
  }

  clear(): void {
    this.items = [];
  }

  get size(): number {
    return this.items.length;
  }
}

/** Masks a custom quip/emote label when `hideChatPreviews` is enabled so notification text stays private. */
export function maskCustomLabel(label: string | undefined, fallback: string, hideChatPreviews: boolean): string {
  if (hideChatPreviews) return fallback;
  const trimmed = label?.trim();
  return trimmed ? trimmed : fallback;
}

/** Returns an in-app blip snippet only when previews are allowed. */
export function visibleBlipPreview(preview: string | undefined, hideChatPreviews: boolean): string | undefined {
  if (hideChatPreviews) return undefined;
  return preview;
}
