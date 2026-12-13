import { describe, expect, it } from 'vitest';
import { EN_VOICE_CLIP_SPECS, selectVoiceClipId } from './voiceClip';

const ALL_IDS = new Set<string>(EN_VOICE_CLIP_SPECS.map((s) => s.id));

describe('selectVoiceClipId', () => {
  it('returns the canonical clip ID for fixed English navigation and alert phrases', () => {
    expect(selectVoiceClipId({ lang: 'en', text: 'Arrived', hasDynamicNames: false, availableIds: ALL_IDS })).toBe('arrived');
    expect(selectVoiceClipId({ lang: 'en', text: 'You have arrived!', hasDynamicNames: false, availableIds: ALL_IDS })).toBe('arrived');
    expect(selectVoiceClipId({ lang: 'en', text: 'Make a U-turn.', hasDynamicNames: false, availableIds: ALL_IDS })).toBe('uturn');
    expect(selectVoiceClipId({ lang: 'en', text: 'Off route. Continuing to stored route', hasDynamicNames: false, availableIds: ALL_IDS })).toBe('offRouteStored');
    expect(selectVoiceClipId({ lang: 'en', text: 'Police reported', hasDynamicNames: false, availableIds: ALL_IDS })).toBe('reportedPolice');
  });

  it('falls back to TTS when dynamic street or friend names are present', () => {
    expect(selectVoiceClipId({ lang: 'en', text: 'Turn left onto Main Street', hasDynamicNames: true, availableIds: ALL_IDS })).toBeNull();
    expect(selectVoiceClipId({ lang: 'en', text: 'Arrived', hasDynamicNames: true, availableIds: ALL_IDS })).toBeNull();
  });

  it('falls back to TTS when the clip is missing or non-English is requested', () => {
    expect(selectVoiceClipId({ lang: 'en', text: 'Arrived', hasDynamicNames: false, availableIds: new Set(['rerouting']) })).toBeNull();
    expect(selectVoiceClipId({ lang: 'fr', text: 'Arrived', hasDynamicNames: false, availableIds: ALL_IDS })).toBeNull();
    expect(selectVoiceClipId({ lang: 'ru', text: 'Arrived', hasDynamicNames: false, availableIds: ALL_IDS })).toBeNull();
    expect(selectVoiceClipId({ lang: 'en', text: 'Police ahead in 500 metres', hasDynamicNames: false, availableIds: ALL_IDS })).toBeNull();
  });
});
