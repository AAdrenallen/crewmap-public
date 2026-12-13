/** Canonical IDs and spoken English phrases for pre-rendered offline friend-voice clips (T9). */
export const EN_VOICE_CLIP_SPECS = [
  { id: 'arrived', text: 'Arrived', aliases: ['arrived', 'you have arrived', 'you have arrived at your destination'] },
  { id: 'rerouting', text: 'Rerouting', aliases: ['rerouting'] },
  { id: 'offRouteStored', text: 'Off route. Continuing to stored route.', aliases: ['off route continuing to stored route'] },
  { id: 'stillThere', text: 'Still there?', aliases: ['still there'] },
  { id: 'noStopAhead', text: 'No stop ahead.', aliases: ['no stop ahead'] },
  { id: 'wazeDown', text: 'Waze down.', aliases: ['waze down'] },
  { id: 'wazeUp', text: 'Waze back up.', aliases: ['waze back up'] },
  { id: 'spotBrake', text: 'Braking ahead.', aliases: ['braking ahead'] },
  { id: 'spotPothole', text: 'Pothole ahead.', aliases: ['pothole ahead'] },
  { id: 'spotMerge', text: 'Merge ahead.', aliases: ['merge ahead'] },
  { id: 'turnLeft', text: 'Turn left.', aliases: ['turn left'] },
  { id: 'turnRight', text: 'Turn right.', aliases: ['turn right'] },
  { id: 'keepLeft', text: 'Keep left.', aliases: ['keep left'] },
  { id: 'keepRight', text: 'Keep right.', aliases: ['keep right'] },
  { id: 'uturn', text: 'Make a U-turn.', aliases: ['make a u turn'] },
  { id: 'reportedPolice', text: 'Police reported.', aliases: ['police reported'] },
  { id: 'reportedSpeedTrap', text: 'Speed trap reported.', aliases: ['speed trap reported'] },
  { id: 'reportedCamera', text: 'Speed camera reported.', aliases: ['speed camera reported'] },
  { id: 'reportedAccident', text: 'Crash reported.', aliases: ['crash reported'] },
  { id: 'reportedHazard', text: 'Hazard reported.', aliases: ['hazard reported'] },
  { id: 'reportedClosure', text: 'Road closed reported.', aliases: ['road closed reported'] },
  { id: 'reportedConstruction', text: 'Construction reported.', aliases: ['construction reported'] },
  { id: 'reportedJam', text: 'Traffic jam reported.', aliases: ['traffic jam reported'] },
  { id: 'reportedPothole', text: 'Pothole reported.', aliases: ['pothole reported'] },
  { id: 'slipperyOnRoute', text: 'Slippery roads on your route.', aliases: ['slippery roads on your route'] },
  { id: 'freezingOnRoute', text: 'Freezing rain on your route.', aliases: ['freezing rain on your route'] },
  { id: 'snowOnRoute', text: 'Snowy roads on your route.', aliases: ['snowy roads on your route'] },
  { id: 'fogOnRoute', text: 'Low visibility on your route.', aliases: ['low visibility on your route'] },
] as const;

export type EnVoiceClipId = (typeof EN_VOICE_CLIP_SPECS)[number]['id'];

const ALIAS_TO_ID = new Map<string, EnVoiceClipId>();
for (const spec of EN_VOICE_CLIP_SPECS) {
  for (const alias of spec.aliases) ALIAS_TO_ID.set(alias, spec.id);
}

/** Normalize an English spoken line for fixed-clip lookup: lowercase, strip punctuation/hyphens, collapse spaces. */
export function normalizeVoicePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[-–—.,!?;:'"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pick a pre-rendered English friend-voice clip ID when the utterance is static English with no dynamic street or
 * friend names and the clip exists in `availableIds`. Returns null to fall back to system TTS.
 */
export function selectVoiceClipId(opts: {
  lang: string;
  text: string;
  hasDynamicNames: boolean;
  availableIds: ReadonlySet<string>;
}): string | null {
  if (opts.lang !== 'en' || opts.hasDynamicNames) return null;
  const id = ALIAS_TO_ID.get(normalizeVoicePhrase(opts.text));
  if (!id || !opts.availableIds.has(id)) return null;
  return id;
}
