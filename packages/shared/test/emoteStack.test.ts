import { describe, expect, it } from 'vitest';
import {
  decodeEmoteChat,
  EMOTE_EMOJI,
  EMOTE_PRESETS,
  EMOTE_STACK_WINDOW_MS,
  encodeEmoteChat,
  stackChatMessages,
} from '../src/emotes';

describe('emote chat encoding & stacking', () => {
  it('round-trips every emote preset cleanly and ignores plain prose (even starting with an emoji)', () => {
    for (const p of EMOTE_PRESETS) {
      const encoded = encodeEmoteChat(p, 'Label');
      expect(decodeEmoteChat(encoded)).toBe(p);
      expect(decodeEmoteChat(encodeEmoteChat(p, ''))).toBe(p);
    }
    expect(decodeEmoteChat('hello world')).toBeNull();
    expect(decodeEmoteChat(`${EMOTE_EMOJI.getMeFood} what do you want?`)).toBeNull();
    expect(decodeEmoteChat(`${EMOTE_EMOJI.onMyWay} parked outside`)).toBeNull();
    expect(decodeEmoteChat(`${EMOTE_EMOJI.honkHonk} line1\nline2`)).toBeNull();
  });

  it('stacks 100 identical consecutive emotes into one ×100 item', () => {
    const msgs = Array.from({ length: 100 }, (_, i) => ({
      id: `m-${i}`,
      from: 'me',
      mine: true,
      text: encodeEmoteChat('honkHonk', 'Honk honk!'),
      t: 1_000 + i * 250,
    }));
    const stacked = stackChatMessages(msgs);
    expect(stacked).toHaveLength(1);
    expect(stacked[0]?.kind).toBe('emote');
    if (stacked[0]?.kind === 'emote') {
      expect(stacked[0].preset).toBe('honkHonk');
      expect(stacked[0].count).toBe(100);
      expect(stacked[0].items).toHaveLength(100);
      expect(stacked[0].first.id).toBe('m-0');
      expect(stacked[0].last.id).toBe('m-99');
    }
  });

  it('splits stacks on different sender, different preset, intervening text, or window expiry', () => {
    const msgs = [
      { id: '1', from: 'a', mine: true, text: encodeEmoteChat('snowball', 'Snowball!'), t: 1000 },
      { id: '2', from: 'a', mine: true, text: encodeEmoteChat('snowball', 'Snowball!'), t: 2000 },
      { id: '3', from: 'b', mine: false, text: encodeEmoteChat('snowball', 'Snowball!'), t: 3000 },
      { id: '4', from: 'b', mine: false, text: encodeEmoteChat('cocoa', 'Cocoa'), t: 4000 },
      { id: '5', from: 'b', mine: false, text: 'on my way now', t: 5000 },
      { id: '6', from: 'b', mine: false, text: encodeEmoteChat('cocoa', 'Cocoa'), t: 6000 },
      { id: '7', from: 'b', mine: false, text: encodeEmoteChat('cocoa', 'Cocoa'), t: 6000 + EMOTE_STACK_WINDOW_MS + 1 },
    ];
    const stacked = stackChatMessages(msgs);
    expect(stacked.map((x) => (x.kind === 'emote' ? `${x.preset}:${x.count}` : 'msg'))).toEqual([
      'snowball:2',
      'snowball:1',
      'cocoa:1',
      'msg',
      'cocoa:1',
      'cocoa:1',
    ]);
  });
});
