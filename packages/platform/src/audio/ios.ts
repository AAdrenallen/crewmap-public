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
import * as Speech from 'expo-speech';
import type { AudioService, PermissionState, SpeechLang } from '../contracts';

const LOCALES: Record<SpeechLang, string> = { en: 'en-CA', fr: 'fr-CA', ru: 'ru-RU' };

let speaking = 0;
let clipModeReady = false;
let recorder: AudioRecorder | null = null;
let recordTimer: ReturnType<typeof setTimeout> | null = null;
let recordResolve: ((v: { uri: string; durationMs: number; bytes: number }) => void) | null = null;
let recordStartedAt = 0;
let recordStarting = false;
let stopWanted = false;

async function voiceMode(): Promise<void> {
  clipModeReady = false;
  await setAudioModeAsync({ interruptionMode: 'duckOthers', shouldPlayInBackground: true, playsInSilentMode: true });
}

function speakOne(text: string, lang: SpeechLang): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    Speech.speak(text, {
      language: LOCALES[lang],
      onDone: finish,
      onStopped: finish,
      onError: finish,
    });
  });
}

async function speakSegments(segments: readonly { text: string; lang: SpeechLang }[]): Promise<void> {
  if (segments.length === 0) return;
  speaking++;
  try {
    await voiceMode();
    for (const s of segments) await speakOne(s.text, s.lang);
  } finally {
    speaking = Math.max(0, speaking - 1);
  }
}

const perm = (granted: boolean, canAsk: boolean): PermissionState => (granted ? 'granted' : canAsk ? 'undetermined' : 'denied');

async function finishRecording(): Promise<void> {
  const r = recorder;
  const resolve = recordResolve;
  recorder = null;
  recordResolve = null;
  if (recordTimer) clearTimeout(recordTimer);
  recordTimer = null;
  if (!r || !resolve) return;
  await r.stop();
  const uri = r.uri ?? '';
  const bytes = uri ? (new File(uri).size ?? 0) : 0;
  // Reset audio mode even when auto-stopped at maxMs so subsequent clips don't play through the earpiece.
  await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldPlayInBackground: true }).catch(() => undefined);
  resolve({ uri, durationMs: Date.now() - recordStartedAt, bytes });
}

export const iosAudio: AudioService = {
  speak: (text, lang) => speakSegments([{ text, lang }]),
  speakSegments,
  isSpeaking: () => speaking > 0,
  voiceStatus: async (lang) => {
    const all = await Speech.getAvailableVoicesAsync().catch(() => []);
    return all.some((v) => v.language.toLowerCase().startsWith(lang)) ? 'ok' : 'missing';
  },
  installVoice: async () => false,
  voiceName: async (lang) => {
    const all = await Speech.getAvailableVoicesAsync().catch(() => []);
    const pref = all.find((v) => v.language.toLowerCase() === LOCALES[lang].toLowerCase()) ?? all.find((v) => v.language.toLowerCase().startsWith(lang));
    return pref?.name ?? null;
  },
  voices: async () => {
    const all = await Speech.getAvailableVoicesAsync().catch(() => []);
    return all
      .filter((v) => /^(en|fr|ru)\b/i.test(v.language))
      .map((v) => ({ name: v.name, locale: v.language, quality: v.quality === Speech.VoiceQuality.Enhanced ? 500 : 300, network: false }));
  },
  playClip: async (uri, opts) => {
    const vol = Math.min(1, Math.max(0.05, opts.volume ?? (opts.duckUnderVoice ? 0.35 : 1)));
    const rate = opts.rate ? Math.min(2, Math.max(0.5, opts.rate)) : 1;
    if (!clipModeReady && speaking === 0 && !recorder && !recordStarting) {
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
    await new Promise<void>((resolve) => {
      let done = false;
      let safety: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (safety) clearTimeout(safety);
        sub.remove();
        player.remove();
        resolve();
      };
      const sub = player.addListener('playbackStatusUpdate', (s) => {
        if (s.didJustFinish || (s as { error?: unknown }).error) finish();
      });
      player.play();
      safety = setTimeout(finish, 6500);
    });
  },
  record: async (maxMs, onStart) => {
    if (recorder) await finishRecording();
    clipModeReady = false;
    recordStarting = true;
    stopWanted = false;
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: 'doNotMix' });
      const preset = RecordingPresets.LOW_QUALITY;
      // 24 kHz / 32 kbps AAC mono (.m4a): identical format to Android for seamless iOS <-> Android Walkie-Horn.
      const r = new AudioModule.AudioRecorder({ ...preset, ...preset.ios, sampleRate: 24_000, bitRate: 32_000, numberOfChannels: 1 }) as AudioRecorder;
      await r.prepareToRecordAsync();
      if (stopWanted) {
        stopWanted = false;
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldPlayInBackground: true }).catch(() => undefined);
        return { uri: '', durationMs: 0, bytes: 0 };
      }
      recorder = r;
      recordStartedAt = Date.now();
      r.record();
    } finally {
      recordStarting = false;
    }
    onStart?.();
    return new Promise((resolve) => {
      recordResolve = resolve;
      recordTimer = setTimeout(() => void finishRecording(), maxMs);
    });
  },
  stopRecording: async () => {
    if (recordStarting) stopWanted = true;
    await finishRecording();
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldPlayInBackground: true }).catch(() => undefined);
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
