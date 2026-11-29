import { describe, expect, it } from 'vitest';
import {
  canSpeakChatNow,
  CHAT_SPEECH,
  ChatSpeechQueue,
  formatChatSpeech,
  maskCustomLabel,
  visibleBlipPreview,
} from './chatSpeech';

describe('formatChatSpeech', () => {
  it('formats 1:1 messages with sender name for namesOwnVoice', () => {
    expect(formatChatSpeech({ name: 'Jean-Luc', text: 'On my way' })).toEqual({
      text: 'Jean-Luc. On my way',
      names: ['Jean-Luc'],
    });
  });

  it('formats crew messages with sender and crew name', () => {
    expect(formatChatSpeech({ name: 'Alex', crewName: 'Les Boys', text: 'Coffee stop' })).toEqual({
      text: 'Alex, Les Boys. Coffee stop',
      names: ['Alex', 'Les Boys'],
    });
  });

  it('handles missing sender name and blank text cleanly', () => {
    expect(formatChatSpeech({ name: '  ', text: '  Arrived  ' })).toEqual({ text: 'Arrived', names: [] });
    expect(formatChatSpeech({ name: 'Alex', text: '   ' })).toEqual({ text: '', names: [] });
  });
});

describe('ChatSpeechQueue & maneuver quiet window', () => {
  it('allows immediate speech when far from maneuvers or not navigating', () => {
    expect(canSpeakChatNow(null)).toBe(true);
    expect(canSpeakChatNow(CHAT_SPEECH.maneuverQuietM)).toBe(true);
    expect(canSpeakChatNow(CHAT_SPEECH.maneuverQuietM - 1)).toBe(false);
  });

  it('defers speech near a turn and flushes fresh items once clear', () => {
    const q = new ChatSpeechQueue();
    q.push({ text: 'Old', names: [], at: 1_000 });
    q.push({ text: 'A', names: ['Alex'], at: 100_000 });
    q.push({ text: 'B', names: ['Sam'], at: 101_000 });
    q.push({ text: 'C', names: ['Mia'], at: 102_000 });
    q.push({ text: 'D', names: ['Zoe'], at: 103_000 });
    // Capped at maxQueued (3), dropping 'Old' first.
    expect(q.size).toBe(CHAT_SPEECH.maxQueued);
    // Near a turn: stays queued.
    expect(q.flush(120, 104_000)).toEqual([]);
    expect(q.size).toBe(CHAT_SPEECH.maxQueued);
    // Clear of turn: drops stale items and returns remaining fresh items in order.
    const q2 = new ChatSpeechQueue();
    q2.push({ text: 'Stale', names: [], at: 1_000 });
    q2.push({ text: 'Fresh', names: ['Alex'], at: 90_000 });
    expect(q2.flush(400, 90_000 + 5_000)).toEqual([{ text: 'Fresh', names: ['Alex'], at: 90_000 }]);
    expect(q2.size).toBe(0);
  });
});

describe('hideChatPreviews masking', () => {
  it('omits in-app blip snippets when hideChatPreviews is on', () => {
    expect(visibleBlipPreview('Secret message', false)).toBe('Secret message');
    expect(visibleBlipPreview('Secret message', true)).toBeUndefined();
  });

  it('masks custom quip captions when hideChatPreviews is on', () => {
    expect(maskCustomLabel('Meet at Gate 4', 'Custom', false)).toBe('Meet at Gate 4');
    expect(maskCustomLabel('Meet at Gate 4', 'Custom', true)).toBe('Custom');
    expect(maskCustomLabel('   ', 'Custom', false)).toBe('Custom');
  });
});
