// The packs themselves, without imports, so tools/test/voice-engine.test.mjs can read them too.
export type PackLang = 'en' | 'fr' | 'ru';

/**
 * One downloadable voice pack. `langs`: only languages whose held-out street names scored better than the pack before
 * and whose speaker stayed the same (tools/voice/distill/gate.py decides, D156). `text`: what the model reads.
 *  - respelled: English only, French road words respelled by hand, accents dropped (the first pack).
 *  - shown: the instruction as displayed; the model was taught to read names, accents and abbreviations itself.
 */
export interface VoicePack {
  id: string;
  /** Folder under `voice/` in the app's documents. */
  dir: string;
  url: string;
  langs: readonly PackLang[];
  text: 'respelled' | 'shown';
  /** Has `text_encoder_names.onnx` and `duration_predictor_names.onnx`, taught on street names; lines without one keep the original pair. */
  nameEncoder?: boolean;
  /** `md5` null: installed before checksums existed, any size from `minBytes` up counts as complete. */
  files: readonly { name: string; minBytes: number; md5: string | null }[];
}

const FIRST: VoicePack = {
  id: 'v2', // prefix of its cached phrases since D-voice; keep, or every cached phrase is made again
  dir: 'supertonic',
  url: 'https://github.com/AAdrenallen/crewmap-public/releases/download/voice-supertonic-fp16',
  langs: ['en'],
  text: 'respelled',
  files: [
    { name: 'duration_predictor.onnx', minBytes: 500_000, md5: null },
    { name: 'text_encoder.onnx', minBytes: 1_000_000, md5: null },
    { name: 'vector_estimator.onnx', minBytes: 5_000_000, md5: null },
    { name: 'vocoder.onnx', minBytes: 5_000_000, md5: null },
    { name: 'tts.json', minBytes: 200, md5: null },
    { name: 'unicode_indexer.json', minBytes: 1_000, md5: null },
    { name: 'friend_voice.json', minBytes: 1_000, md5: null },
  ],
};

/** Oldest first. The app downloads the last one and keeps using whichever newest one is complete on the phone. */
export const VOICE_PACKS: readonly VoicePack[] = [FIRST];
export const LATEST_VOICE_PACK: VoicePack = VOICE_PACKS[VOICE_PACKS.length - 1]!;
