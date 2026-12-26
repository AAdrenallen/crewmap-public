import { native } from '../native';
import {
  AudioModule,
  createAudioPlayer,
  getRecordingPermissionsAsync,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioRecorder,
} from 'expo-audio';
import { File } from 'expo-file-system';
import type { AudioService, PermissionState, SpeechLang } from '../contracts';

let speaking = 0;
let clipModeReady = false;
let recorder: AudioRecorder | null = null;
let recordTimer: ReturnType<typeof setTimeout> | null = null;
let recordResolve: ((v: { uri: string; durationMs: number; bytes: number }) => void) | null = null;
let recordStartedAt = 0;
let recordStarting = false;
let stopWanted = false;
let stoppingPromise: Promise<void> | null = null;

function restoreIdleMode(): Promise<void> {
  return setAudioModeAsync({
    allowsRecording: false,
    interruptionMode: speaking > 0 ? 'duckOthers' : 'mixWithOthers',
    playsInSilentMode: true,
    shouldPlayInBackground: true,
  }).catch(() => undefined);
}

/** Navigation voice ducks other apps (music/podcasts); emote clips mix in quietly underneath. */
async function voiceMode(): Promise<void> {
  clipModeReady = false;
  await setAudioModeAsync({ interruptionMode: 'duckOthers', shouldPlayInBackground: true, playsInSilentMode: true });
}

/** Queue every segment on the system TTS (per-segment voice, QUEUE_ADD); other apps are ducked meanwhile. */
async function speakSegments(segments: readonly { text: string; lang: SpeechLang }[]): Promise<void> {
  if (segments.length === 0) return;
  speaking++;
  try {
    await voiceMode();
    await native.ttsSpeak(segments.map((s) => ({ lang: s.lang, text: s.text })));
  } finally {
    speaking = Math.max(0, speaking - 1);
  }
}

const perm = (granted: boolean, canAsk: boolean): PermissionState => (granted ? 'granted' : canAsk ? 'undetermined' : 'denied');

function finishRecording(): Promise<void> {
  if (stoppingPromise) return stoppingPromise;
  const r = recorder;
  const resolve = recordResolve;
  recorder = null;
  recordResolve = null;
  if (recordTimer) clearTimeout(recordTimer);
  recordTimer = null;
  if (!r || !resolve) return Promise.resolve();
  const run = (async () => {
    let uri = '';
    let bytes = 0;
    try {
      await r.stop();
      uri = r.uri ?? '';
      bytes = uri ? (new File(uri).size ?? 0) : 0;
    } catch {
      uri = '';
      bytes = 0;
    } finally {
      if (!recordStarting && !recorder) {
        await restoreIdleMode();
      }
      resolve({ uri, durationMs: Date.now() - recordStartedAt, bytes });
    }
  })().finally(() => {
    if (stoppingPromise === run) stoppingPromise = null;
  });
  stoppingPromise = run;
  return run;
}

export const androidAudio: AudioService = {
  speak: (text, lang) => speakSegments([{ text, lang }]),
  speakSegments,
  isSpeaking: () => speaking > 0 || native.ttsIsSpeaking(),
  voiceStatus: (lang) => native.ttsVoiceStatus(lang),
  installVoice: async () => native.ttsInstallVoice(),
  voiceName: (lang) => native.ttsVoiceName(lang),
  voices: () => native.ttsVoices(),
  playClip: async (uri, opts) => {
    const vol = Math.min(1, Math.max(0.05, opts.volume ?? (opts.duckUnderVoice ? 0.35 : 1)));
    const rate = opts.rate ? Math.min(2, Math.max(0.5, opts.rate)) : 1;
    // Prefer native SoundPool for overlapping emotes, except one-off / ducked spoken clips.
    if (!opts.once && !opts.duckOthers && typeof native.soundPlay === 'function') {
      try {
        if (await native.soundPlay(uri, vol, rate, opts.duckUnderVoice)) return;
      } catch {
        // Fall through to expo-audio player (e.g. remote URI or pre-rebuild binary).
      }
    }
    if (opts.duckOthers) {
      speaking++;
      await voiceMode().catch(() => undefined);
    } else if (!clipModeReady && speaking === 0 && !recorder && !recordStarting) {
      // Configure mixWithOthers once so starting overlapping clips never triggers audio-focus re-negotiation that pauses active clips.
      clipModeReady = true;
      await setAudioModeAsync({ interruptionMode: 'mixWithOthers', playsInSilentMode: true, shouldPlayInBackground: true }).catch(() => {
        clipModeReady = false;
      });
    }
    const player = createAudioPlayer(uri);
    player.volume = vol;
    if (rate !== 1) {
      player.shouldCorrectPitch = false;
      player.setPlaybackRate(rate);
    }
    try {
      await new Promise<void>((resolve) => {
        let done = false;
        let safety: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          if (done) return;
          done = true;
          if (safety) clearTimeout(safety);
          sub.remove();
          try {
            player.remove();
          } catch {
            // already released
          }
          resolve();
        };
        const sub = player.addListener('playbackStatusUpdate', (s) => {
          if (s.didJustFinish || (s as { error?: unknown }).error) finish();
        });
        player.play();
        // Safety net: clips are ≤ 5 s.
        safety = setTimeout(finish, 6500);
      });
    } finally {
      if (opts.duckOthers) speaking = Math.max(0, speaking - 1);
    }
  },
  record: async (maxMs, onStart) => {
    if (stoppingPromise) await stoppingPromise;
    if (recorder) await finishRecording();
    clipModeReady = false;
    recordStarting = true;
    stopWanted = false;
    let started = false;
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: 'doNotMix' });
      const preset = RecordingPresets.HIGH_QUALITY;
      // 24 kHz / 32 kbps AAC mono (.m4a): identical MPEG4 AAC format to iOS for cross-platform Walkie-Horn.
      const r = new AudioModule.AudioRecorder({
        ...preset,
        ...preset.android,
        sampleRate: 24_000,
        bitRate: 32_000,
        numberOfChannels: 1,
      }) as AudioRecorder;
      await r.prepareToRecordAsync();
      // Released before the microphone was ready: nothing to record (the old code kept recording the full limit).
      if (stopWanted) {
        stopWanted = false;
        return { uri: '', durationMs: 0, bytes: 0 };
      }
      recorder = r;
      recordStartedAt = Date.now();
      r.record();
      started = true;
    } finally {
      recordStarting = false;
      if (!started && !recorder) await restoreIdleMode();
    }
    onStart?.();
    return new Promise((resolve) => {
      recordResolve = resolve;
      recordTimer = setTimeout(() => void finishRecording(), maxMs);
    });
  },
  stopRecording: async () => {
    if (recordStarting && !recorder) stopWanted = true;
    await finishRecording();
    if (!recordStarting && !recorder) {
      await restoreIdleMode();
    }
  },
  micPermission: async () => {
    const p = await getRecordingPermissionsAsync();
    return perm(p.granted, p.canAskAgain);
  },
  requestMic: async () => {
    const p = await requestRecordingPermissionsAsync();
    return perm(p.granted, p.canAskAgain);
  },
};
