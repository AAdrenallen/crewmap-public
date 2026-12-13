import { describe, expect, it } from 'vitest';
import { DRIVING_SAFE, EMOTE_EMOJI, EMOTE_PRESETS, HOLIDAY_PRESETS, PRESET_FALLBACK, fromWire, toWire } from '../src/emotes';
import { REPLY_TO } from '../src/emoteSuggest';

describe('holiday emote presets & wire compatibility', () => {
  it('encodes holiday presets with p2 fallback and round-trips on modern builds', () => {
    for (const preset of HOLIDAY_PRESETS) {
      expect(EMOTE_PRESETS).toContain(preset);
      expect(EMOTE_EMOJI[preset]).toBeTruthy();

      const wire = toWire({ preset, k: `k-${preset}` });
      expect(wire.preset).toBe(PRESET_FALLBACK[preset]);
      expect(wire.p2).toBe(preset);

      const decoded = fromWire(wire);
      expect(decoded?.preset).toBe(preset);

      const legacyOnly = fromWire({ preset: wire.preset, p2: 'futureUnknownPreset', k: wire.k });
      expect(legacyOnly?.preset).toBe(PRESET_FALLBACK[preset]);
    }
  });

  it('keeps snowball/sleigh out of driving-safe quick picks while allowing hot cocoa', () => {
    expect(DRIVING_SAFE).toContain('cocoa');
    expect(DRIVING_SAFE).not.toContain('snowball');
    expect(DRIVING_SAFE).not.toContain('sleigh');
  });

  it('links snowball and hot cocoa in REPLY_TO counter-loop', () => {
    expect(REPLY_TO.snowball).toBe('cocoa');
    expect(REPLY_TO.cocoa).toBe('snowball');
    expect(REPLY_TO.sleigh).toBe('thanks');
  });
});
