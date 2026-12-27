import { AppState, Linking } from 'react-native';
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
/** Cap simultaneous AVPlayers during rapid emote bursts to prevent iOS main-thread hitches. */
const MAX_CONCURRENT_CLIPS = 6;

let speaking = 0;
let activeClips = 0;
let clipModeReady = false;
let relaxTimer: ReturnType<typeof setTimeout> | null = null;
let recorder: AudioRecorder | null = null;
let recordTimer: ReturnType<typeof setTimeout> | null = null;
let recordResolve: ((v: { uri: string; durationMs: number; bytes: number }) => void) | null = null;
let recordStartedAt = 0;
let recordStarting = false;
let stopWanted = false;

function cancelRelax(): void {
  if (relaxTimer) {
    clearTimeout(relaxTimer);
    relaxTimer = null;
  }
}

/** Release ducking and background audio mode once idle so music unducks and iOS can suspend cleanly. */
function scheduleRelax(delayMs = 0): void {
  cancelRelax();
  const apply = () => {
    relaxTimer = null;
    if (speaking > 0 || activeClips > 0 || recorder || recordStarting) return;
    clipModeReady = false;
    void setAudioModeAsync({
      allowsRecording: false,
      interruptionMode: 'mixWithOthers',
      playsInSilentMode: true,
      shouldPlayInBackground: false,
    }).catch(() => undefined);
  };
  if (delayMs <= 0) apply();
  else relaxTimer = setTimeout(apply, delayMs);
}

async function voiceMode(): Promise<void> {
  cancelRelax();
  clipModeReady = false;
  await setAudioModeAsync({
    interruptionMode: 'duckOthers',
    shouldPlayInBackground: true,
    playsInSilentMode: true,
  });
}

let bestVoiceCache: Partial<Record<SpeechLang, Speech.Voice>> = {};
let voicesPromise: Promise<Speech.Voice[]> | null = null;
let lastVoicesAt = 0;
const VOICE_CACHE_TTL_MS = 5 * 60_000;

AppState.addEventListener('change', (st) => {
  if (st === 'active') {
    bestVoiceCache = {};
    lastVoicesAt = 0;
  }
});

function loadVoices(): Promise<Speech.Voice[]> {
  if (!voicesPromise) {
    voicesPromise = Speech.getAvailableVoicesAsync()
      .catch(() => [] as Speech.Voice[])
      .finally(() => {
        voicesPromise = null;
      });
  }
  return voicesPromise;
}

function voiceTier(v: Speech.Voice): number {
  const id = v.identifier.toLowerCase();
  if (id.includes('.premium.')) return 600;
  if (v.quality === Speech.VoiceQuality.Enhanced || id.includes('.enhanced.')) return 500;
  return 300;
}

/** Prefer highest quality (Premium > Enhanced > Default), then exact Canadian locale, then same language. */
async function pickBestVoice(lang: SpeechLang): Promise<Speech.Voice | null> {
  const now = Date.now();
  if (now - lastVoicesAt > VOICE_CACHE_TTL_MS) {
    bestVoiceCache = {};
    lastVoicesAt = now;
  }
  if (lang in bestVoiceCache) return bestVoiceCache[lang]!;
  const all = await loadVoices();
  if (all.length === 0) return null;
  const target = LOCALES[lang].toLowerCase();
  const candidates = all.filter((v) => v.language.toLowerCase().startsWith(lang));
  candidates.sort((a, b) => {
    const qa = voiceTier(a);
    const qb = voiceTier(b);
    if (qa !== qb) return qb - qa;
    const ea = a.language.toLowerCase() === target ? 1 : 0;
    const eb = b.language.toLowerCase() === target ? 1 : 0;
    return eb - ea;
  });
  const picked = candidates[0] ?? null;
  if (picked) bestVoiceCache[lang] = picked;
  return picked;
}

async function speakOne(text: string, lang: SpeechLang): Promise<void> {
  const best = await pickBestVoice(lang);
  return new Promise((resolve) => {
    let done = false;
    let safety: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (safety) clearTimeout(safety);
      safety = null;
      resolve();
    };
    safety = setTimeout(finish, Math.max(10_000, text.length * 150));
    Speech.speak(text, {
      // Only an Enhanced or Premium voice is named: among the basic ones iOS's own default is better than the first listed.
      language: best && voiceTier(best) >= 500 ? best.language : LOCALES[lang],
      ...(best && voiceTier(best) >= 500 ? { voice: best.identifier } : {}),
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
    if (speaking === 0) scheduleRelax(250);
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
    if (speaking > 0) {
      await setAudioModeAsync({ allowsRecording: false, interruptionMode: 'duckOthers', playsInSilentMode: true, shouldPlayInBackground: true }).catch(() => undefined);
    } else {
      scheduleRelax(0);
    }
    resolve({ uri, durationMs: Date.now() - recordStartedAt, bytes });
  }
}

export const iosAudio: AudioService = {
  speak: (text, lang) => speakSegments([{ text, lang }]),
  speakSegments,
  isSpeaking: () => speaking > 0,
  voiceStatus: async (lang) => {
    const all = await Speech.getAvailableVoicesAsync().catch(() => []);
    return all.some((v) => v.language.toLowerCase().startsWith(lang)) ? 'ok' : 'missing';
  },
  installVoice: async () => {
    try {
      await Linking.openSettings();
      return true;
    } catch {
      return false;
    }
  },
  voiceName: async (lang) => {
    delete bestVoiceCache[lang];
    const pref = await pickBestVoice(lang);
    return pref?.name ?? null;
  },
  voices: async () => {
    const all = await Speech.getAvailableVoicesAsync().catch(() => []);
    return all
      .filter((v) => /^(en|fr|ru)\b/i.test(v.language))
      .map((v) => ({ name: v.name, locale: v.language, quality: voiceTier(v), network: false }));
  },
  playClip: async (uri, opts) => {
    if (!opts.duckOthers && activeClips >= MAX_CONCURRENT_CLIPS) return;
    // Increment before any await so burst taps cannot bypass MAX_CONCURRENT_CLIPS or race scheduleRelax.
    activeClips++;
    if (opts.duckOthers) speaking++;
    cancelRelax();
    try {
      const vol = Math.min(1, Math.max(0.05, opts.volume ?? (opts.duckUnderVoice ? 0.35 : 1)));
      const rate = opts.rate ? Math.min(2, Math.max(0.5, opts.rate)) : 1;
      const bg = AppState.currentState !== 'active';
      if (opts.duckOthers) {
        await voiceMode().catch(() => undefined);
      } else if ((!clipModeReady || bg) && speaking === 0 && !recorder && !recordStarting) {
        clipModeReady = !bg;
        await setAudioModeAsync({
          interruptionMode: 'mixWithOthers',
          playsInSilentMode: true,
          shouldPlayInBackground: bg,
        }).catch(() => {
          clipModeReady = false;
        });
        // If TTS started while awaiting setAudioModeAsync, restore duckOthers so mixWithOthers never clobbers speech.
        if (speaking > 0) {
          clipModeReady = false;
          await setAudioModeAsync({
            interruptionMode: 'duckOthers',
            shouldPlayInBackground: true,
            playsInSilentMode: true,
          }).catch(() => undefined);
        }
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
        safety = setTimeout(finish, 6500);
      });
    } finally {
      activeClips = Math.max(0, activeClips - 1);
      if (opts.duckOthers) speaking = Math.max(0, speaking - 1);
      if (activeClips === 0 && speaking === 0) scheduleRelax(opts.duckOthers ? 250 : 1500);
    }
  },
  record: async (maxMs, onStart) => {
    if (recorder) await finishRecording();
    cancelRelax();
    clipModeReady = false;
    recordStarting = true;
    stopWanted = false;
    let started = false;
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: 'doNotMix' });
      const preset = RecordingPresets.HIGH_QUALITY;
      // 24 kHz / 32 kbps AAC mono (.m4a) with MAX encoder quality (LOW_QUALITY sets audioQuality=0/MIN on iOS).
      const r = new AudioModule.AudioRecorder({ ...preset, ...preset.ios, sampleRate: 24_000, bitRate: 32_000, numberOfChannels: 1 }) as AudioRecorder;
      await r.prepareToRecordAsync();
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
      if (!started && !recorder) scheduleRelax(0);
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
    if (!recordStarting && !recorder) scheduleRelax(0);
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
