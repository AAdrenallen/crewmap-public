// Renders fixed English friend-voice clips from a100 work/crewmap-voice (onnx_mixed + styles/friend_voice.json)
// into compact AAC/M4A clips in apps/mobile/assets/voice/en/ and writes apps/mobile/src/core/voiceEnAssets.ts.
// Usage: node tools/voice/render-en-clips.mjs [--voice-dir <path>]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EN_VOICE_CLIP_SPECS } from '../../packages/shared/src/voiceClip.ts';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const argIdx = process.argv.indexOf('--voice-dir');
const VOICE_DIR = argIdx >= 0 && process.argv[argIdx + 1] ? process.argv[argIdx + 1] : join(ROOT, 'a100 work', 'crewmap-voice');
const ONNX_DIR = join(VOICE_DIR, 'onnx_mixed');
const STYLE_PATH = join(VOICE_DIR, 'styles', 'friend_voice.json');

const ORT_PATH = join(ROOT, '.cache', 'voice-test', 'node_modules', 'onnxruntime-node');
if (!existsSync(ORT_PATH)) {
  throw new Error(`Missing onnxruntime-node in ${ORT_PATH}`);
}
const ort = require(ORT_PATH);

const ffDir = readdirSync(join(ROOT, '.tools', 'ffmpeg-dl')).find((d) =>
  statSync(join(ROOT, '.tools', 'ffmpeg-dl', d)).isDirectory(),
);
if (!ffDir) throw new Error('Missing ffmpeg directory in .tools/ffmpeg-dl');
const ffmpeg = join(ROOT, '.tools', 'ffmpeg-dl', ffDir, 'bin', 'ffmpeg.exe');

const OUT_ASSETS = join(ROOT, 'apps', 'mobile', 'assets', 'voice', 'en');
const MANIFEST_PATH = join(ROOT, 'apps', 'mobile', 'src', 'core', 'voiceEnAssets.ts');
const WORK_DIR = join(ROOT, '.cache', 'voice-en-work');

function preprocessText(raw) {
  let text = raw.normalize('NFKD');
  const replacements = {
    '–': '-',
    '‑': '-',
    '—': '-',
    _: ' ',
    '\u201c': '"',
    '\u201d': '"',
    '\u2018': "'",
    '\u2019': "'",
    '´': "'",
    '`': "'",
    '[': ' ',
    ']': ' ',
    '|': ' ',
    '/': ' ',
    '#': ' ',
    '→': ' ',
    '←': ' ',
  };
  for (const [k, v] of Object.entries(replacements)) text = text.replaceAll(k, v);
  text = text.replace(/\s+/g, ' ').trim();
  if (!/[.!?;:,'")\]}…]$/.test(text)) text += '.';
  return `<en>${text}</en>`;
}

function makeRng(seed = 49) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return Math.max(1e-7, s / 0x100000000);
  };
}

function randn(len, rng) {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 2) {
    const u1 = rng();
    const u2 = rng();
    const mag = Math.sqrt(-2 * Math.log(u1));
    out[i] = mag * Math.cos(2 * Math.PI * u2);
    if (i + 1 < len) out[i + 1] = mag * Math.sin(2 * Math.PI * u2);
  }
  return out;
}

function writeWav16(path, samples, sampleRate) {
  const numSamples = samples.length;
  const buf = Buffer.alloc(44 + numSamples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + numSamples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(numSamples * 2, 40);
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  writeFileSync(path, buf);
}

const cfgs = JSON.parse(readFileSync(join(ONNX_DIR, 'tts.json'), 'utf8'));
const indexer = JSON.parse(readFileSync(join(ONNX_DIR, 'unicode_indexer.json'), 'utf8'));
const styleJson = JSON.parse(readFileSync(STYLE_PATH, 'utf8'));

const styleTtl = new ort.Tensor('float32', Float32Array.from(styleJson.style_ttl.data.flat(Infinity)), styleJson.style_ttl.dims);
const styleDp = new ort.Tensor('float32', Float32Array.from(styleJson.style_dp.data.flat(Infinity)), styleJson.style_dp.dims);

const sampleRate = cfgs.ae.sample_rate;
const baseChunkSize = cfgs.ae.base_chunk_size;
const chunkCompressFactor = cfgs.ttl.chunk_compress_factor;
const latentDimCfg = cfgs.ttl.latent_dim;

console.log(`Loading Supertonic-3 ONNX models from ${ONNX_DIR} (sr=${sampleRate})...`);
const opts = { executionProviders: ['cpu'] };
const [dpOrt, textEncOrt, vecOrt, vocOrt] = await Promise.all([
  ort.InferenceSession.create(join(ONNX_DIR, 'duration_predictor.onnx'), opts),
  ort.InferenceSession.create(join(ONNX_DIR, 'text_encoder.onnx'), opts),
  ort.InferenceSession.create(join(ONNX_DIR, 'vector_estimator.onnx'), opts),
  ort.InferenceSession.create(join(ONNX_DIR, 'vocoder.onnx'), opts),
]);

rmSync(WORK_DIR, { recursive: true, force: true });
mkdirSync(WORK_DIR, { recursive: true });
mkdirSync(OUT_ASSETS, { recursive: true });

const TOTAL_STEPS = 10;
const SPEED = 1.02;
const rng = makeRng(49);

const FORCE = process.argv.includes('--force');
let totalBytes = 0;
let rendered = 0;
for (const spec of EN_VOICE_CLIP_SPECS) {
  const outPath = join(OUT_ASSETS, `${spec.id}.m4a`);
  if (!FORCE && existsSync(outPath) && statSync(outPath).size > 512) {
    totalBytes += statSync(outPath).size;
    continue;
  }
  rendered++;
  const proc = preprocessText(spec.text);
  const chars = [...proc];
  const ids = new BigInt64Array(chars.length);
  const maskData = new Float32Array(chars.length).fill(1.0);
  for (let i = 0; i < chars.length; i++) {
    const mapped = indexer[chars[i].charCodeAt(0)];
    ids[i] = BigInt(typeof mapped === 'number' && mapped >= 0 ? mapped : 0);
  }
  const textIds = new ort.Tensor('int64', ids, [1, chars.length]);
  const textMask = new ort.Tensor('float32', maskData, [1, 1, chars.length]);

  const dpOut = await dpOrt.run({ text_ids: textIds, style_dp: styleDp, text_mask: textMask });
  const dur = Number(dpOut[dpOrt.outputNames[0]].data[0]) / SPEED;

  const encOut = await textEncOrt.run({ text_ids: textIds, style_ttl: styleTtl, text_mask: textMask });
  const textEmb = encOut[textEncOrt.outputNames[0]];

  const wavLenMax = dur * sampleRate;
  const wavLengths = Math.trunc(dur * sampleRate);
  const chunkSize = baseChunkSize * chunkCompressFactor;
  const latentLen = Math.max(1, Math.trunc((wavLenMax + chunkSize - 1) / chunkSize));
  const latentDim = latentDimCfg * chunkCompressFactor;
  const latentCount = Math.floor((wavLengths + chunkSize - 1) / chunkSize);

  const maskLatentData = new Float32Array(latentLen);
  for (let i = 0; i < latentLen; i++) maskLatentData[i] = i < latentCount ? 1.0 : 0.0;
  const latentMask = new ort.Tensor('float32', maskLatentData, [1, 1, latentLen]);

  const xtData = randn(latentDim * latentLen, rng);
  for (let d = 0; d < latentDim; d++) {
    const off = d * latentLen;
    for (let t = 0; t < latentLen; t++) xtData[off + t] *= maskLatentData[t];
  }
  let xt = new ort.Tensor('float32', xtData, [1, latentDim, latentLen]);
  const totalStepTensor = new ort.Tensor('float32', Float32Array.from([TOTAL_STEPS]), [1]);

  for (let step = 0; step < TOTAL_STEPS; step++) {
    const curStepTensor = new ort.Tensor('float32', Float32Array.from([step]), [1]);
    const vecOut = await vecOrt.run({
      noisy_latent: xt,
      text_emb: textEmb,
      style_ttl: styleTtl,
      text_mask: textMask,
      latent_mask: latentMask,
      current_step: curStepTensor,
      total_step: totalStepTensor,
    });
    xt = vecOut[vecOrt.outputNames[0]];
  }

  const vocOut = await vocOrt.run({ latent: xt });
  const rawAudio = vocOut[vocOrt.outputNames[0]].data;
  const wavPath = join(WORK_DIR, `${spec.id}.wav`);
  writeWav16(wavPath, rawAudio, sampleRate);

  execFileSync(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    wavPath,
    '-af',
    'silenceremove=start_periods=1:start_threshold=-42dB:detection=peak:start_silence=0.04,areverse,silenceremove=start_periods=1:start_threshold=-42dB:detection=peak:start_silence=0.04,areverse,loudnorm=I=-16:TP=-1.5:LRA=7',
    '-ac',
    '1',
    '-c:a',
    'aac',
    '-b:a',
    '32k',
    '-ar',
    '24000',
    '-movflags',
    '+faststart',
    '-map_metadata',
    '-1',
    outPath,
  ]);
  const bytes = statSync(outPath).size;
  totalBytes += bytes;
  console.log(`  ${spec.id}.m4a  ${(bytes / 1024).toFixed(1)} KB  ("${spec.text}")`);
}

const lines = [
  '// Generated by tools/voice/render-en-clips.mjs: do not edit by hand.',
  "import type { EnVoiceClipId } from '@crewmap/shared/voiceClip';",
  '',
  '/** Pre-rendered English navigation and alert clips synthesized from the local friend-voice ONNX model (T9). */',
  'export const EN_VOICE_CLIPS: Record<EnVoiceClipId, number> = {',
  ...EN_VOICE_CLIP_SPECS.map((s) => `  ${s.id}: require('../../assets/voice/en/${s.id}.m4a') as number,`),
  '};',
  '',
  'export const EN_VOICE_CLIP_IDS: ReadonlySet<string> = new Set(Object.keys(EN_VOICE_CLIPS));',
  '',
];
writeFileSync(MANIFEST_PATH, lines.join('\n'));
rmSync(WORK_DIR, { recursive: true, force: true });
console.log(`Done: ${EN_VOICE_CLIP_SPECS.length} clips (${rendered} newly synthesized), total ${(totalBytes / 1024).toFixed(1)} KB -> ${MANIFEST_PATH}`);
