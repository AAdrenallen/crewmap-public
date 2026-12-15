/** Canonical IDs and spoken English phrases for pre-rendered offline Australian Supertonic clips (T9). */
export const EN_VOICE_CLIP_SPECS = [
  // Core navigation & status (existing 28)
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
  { id: 'uturn', text: 'Make a U-turn.', aliases: ['make a u turn', 'u turn'] },
  { id: 'reportedPolice', text: 'Police reported.', aliases: ['police reported'] },
  { id: 'reportedSpeedTrap', text: 'Speed trap reported.', aliases: ['speed trap reported'] },
  { id: 'reportedCamera', text: 'Speed camera reported.', aliases: ['speed camera reported'] },
  { id: 'reportedAccident', text: 'Crash reported.', aliases: ['crash reported', 'accident reported'] },
  { id: 'reportedHazard', text: 'Hazard reported.', aliases: ['hazard reported'] },
  { id: 'reportedClosure', text: 'Road closed reported.', aliases: ['road closed reported'] },
  { id: 'reportedConstruction', text: 'Construction reported.', aliases: ['construction reported'] },
  { id: 'reportedJam', text: 'Traffic jam reported.', aliases: ['traffic jam reported'] },
  { id: 'reportedPothole', text: 'Pothole reported.', aliases: ['pothole reported'] },
  { id: 'slipperyOnRoute', text: 'Slippery roads on your route.', aliases: ['slippery roads on your route'] },
  { id: 'freezingOnRoute', text: 'Freezing rain on your route.', aliases: ['freezing rain on your route'] },
  { id: 'snowOnRoute', text: 'Snowy roads on your route.', aliases: ['snowy roads on your route'] },
  { id: 'fogOnRoute', text: 'Low visibility on your route.', aliases: ['low visibility on your route'] },
  // Distance prefixes for compositional stitching
  { id: 'in50m', text: 'In 50 metres,', aliases: [] },
  { id: 'in100m', text: 'In 100 metres,', aliases: [] },
  { id: 'in150m', text: 'In 150 metres,', aliases: [] },
  { id: 'in200m', text: 'In 200 metres,', aliases: [] },
  { id: 'in300m', text: 'In 300 metres,', aliases: [] },
  { id: 'in400m', text: 'In 400 metres,', aliases: [] },
  { id: 'in500m', text: 'In 500 metres,', aliases: [] },
  { id: 'in800m', text: 'In 800 metres,', aliases: [] },
  { id: 'in1km', text: 'In 1 kilometre,', aliases: [] },
  { id: 'in2km', text: 'In 2 kilometres,', aliases: [] },
  { id: 'in3km', text: 'In 3 kilometres,', aliases: [] },
  { id: 'in5km', text: 'In 5 kilometres,', aliases: [] },
  // Full maneuver bank
  { id: 'turnSlightLeft', text: 'Turn slight left.', aliases: ['turn slight left', 'bear left'] },
  { id: 'turnSlightRight', text: 'Turn slight right.', aliases: ['turn slight right', 'bear right'] },
  { id: 'turnSharpLeft', text: 'Turn sharp left.', aliases: ['turn sharp left'] },
  { id: 'turnSharpRight', text: 'Turn sharp right.', aliases: ['turn sharp right'] },
  { id: 'mergeLeft', text: 'Merge left.', aliases: ['merge left'] },
  { id: 'mergeRight', text: 'Merge right.', aliases: ['merge right'] },
  { id: 'exitLeft', text: 'Take the exit on the left.', aliases: ['exit left', 'take the exit on the left'] },
  { id: 'exitRight', text: 'Take the exit on the right.', aliases: ['exit right', 'take the exit on the right'] },
  { id: 'takeExit', text: 'Take the exit.', aliases: ['take the exit', 'take exit'] },
  { id: 'continueStraight', text: 'Continue straight.', aliases: ['continue straight', 'head straight', 'go straight'] },
  { id: 'roundabout', text: 'Enter the roundabout.', aliases: ['enter the roundabout', 'at the roundabout'] },
  { id: 'roundabout1', text: 'At the roundabout, take the first exit.', aliases: [] },
  { id: 'roundabout2', text: 'At the roundabout, take the second exit.', aliases: [] },
  { id: 'roundabout3', text: 'At the roundabout, take the third exit.', aliases: [] },
  { id: 'roundabout4', text: 'At the roundabout, take the fourth exit.', aliases: [] },
  { id: 'destLeft', text: 'Your destination is on the left.', aliases: ['your destination is on the left'] },
  { id: 'destRight', text: 'Your destination is on the right.', aliases: ['your destination is on the right'] },
  { id: 'thenTurnLeft', text: 'Then turn left.', aliases: [] },
  { id: 'thenTurnRight', text: 'Then turn right.', aliases: [] },
  { id: 'thenKeepLeft', text: 'Then keep left.', aliases: [] },
  { id: 'thenKeepRight', text: 'Then keep right.', aliases: [] },
  // Hazard & advisory alerts
  { id: 'policeAhead', text: 'Police ahead.', aliases: ['police ahead'] },
  { id: 'speedTrapAhead', text: 'Speed trap ahead.', aliases: ['speed trap ahead'] },
  { id: 'cameraAhead', text: 'Speed camera ahead.', aliases: ['speed camera ahead'] },
  { id: 'accidentAhead', text: 'Crash ahead.', aliases: ['crash ahead', 'accident ahead'] },
  { id: 'hazardAhead', text: 'Hazard ahead.', aliases: ['hazard ahead'] },
  { id: 'closureAhead', text: 'Road closed ahead.', aliases: ['road closed ahead'] },
  { id: 'constructionAhead', text: 'Construction ahead.', aliases: ['construction ahead', 'road work ahead'] },
  { id: 'jamAhead', text: 'Traffic jam ahead.', aliases: ['traffic jam ahead'] },
  { id: 'curveAhead', text: 'Sharp curve ahead.', aliases: ['sharp curve ahead', 'curve ahead'] },
  { id: 'schoolZoneAhead', text: 'School zone ahead.', aliases: ['school zone ahead'] },
  { id: 'railroadAhead', text: 'Railroad crossing ahead.', aliases: ['railroad crossing ahead', 'railway crossing ahead'] },
  { id: 'animalAhead', text: 'Watch for animals ahead.', aliases: ['animal crossing ahead'] },
  { id: 'tollAhead', text: 'Toll ahead.', aliases: ['toll ahead'] },
  { id: 'borderAhead', text: 'Border crossing ahead.', aliases: ['border crossing ahead'] },
  { id: 'slowDown', text: 'Slow down.', aliases: ['slow down'] },
  // Route & voice test
  { id: 'fasterRoute', text: 'Faster route available.', aliases: ['faster route available'] },
  { id: 'autoSwitched', text: 'Switched to faster route.', aliases: ['switched to faster route'] },
  { id: 'voiceSample', text: 'In 300 metres, turn left, then turn right.', aliases: ['in 300 metres turn left onto rue de la gare then right onto avenue de la republique'] },
] as const;

export type EnVoiceClipId = (typeof EN_VOICE_CLIP_SPECS)[number]['id'];

const ALIAS_TO_ID = new Map<string, EnVoiceClipId>();
for (const spec of EN_VOICE_CLIP_SPECS) {
  for (const alias of spec.aliases) ALIAS_TO_ID.set(alias, spec.id);
}

const ENGLISH_IER_WORDS = new Set([
  'earlier',
  'easier',
  'heavier',
  'happier',
  'busier',
  'angrier',
  'prettier',
  'funnier',
  'sunnier',
  'luckier',
  'healthier',
  'wealthier',
  'premier',
  'barrier',
  'carrier',
  'frontier',
  'soldier',
  'courier',
  'cashier',
  'terrier',
  'harrier',
  'glacier',
  'dossier',
  'pier',
  'tier',
  'skier',
  'flier',
  'crier',
  'drier',
  'frier',
  'plier',
]);

/**
 * Respells common French-Canadian street & place names phonetically for the English Supertonic voice
 * so names like "Cartier", "Rue", "Chemin", "Boulevard", "Saint-Laurent", "Québec" sound natural instead
 * of anglicized or clipped.
 */
// French road or place word in the line: only then are its names respelled (English names like Frazier stay as written).
// Letter-aware boundaries: JS \b treats accented letters (î, é) as non-word characters.
const FRENCH_MARKER =
  /(?<!\p{L})(rue|ch|chemin|boul|boulevard|avenue|av|autoroute|c[oô]te|ch[aâ]teau|[iî]le|mont[ée]e|rang|ruelle|qu[ée]bec|montr[ée]al|de la|du|des)(?!\p{L})|(?<!\p{L})(saint|sainte|st|ste)-/iu;

export function frenchRoadPhonetics(raw: string): string {
  if (!FRENCH_MARKER.test(raw)) return raw;
  return raw
    .replace(/\bRue\b/gi, 'Roo')
    .replace(/\bBoul(?:evard)?\.?(?=\s)/gi, 'Bool-var')
    .replace(/\bChemin\b/gi, 'Shuh-man')
    .replace(/\bCh\.?(?=\s+[A-ZÀ-Ÿ])/g, 'Shuh-man')
    .replace(/\bAutoroute\b/gi, 'Auto-root')
    .replace(/\bCôte\b/gi, 'Coat')
    .replace(/\bCote\b/g, 'Coat')
    .replace(/\bChâteau\b/gi, 'Sha-toh')
    .replace(/\bChateau\b/gi, 'Sha-toh')
    .replace(/(?<!\p{L})[ÎI]le(?!\p{L})/giu, 'Eel')
    .replace(/\bSaint-/gi, 'San ')
    .replace(/\bSainte-/gi, 'Sant ')
    .replace(/\bSt-/gi, 'San ')
    .replace(/\bSte-/gi, 'Sant ')
    .replace(/\bQuébec\b/gi, 'Kay-bek')
    .replace(/\bQuebec\b/gi, 'Kay-bek')
    .replace(/\bMontréal\b/gi, 'Mon-ray-al')
    .replace(/\bMontreal\b/gi, 'Mon-ray-al')
    .replace(/\bGare\b/gi, 'Gar')
    .replace(/\bRépublique\b/gi, 'Ray-pub-leek')
    .replace(/\b([A-Za-zÀ-ÿ]{3,})ière\b/gi, '$1-yair')
    .replace(/\b([A-Za-zÀ-ÿ]{3,})iere\b/gi, '$1-yair')
    .replace(/\b([A-Za-zÀ-ÿ]{2,})ier\b/gi, (m, stem: string) => (ENGLISH_IER_WORDS.has(m.toLowerCase()) ? m : `${stem}-yay`))
    .replace(/\b([A-Za-zÀ-ÿ]{2,})eaux?\b/gi, '$1-oh')
    .replace(/\b([A-Za-zÀ-ÿ]{3,})ois\b/gi, '$1-wah')
    .replace(/\b([A-Za-zÀ-ÿ]{3,})ville\b/gi, '$1-veel');
}

/** Normalize an English spoken line for fixed-clip lookup: lowercase, strip diacritics/punctuation (keeping decimal dots), collapse spaces. */
export function normalizeVoicePhrase(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(\d)\.(\d)/g, '$1DECIMAL$2')
    .replace(/[-–—.,!?;:'"()]+/g, ' ')
    .replace(/DECIMAL/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

const DIST_BUCKETS: { maxM: number; id: EnVoiceClipId }[] = [
  { maxM: 75, id: 'in50m' },
  { maxM: 125, id: 'in100m' },
  { maxM: 175, id: 'in150m' },
  { maxM: 250, id: 'in200m' },
  { maxM: 350, id: 'in300m' },
  { maxM: 450, id: 'in400m' },
  { maxM: 650, id: 'in500m' },
  { maxM: 900, id: 'in800m' },
  { maxM: 1500, id: 'in1km' },
  { maxM: 2500, id: 'in2km' },
  { maxM: 4000, id: 'in3km' },
  { maxM: 10000, id: 'in5km' },
];

function extractDistanceClip(norm: string): EnVoiceClipId | null {
  const m = norm.match(/\b(\d+(?:\.\d+)?)\s*(kilometres?|kilometers?|km|metres?|meters?|m|miles?|mi|feet|ft)\b/);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = m[2]!;
  let metres = val;
  if (unit.startsWith('k')) metres = val * 1000;
  else if (unit.startsWith('mi')) metres = val * 1609.34;
  else if (unit.startsWith('f')) metres = val * 0.3048;
  for (const b of DIST_BUCKETS) {
    if (metres <= b.maxM) return b.id;
  }
  return 'in5km';
}

function matchPrimaryClip(norm: string): EnVoiceClipId | null {
  // Roundabout exits first
  if (/\broundabout\b|\btraffic circle\b/.test(norm)) {
    if (/\b1st\b|\bfirst\b/.test(norm)) return 'roundabout1';
    if (/\b2nd\b|\bsecond\b/.test(norm)) return 'roundabout2';
    if (/\b3rd\b|\bthird\b/.test(norm)) return 'roundabout3';
    if (/\b4th\b|\bfourth\b/.test(norm)) return 'roundabout4';
    return 'roundabout';
  }
  // Destination arrival
  if (/\bdestination\b/.test(norm)) {
    if (/\bleft\b/.test(norm)) return 'destLeft';
    if (/\bright\b/.test(norm)) return 'destRight';
    return 'arrived';
  }
  // Hazards & warnings
  if (/\bpolice\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedPolice' : 'policeAhead';
  if (/\bspeed trap\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedSpeedTrap' : 'speedTrapAhead';
  if (/\bspeed camera\b|\bred light camera\b|\bcamera\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedCamera' : 'cameraAhead';
  if (/\bcrash\b|\baccident\b|\bcollision\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedAccident' : 'accidentAhead';
  if (/\broad closed\b|\bclosure\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedClosure' : 'closureAhead';
  if (/\bconstruction\b|\broad work\b|\bwork zone\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedConstruction' : 'constructionAhead';
  if (/\btraffic jam\b|\bheavy traffic\b|\bcongestion\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedJam' : 'jamAhead';
  if (/\bpothole\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedPothole' : 'spotPothole';
  if (/\bhazard\b|\bdebris\b|\bstopped vehicle\b/.test(norm)) return /\breported\b/.test(norm) ? 'reportedHazard' : 'hazardAhead';
  if (/\bcurve\b|\bbend\b/.test(norm)) return 'curveAhead';
  if (/\bschool zone\b/.test(norm)) return 'schoolZoneAhead';
  if (/\brailroad\b|\brailway\b|\btrain\b/.test(norm)) return 'railroadAhead';
  if (/\banimal\b|\bdeer\b|\bmoose\b|\bwildlife\b/.test(norm)) return 'animalAhead';
  if (/\btoll\b/.test(norm)) return 'tollAhead';
  if (/\bborder\b/.test(norm)) return 'borderAhead';
  if (/\bfreezing\b|\bice\b|\bicy\b/.test(norm)) return 'freezingOnRoute';
  if (/\bsnow\b|\bblizzard\b/.test(norm)) return 'snowOnRoute';
  if (/\bfog\b|\bvisibility\b/.test(norm)) return 'fogOnRoute';
  if (/\bslippery\b/.test(norm)) return 'slipperyOnRoute';
  if (/\bslow down\b|\bspeeding\b/.test(norm)) return 'slowDown';
  if (/\bfaster route\b/.test(norm)) return /\bswitch/.test(norm) ? 'autoSwitched' : 'fasterRoute';

  // Maneuvers (split before "then" so the first maneuver wins)
  const first = norm.split(/\bthen\b/)[0] ?? norm;
  if (/\bu turn\b|\buturn\b/.test(first)) return 'uturn';
  if (/\bsharp left\b/.test(first)) return 'turnSharpLeft';
  if (/\bsharp right\b/.test(first)) return 'turnSharpRight';
  if (/\bslight left\b|\bbear left\b/.test(first)) return 'turnSlightLeft';
  if (/\bslight right\b|\bbear right\b/.test(first)) return 'turnSlightRight';
  if (/\bexit\b/.test(first)) {
    if (/\bleft\b/.test(first)) return 'exitLeft';
    if (/\bright\b/.test(first)) return 'exitRight';
    return 'takeExit';
  }
  if (/\bmerge\b/.test(first)) {
    if (/\bleft\b/.test(first)) return 'mergeLeft';
    if (/\bright\b/.test(first)) return 'mergeRight';
    return 'spotMerge';
  }
  if (/\bkeep left\b|\bstay left\b/.test(first)) return 'keepLeft';
  if (/\bkeep right\b|\bstay right\b/.test(first)) return 'keepRight';
  if (/\bleft\b/.test(first)) return 'turnLeft';
  if (/\bright\b/.test(first)) return 'turnRight';
  if (/\bcontinue\b|\bstraight\b|\bhead\b/.test(first)) return 'continueStraight';
  return null;
}

function matchThenClip(norm: string): EnVoiceClipId | null {
  const parts = norm.split(/\bthen\b/);
  if (parts.length < 2) return null;
  const second = parts.slice(1).join(' ');
  if (/\bkeep left\b/.test(second)) return 'thenKeepLeft';
  if (/\bkeep right\b/.test(second)) return 'thenKeepRight';
  if (/\bleft\b/.test(second)) return 'thenTurnLeft';
  if (/\bright\b/.test(second)) return 'thenTurnRight';
  return null;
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

/**
 * Resolve any English navigation, hazard, or status utterance into a stitched sequence of 1–3 pre-rendered
 * Australian Supertonic clips so turns and alerts never fall back to robotic OS TTS.
 */
export function selectVoiceClipSequence(opts: {
  lang: string;
  text: string;
  availableIds: ReadonlySet<string>;
}): EnVoiceClipId[] {
  if (opts.lang !== 'en') return [];
  const norm = normalizeVoicePhrase(opts.text);
  if (!norm) return [];
  const exact = ALIAS_TO_ID.get(norm);
  if (exact && opts.availableIds.has(exact)) return [exact];
  const main = matchPrimaryClip(norm);
  if (!main || !opts.availableIds.has(main)) return [];
  const out: EnVoiceClipId[] = [];
  const dist = extractDistanceClip(norm);
  if (dist && opts.availableIds.has(dist)) out.push(dist);
  out.push(main);
  const thenClip = matchThenClip(norm);
  if (thenClip && opts.availableIds.has(thenClip)) out.push(thenClip);
  // Only stitch when the clips say the whole line word for word; otherwise a street, name, price or distance would be
  // dropped or changed ("Sam left work" -> "Turn left", "in 20 km" -> "in 5 km"), so the caller uses the full voice.
  const spoken = out.map((id) => SPEC_TEXT.get(id) ?? '').join(' ');
  return wordsOf(normalizeVoicePhrase(spoken)) === wordsOf(norm) ? out : [];
}

const SPEC_TEXT = new Map<string, string>(EN_VOICE_CLIP_SPECS.map((s) => [s.id, s.text]));

/** Same words in any order ("Police ahead in 500 metres" = "In 500 metres, police ahead"). */
function wordsOf(norm: string): string {
  return canonUnits(norm).split(' ').sort().join(' ');
}

/** One spelling per unit so "2 km" and "2 kilometres" compare equal; the number itself must match exactly. */
function canonUnits(norm: string): string {
  return norm
    .replace(/\b(\d+(?:\.\d+)?)\s*(kilometres?|kilometers?|km)\b/g, (_m, n: string) => `${Number(n)} km`)
    .replace(/\b(\d+(?:\.\d+)?)\s*(metres?|meters?|m)\b/g, (_m, n: string) => `${Number(n)} m`);
}
