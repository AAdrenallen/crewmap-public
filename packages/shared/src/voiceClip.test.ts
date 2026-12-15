import { describe, expect, it } from 'vitest';
import { EN_VOICE_CLIP_SPECS, frenchRoadPhonetics, selectVoiceClipId, selectVoiceClipSequence } from './voiceClip';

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

describe('selectVoiceClipSequence (Australian Supertonic stitching)', () => {
  it('stitches distance + maneuver + then-maneuver when the clips say the whole line', () => {
    expect(selectVoiceClipSequence({ lang: 'en', text: 'In 300 metres, turn left', availableIds: ALL_IDS })).toEqual(['in300m', 'turnLeft']);
    expect(selectVoiceClipSequence({ lang: 'en', text: 'In 2 km, turn right, then turn left', availableIds: ALL_IDS })).toEqual([
      'in2km',
      'turnRight',
      'thenTurnLeft',
    ]);
    // Hazard lines use formatDistance ("2.0 km").
    expect(selectVoiceClipSequence({ lang: 'en', text: 'Police ahead in 2.0 km', availableIds: ALL_IDS })).toEqual(['in2km', 'policeAhead']);
  });

  it('falls back to the full voice when a stitch would drop or change words', () => {
    for (const text of [
      'In 300 metres, turn left onto Rue de la Gare',
      'In 1.2 km, at the roundabout, take the 2nd exit onto Main St',
      'Sam left work',
      'Turn right onto Ice Road',
      'In 20 km, turn right',
      'Cheapest fuel 1.62 at Shell, 2 km, turn right',
    ]) {
      expect(selectVoiceClipSequence({ lang: 'en', text, availableIds: ALL_IDS }), text).toEqual([]);
    }
  });

  it('stitches hazards, voice test sample, and skips non-English', () => {
    expect(selectVoiceClipSequence({ lang: 'en', text: 'Police ahead in 500 metres', availableIds: ALL_IDS })).toEqual([
      'in500m',
      'policeAhead',
    ]);
    expect(
      selectVoiceClipSequence({
        lang: 'en',
        text: 'In 300 metres, turn left onto Rue de la Gare, then right onto Avenue de la République.',
        availableIds: ALL_IDS,
      }),
    ).toEqual(['voiceSample']);
    expect(selectVoiceClipSequence({ lang: 'fr', text: 'Turn left', availableIds: ALL_IDS })).toEqual([]);
  });

  it('respells French-Canadian road names phonetically without mangling English -ier words', () => {
    expect(frenchRoadPhonetics('Turn right onto Rue Cartier')).toBe('Turn right onto Roo Cart-yay');
    expect(frenchRoadPhonetics('Boulevard Saint-Laurent')).toBe('Bool-var San Laurent');
    expect(frenchRoadPhonetics('Chemin de la Gare')).toBe('Shuh-man de la Gar');
    expect(frenchRoadPhonetics('Turn left earlier at the pier')).toBe('Turn left earlier at the pier');
    expect(frenchRoadPhonetics('Turn onto Frazier Street toward Louisville')).toBe('Turn onto Frazier Street toward Louisville');
    expect(frenchRoadPhonetics('Turn right onto Avenue Laurier')).toBe('Turn right onto Avenue Laur-yay');
    expect(frenchRoadPhonetics('Île Bizard')).toBe('Eel Bizard');
  });
});
