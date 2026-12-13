// Builds the original "Crew Radio" announcer emote lines + non-verbal stings (see docs/ASSET-CREDITS.md).
// Uses expressive Neural TTS (en-AU-WilliamNeural jokey Australian, fr-CA-AntoineNeural, ru-RU-DmitryNeural) via
// msedge-tts → punchy vocal FFmpeg mastering chain → mono AAC/M4A (native on both iOS AVPlayer and Android SoundPool). Writes apps/mobile/src/core/emoteVoiceAssets.ts.
// Usage: node tools/voice/build.mjs
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const root = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const tools = join(root, '.tools');
const ffDir = readdirSync(join(tools, 'ffmpeg-dl')).find((d) => statSync(join(tools, 'ffmpeg-dl', d)).isDirectory());
const ffmpeg = join(tools, 'ffmpeg-dl', ffDir, 'bin/ffmpeg.exe');
const ffprobe = ffmpeg.replace(/ffmpeg\.exe$/, 'ffprobe.exe');
const work = join(root, '.cache/voice-build');
const out = join(root, 'apps/mobile/assets/emotes');
const recordings = join(root, 'tools/voice/recordings');
const lines = JSON.parse(readFileSync(join(root, 'tools/voice/lines.json'), 'utf8'));

const { MsEdgeTTS, OUTPUT_FORMAT } = require(join(root, '.cache/voice-test/node_modules/msedge-tts'));

// Expressive neural voices with 2 intensity tiers:
// - index 0 (calm): relaxed, warm delivery for regular taps
// - index 1 (hype): faster, higher-energy projected delivery for hype emotes & rapid spam escalation
const VOICES = {
  en: { voice: 'en-AU-WilliamNeural', calm: { rate: '+4%', pitch: '+1Hz' }, hype: { rate: '+22%', pitch: '+8Hz' } },
  fr: { voice: 'fr-CA-AntoineNeural', calm: { rate: '+4%', pitch: '+1Hz' }, hype: { rate: '+20%', pitch: '+7Hz' } },
  ru: { voice: 'ru-RU-DmitryNeural', calm: { rate: '+4%', pitch: '+1Hz' }, hype: { rate: '+18%', pitch: '+6Hz' } },
};
const MAX_S = 2.2;
const keep = process.argv.includes('--keep');

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
if (!keep) rmSync(join(out, 'voice'), { recursive: true, force: true });
rmSync(join(out, 'sting'), { recursive: true, force: true });

const ff = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const AAC = ['-ac', '1', '-c:a', 'aac', '-b:a', '32k', '-ar', '24000', '-movflags', '+faststart', '-map_metadata', '-1'];

const piper = join(tools, 'piper-dl/piper/piper.exe');
const PIPER_FALLBACK = {
  en: 'en_US-norman-medium',
  fr: 'fr_FR-gilles-low',
  ru: 'ru_RU-denis-medium',
};

function synthesizePiper(lang, lineDir, text) {
  const name = PIPER_FALLBACK[lang];
  const cfgPath = join(work, `${name}.onnx.json`);
  if (!existsSync(cfgPath)) {
    const j = JSON.parse(readFileSync(join(tools, 'piper-voices', `${name}.onnx.json`), 'utf8'));
    for (const k of Object.keys(j.phoneme_id_map)) if ([...k].length > 1) delete j.phoneme_id_map[k];
    writeFileSync(cfgPath, JSON.stringify(j));
  }
  const raw = join(lineDir, 'piper.wav');
  execFileSync(piper, ['-m', join(tools, 'piper-voices', `${name}.onnx`), '-c', cfgPath, '-f', raw, '--length_scale', '0.82', '--sentence_silence', '0'], { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
  return raw;
}

async function synthesize(lang, voice, lineDir, text, opts) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioFilePath } = await tts.toFile(lineDir, text, opts);
      tts.close();
      await new Promise((r) => setTimeout(r, 250));
      return audioFilePath;
    } catch {
      try { tts.close(); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 600));
    }
  }
  return synthesizePiper(lang, lineDir, text);
}

const manifest = {};
for (const [lang, v] of Object.entries(VOICES)) {
  mkdirSync(join(out, 'voice', lang), { recursive: true });
  manifest[lang] = {};
  for (const [preset, list] of Object.entries(lines[lang])) {
    manifest[lang][preset] = [];
    for (let i = 0; i < list.length; i++) {
      const file = `${preset}-${i}.m4a`;
      const dest = join(out, 'voice', lang, file);
      const recPath = join(recordings, lang, `${preset}-${i}.wav`);
      const hasCustomRec = existsSync(recPath);
      if (keep && !hasCustomRec && existsSync(dest) && statSync(dest).size > 500) {
        manifest[lang][preset].push(`voice/${lang}/${file}`);
        continue;
      }
      const text = list[i];
      const lineDir = join(work, `${lang}-${preset}-${i}`);
      mkdirSync(lineDir, { recursive: true });
      const trimmed = join(work, `${lang}-${preset}-${i}-trim.wav`);
      if (hasCustomRec) {
        // Custom recorded clips are already tight; use a very gentle -58dB threshold so initial consonants/laughs are untouched.
        ff(['-i', recPath, '-af', 'silenceremove=start_periods=1:start_threshold=-58dB,areverse,silenceremove=start_periods=1:start_threshold=-58dB,areverse', trimmed]);
      } else {
        const tier = i === 1 ? v.hype : v.calm;
        const audioFilePath = await synthesize(lang, v.voice, lineDir, text, tier);
        ff(['-i', audioFilePath, '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse', trimmed]);
      }
      const dur = Number(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', trimmed]).toString());
      const tempo = dur > MAX_S - 0.12 ? Math.min(1.4, dur / (MAX_S - 0.12)) : 1;
      // Tier 0 (calm): warm, natural vocal EQ; Tier 1 (hype): extra presence & punchy compression for spam intensity.
      const eq =
        i === 1
          ? 'highpass=f=120,equalizer=f=240:t=q:w=1.2:g=3,equalizer=f=3200:t=q:w=1.0:g=5.5,equalizer=f=6500:t=q:w=1.4:g=2.5'
          : 'highpass=f=100,equalizer=f=200:t=q:w=1.2:g=2,equalizer=f=2800:t=q:w=1.2:g=3';
      const comp = i === 1 ? 'acompressor=threshold=-22dB:ratio=4:attack=3:release=60:makeup=3' : 'acompressor=threshold=-18dB:ratio=2.5:attack=6:release=80:makeup=1.5';
      const norm = i === 1 ? 'loudnorm=I=-13:TP=-1.0:LRA=5' : 'loudnorm=I=-16:TP=-1.5:LRA=7';
      const chain = [
        ...(tempo > 1.01 ? [`atempo=${tempo.toFixed(3)}`] : []),
        eq,
        comp,
        norm,
        `atrim=0:${MAX_S},afade=t=out:st=${Math.max(0.1, Math.min(dur / tempo, MAX_S) - 0.06).toFixed(3)}:d=0.06`,
      ].join(',');
      ff(['-i', trimmed, '-af', chain, ...AAC, join(out, 'voice', lang, file)]);
      manifest[lang][preset].push(`voice/${lang}/${file}`);
    }
  }
}

// Non-verbal stings (procedural, original): horn honk, whoosh, pop, crowd cheer.
mkdirSync(join(out, 'sting'), { recursive: true });
const STINGS = {
  // Two detuned square-ish tones (car horn chord), short double honk.
  horn: ['-f', 'lavfi', '-i', "aevalsrc='0.3*(sgn(sin(2*PI*370*t))+sgn(sin(2*PI*466*t)))*(lt(mod(t,0.26),0.2))':s=24000:d=0.5", '-af', 'lowpass=f=2500,afade=t=out:st=0.42:d=0.08'],
  // Band-passed noise sweeping up then fading.
  whoosh: ['-f', 'lavfi', '-i', 'anoisesrc=d=0.45:c=pink:r=24000:a=0.6', '-af', "bandpass=f=900:w=600,volume='min(1,t*5)':eval=frame,afade=t=out:st=0.2:d=0.25"],
  // Fast downward sine blip.
  pop: ['-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*(900-1600*t)*t)*exp(-t*28)':s=24000:d=0.18"],
  // Crowd-ish cheer: wide noise with a fast tremolo and a slow swell.
  cheer: ['-f', 'lavfi', '-i', 'anoisesrc=d=1.1:c=pink:r=24000:a=0.5', '-af', 'bandpass=f=1400:w=1800,tremolo=f=11:d=0.6,afade=t=in:d=0.25,afade=t=out:st=0.7:d=0.4'],
};
for (const [name, args] of Object.entries(STINGS)) {
  const i = args.indexOf('-af');
  const src = i < 0 ? args : args.slice(0, i);
  const af = [...(i < 0 ? [] : [args[i + 1]]), 'loudnorm=I=-18:TP=-2'].join(',');
  ff([...src, '-af', af, ...AAC, join(out, 'sting', `${name}.m4a`)]);
}

const ts = [
  '// Generated by tools/voice/build.mjs: do not edit by hand.',
  "import type { Lang } from '@crewmap/shared/i18n';",
  "import type { EmotePreset } from '@crewmap/shared/emotes';",
  '',
  '/** Crew Radio announcer lines per language and preset (1-3 variants each): every preset has its own lines. */',
  'export const VOICE_LINES: Record<Lang, Record<EmotePreset, number[]>> = {',
  ...Object.entries(manifest).flatMap(([lang, presets]) => [
    `  ${lang}: {`,
    ...Object.entries(presets).map(([p, files]) => `    ${p}: [${files.map((f) => `require('../../assets/emotes/${f}')`).join(', ')}],`),
    '  },',
  ]),
  '};',
  '',
  '/** Non-verbal layers under the voice. */',
  'export const STINGS = {',
  ...Object.keys(STINGS).map((s) => `  ${s}: require('../../assets/emotes/sting/${s}.m4a') as number,`),
  '} as const;',
  'export type Sting = keyof typeof STINGS;',
  '',
];
writeFileSync(join(root, 'apps/mobile/src/core/emoteVoiceAssets.ts'), ts.join('\n'));

let total = 0;
const walk = (d) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : (total += statSync(join(d, f)).size)));
walk(join(out, 'voice'));
walk(join(out, 'sting'));
console.log(`voice + stings: ${(total / 1024).toFixed(1)} KB`);
