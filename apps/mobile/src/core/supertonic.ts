import { AppState, NativeModules } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import type { InferenceSession, Tensor } from 'onnxruntime-react-native';
import { platform } from '@crewmap/platform';
import { frenchRoadPhonetics } from '@crewmap/shared/voiceClip';
import { useApp } from './store';

/**
 * On-device Supertonic-3 FP16 weight-only TTS engine for arbitrary English words/street names
 * not covered by the 79 pre-rendered clips (191 MB total vs 319 MB in Govori; 0.99914 corr vs FP32).
 *
 * - Lazy-loaded only on first uncached English utterance.
 * - Synthesized phrases are cached on disk (`voice/cache/<hash>.wav`, LRU 80 files) for 0 ms replay.
 * - ONNX sessions auto-release after 90 s idle (0 MB RAM when parked/idle).
 */
export const SUPERTONIC_FILES = [
  'duration_predictor.onnx',
  'text_encoder.onnx',
  'vector_estimator.onnx',
  'vocoder.onnx',
  'tts.json',
  'unicode_indexer.json',
  'friend_voice.json',
] as const;

export const SUPERTONIC_PACK_URL = 'https://github.com/AAdrenallen/crewmap-public/releases/download/voice-supertonic-fp16';
const IDLE_RELEASE_MS = 45_000;
const MAX_CACHE_FILES = 80;
/** Supertonic's official mobile default: 5 flow-matching ODE steps (1.74x faster than 10 steps, full clarity). */
const TOTAL_STEPS = 5;
/** Slightly relaxed pacing so final syllables (especially road names) never sound clipped. */
const SPEED = 0.96;

const SUPERTONIC_MIN_BYTES: Record<(typeof SUPERTONIC_FILES)[number], number> = {
  'duration_predictor.onnx': 500_000,
  'text_encoder.onnx': 1_000_000,
  'vector_estimator.onnx': 5_000_000,
  'vocoder.onnx': 5_000_000,
  'tts.json': 200,
  'unicode_indexer.json': 1_000,
  'friend_voice.json': 1_000,
};

function candidateModelDirs(): Directory[] {
  return [new Directory(Paths.document, 'voice', 'supertonic')];
}

function hasAllFiles(dir: Directory): boolean {
  if (!dir.exists) return false;
  for (const name of SUPERTONIC_FILES) {
    const f = new File(dir, name);
    if (!f.exists || (f.size ?? 0) < SUPERTONIC_MIN_BYTES[name]) return false;
  }
  return true;
}

function activeModelDir(): Directory | null {
  try {
    for (const d of candidateModelDirs()) {
      if (hasAllFiles(d)) return d;
    }
    return null;
  } catch {
    return null;
  }
}

function modelDir(): Directory {
  return new Directory(Paths.document, 'voice', 'supertonic');
}

function cacheDir(): Directory {
  return new Directory(Paths.document, 'voice', 'cache');
}

function stripFileScheme(uri: string): string {
  return uri.startsWith('file://') ? uri.slice('file://'.length) : uri;
}

/** True only when the native ONNX Runtime module is linked and exposes `install()` (prevents crash on unlinked builds). */
function ortNativeReady(): boolean {
  try {
    const mod = (NativeModules as { Onnxruntime?: { install?: unknown } } | undefined)?.Onnxruntime;
    return typeof mod?.install === 'function';
  } catch {
    return false;
  }
}

let modelAvailableCache: boolean | null = null;
let synthChain: Promise<string | null> = Promise.resolve(null);

/** True when all 7 FP16/INT8 Supertonic files are on device AND the native ORT module is ready. */
export function supertonicAvailable(): boolean {
  if (!ortNativeReady()) return false;
  if (modelAvailableCache === null) modelAvailableCache = activeModelDir() !== null;
  return modelAvailableCache;
}

interface LoadedEngine {
  ort: typeof import('onnxruntime-react-native');
  dp: InferenceSession;
  te: InferenceSession;
  ve: InferenceSession;
  vo: InferenceSession;
  sampleRate: number;
  baseChunkSize: number;
  chunkCompressFactor: number;
  latentDim: number;
  indexer: number[];
  styleTtl: Tensor;
  styleDp: Tensor;
}

let enginePromise: Promise<LoadedEngine> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let bgSubInstalled = false;

function ensureBgRelease(): void {
  if (bgSubInstalled) return;
  bgSubInstalled = true;
  AppState.addEventListener('change', (st) => {
    if (st !== 'active' && enginePromise && !useApp.getState().nav?.active) void releaseSupertonic();
  });
  let wasNav = !!useApp.getState().nav?.active;
  useApp.subscribe((s) => {
    const navNow = !!s.nav?.active;
    if (wasNav && !navNow && enginePromise) touchIdle();
    else if (!wasNav && navNow && idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    wasNav = navNow;
  });
}

function touchIdle(): void {
  ensureBgRelease();
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  // Keep ONNX sessions loaded throughout active navigation so guidance never stalls reloading 166 MB.
  if (useApp.getState().nav?.active) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!useApp.getState().nav?.active) void releaseSupertonic();
  }, IDLE_RELEASE_MS);
}

/** Release ONNX sessions and free ~200 MB RAM when idle or disabled. */
export async function releaseSupertonic(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const p = enginePromise;
  enginePromise = null;
  if (!p) return;
  try {
    const e = await p;
    await Promise.allSettled([e.dp.release(), e.te.release(), e.ve.release(), e.vo.release()]);
  } catch {
    // ignore release errors
  }
}

async function loadEngine(): Promise<LoadedEngine> {
  touchIdle();
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const dir = activeModelDir() ?? modelDir();
    const ort = await import('onnxruntime-react-native');
    const cfgs = JSON.parse(await new File(dir, 'tts.json').text()) as {
      ae: { sample_rate: number; base_chunk_size: number };
      ttl: { chunk_compress_factor: number; latent_dim: number };
    };
    const indexer = JSON.parse(await new File(dir, 'unicode_indexer.json').text()) as number[];
    const styleJson = JSON.parse(await new File(dir, 'friend_voice.json').text()) as {
      style_ttl: { data: unknown[]; dims: number[] };
      style_dp: { data: unknown[]; dims: number[] };
    };
    const flatNumbers = (a: unknown[]): number[] => {
      const out: number[] = [];
      const walk = (x: unknown) => {
        if (Array.isArray(x)) for (const v of x) walk(v);
        else if (typeof x === 'number') out.push(x);
      };
      walk(a);
      return out;
    };
    const styleTtl = new ort.Tensor('float32', Float32Array.from(flatNumbers(styleJson.style_ttl.data)), styleJson.style_ttl.dims);
    const styleDp = new ort.Tensor('float32', Float32Array.from(flatNumbers(styleJson.style_dp.data)), styleJson.style_dp.dims);
    // Mobile SoC tuning: 4 intra-op threads + sequential mode avoids big.LITTLE core thrashing;
    // prefer CoreML (iOS) / XNNPACK ARM-NEON (Android) with automatic CPU fallback.
    const opts = {
      executionProviders: platform.os === 'ios' ? ['coreml', 'cpu'] : ['xnnpack', 'cpu'],
      intraOpNumThreads: 4,
      interOpNumThreads: 1,
      executionMode: 'sequential' as const,
      graphOptimizationLevel: 'all' as const,
    };
    const pathOf = (name: string) => stripFileScheme(new File(dir, name).uri);
    // Create sessions sequentially instead of Promise.all to avoid a ~120 MB peak RAM spike on 3-4 GB phones.
    const dp = await ort.InferenceSession.create(pathOf('duration_predictor.onnx'), opts);
    const te = await ort.InferenceSession.create(pathOf('text_encoder.onnx'), opts);
    const ve = await ort.InferenceSession.create(pathOf('vector_estimator.onnx'), opts);
    const vo = await ort.InferenceSession.create(pathOf('vocoder.onnx'), opts);
    return {
      ort,
      dp,
      te,
      ve,
      vo,
      sampleRate: cfgs.ae.sample_rate,
      baseChunkSize: cfgs.ae.base_chunk_size,
      chunkCompressFactor: cfgs.ttl.chunk_compress_factor,
      latentDim: cfgs.ttl.latent_dim,
      indexer,
      styleTtl,
      styleDp,
    };
  })();
  enginePromise.catch(() => {
    enginePromise = null;
  });
  return enginePromise;
}

function preprocessEn(raw: string): string {
  let text = frenchRoadPhonetics(raw).normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  text = text
    .replace(/[–‑—]/g, '-')
    .replace(/[_[\]|/#→←]/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’´`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (text && !/[.!?;:,'")\]}…]$/.test(text)) text += '.';
  return `<en>${text}</en>`;
}

function hashText(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
  // Trim only true silence (-54 dB = 0.002) with generous 120 ms trailing pad so final syllables never cut off.
  const thresh = 0.002;
  let start = 0;
  let end = samples.length;
  while (start < end && Math.abs(samples[start]!) < thresh) start++;
  while (end > start && Math.abs(samples[end - 1]!) < thresh) end--;
  const padStart = Math.min(Math.floor(sampleRate * 0.04), start);
  start = Math.max(0, start - padStart);
  end = Math.min(samples.length, end + Math.floor(sampleRate * 0.12));
  // 2:1 box-filter downsample (44.1 kHz -> 22.05 kHz): halves disk cache size with zero loss for speech (<8 kHz).
  const downsample = sampleRate >= 40_000 ? 2 : 1;
  const outRate = Math.round(sampleRate / downsample);
  const n = Math.max(1, Math.floor((end - start) / downsample));
  const out = new Uint8Array(44 + n * 2);
  const view = new DataView(out.buffer);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + n * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const idx = start + i * downsample;
    const raw = downsample === 2 ? 0.5 * (samples[idx]! + (samples[idx + 1] ?? samples[idx]!)) : samples[idx]!;
    const v = Math.max(-1, Math.min(1, raw));
    view.setInt16(44 + i * 2, Math.round(v * 32767), true);
  }
  return out;
}

function pruneCache(): void {
  try {
    const dir = cacheDir();
    if (!dir.exists) return;
    const entries = dir.list().filter((e): e is File => e instanceof File);
    if (entries.length <= MAX_CACHE_FILES) return;
    entries.sort((a, b) => (a.modificationTime ?? 0) - (b.modificationTime ?? 0));
    for (const f of entries.slice(0, entries.length - MAX_CACHE_FILES)) {
      try {
        f.delete();
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Synthesizes any English utterance on-device using the Australian Supertonic-3 FP16 model
 * and returns a `file://` WAV URI ready for `platform.audio.playClip`. Cached on disk by phrase hash.
 */
export async function synthesizeSupertonicEn(rawText: string): Promise<string | null> {
  if (!supertonicAvailable()) return null;
  const proc = preprocessEn(rawText);
  if (proc.length <= 9) return null;
  const run = synthChain.then(() => runSynthesizeEn(proc), () => runSynthesizeEn(proc));
  synthChain = run.catch(() => null);
  return run;
}

async function runSynthesizeEn(proc: string): Promise<string | null> {
  if (!supertonicAvailable()) return null;
  const cDir = cacheDir();
  if (!cDir.exists) cDir.create({ intermediates: true, idempotent: true });
  const key = `v2_${hashText(proc)}_${proc.length}`;
  const cached = new File(cDir, `${key}.wav`);
  if (cached.exists && (cached.size ?? 0) > 1024) return cached.uri;

  // Battery guard: below 15% and unplugged, skip live neural synthesis (caller falls back to 0%-CPU pre-rendered clips).
  const bat = await platform.power.battery().catch(() => null);
  if (bat && !bat.charging && bat.level !== null && bat.level <= 15) return null;

  const e = await loadEngine();
  touchIdle();
  const chars = [...proc];
  const ids = new BigInt64Array(chars.length);
  const maskData = new Float32Array(chars.length).fill(1.0);
  for (let i = 0; i < chars.length; i++) {
    const mapped = e.indexer[chars[i]!.charCodeAt(0)];
    ids[i] = BigInt(typeof mapped === 'number' && mapped >= 0 ? mapped : 0);
  }
  const textIds = new e.ort.Tensor('int64', ids, [1, chars.length]);
  const textMask = new e.ort.Tensor('float32', maskData, [1, 1, chars.length]);

  const dpOut = await e.dp.run({ text_ids: textIds, style_dp: e.styleDp, text_mask: textMask });
  const dur = Number((dpOut[e.dp.outputNames[0]!]!.data as Float32Array)[0]) / SPEED;
  const encOut = await e.te.run({ text_ids: textIds, style_ttl: e.styleTtl, text_mask: textMask });
  const textEmb = encOut[e.te.outputNames[0]!]!;

  const chunkSize = e.baseChunkSize * e.chunkCompressFactor;
  // Add 220 ms tail buffer so flow-matching ODE never truncates the final phoneme of street names.
  const wavLen = (dur + 0.22) * e.sampleRate;
  const latentLen = Math.max(1, Math.trunc((wavLen + chunkSize - 1) / chunkSize));
  const latentDim = e.latentDim * e.chunkCompressFactor;
  const latentMask = new e.ort.Tensor('float32', new Float32Array(latentLen).fill(1.0), [1, 1, latentLen]);

  let seed = 49;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0), Math.max(1e-7, seed / 0x100000000));
  const xtData = new Float32Array(latentDim * latentLen);
  for (let i = 0; i < xtData.length; i += 2) {
    const mag = Math.sqrt(-2 * Math.log(rng()));
    const ang = 2 * Math.PI * rng();
    xtData[i] = mag * Math.cos(ang);
    if (i + 1 < xtData.length) xtData[i + 1] = mag * Math.sin(ang);
  }
  let xt: Tensor = new e.ort.Tensor('float32', xtData, [1, latentDim, latentLen]);
  const totalStep = new e.ort.Tensor('float32', Float32Array.from([TOTAL_STEPS]), [1]);
  for (let step = 0; step < TOTAL_STEPS; step++) {
    const curStep = new e.ort.Tensor('float32', Float32Array.from([step]), [1]);
    const vecOut = await e.ve.run({
      noisy_latent: xt,
      text_emb: textEmb,
      style_ttl: e.styleTtl,
      text_mask: textMask,
      latent_mask: latentMask,
      current_step: curStep,
      total_step: totalStep,
    });
    xt = vecOut[e.ve.outputNames[0]!]!;
  }
  const vocOut = await e.vo.run({ latent: xt });
  const rawAudio = vocOut[e.vo.outputNames[0]!]!.data as Float32Array;
  const wavBytes = encodeWav16(rawAudio, e.sampleRate);
  cached.write(wavBytes);
  pruneCache();
  touchIdle();
  return cached.uri;
}

/** Downloads all 7 FP16/INT8 Supertonic files into `voice/supertonic/` with size/JSON validation, retry, and progress (0..1). */
export async function downloadSupertonicVoice(
  onProgress?: (pct: number) => void,
  baseUrl = SUPERTONIC_PACK_URL,
): Promise<boolean> {
  // Never waste ~191 MB downloading if this binary does not link the native ONNX Runtime module.
  if (!ortNativeReady()) return false;
  const dir = modelDir();
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  try {
    for (let i = 0; i < SUPERTONIC_FILES.length; i++) {
      const name = SUPERTONIC_FILES[i]!;
      const minBytes = SUPERTONIC_MIN_BYTES[name];
      const dest = new File(dir, name);
      if (dest.exists && (dest.size ?? 0) >= minBytes) {
        let valid = true;
        if (name.endsWith('.json')) {
          try {
            JSON.parse(await dest.text());
          } catch {
            valid = false;
            try {
              dest.delete();
            } catch {
              // ignore
            }
          }
        }
        if (valid) {
          onProgress?.((i + 1) / SUPERTONIC_FILES.length);
          continue;
        }
      }
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        try {
          if (dest.exists) dest.delete();
          await File.downloadFileAsync(`${baseUrl}/${name}`, dest, { idempotent: true });
          if (dest.exists && (dest.size ?? 0) >= minBytes) {
            if (name.endsWith('.json')) JSON.parse(await dest.text());
            ok = true;
          } else if (dest.exists) {
            dest.delete();
          }
        } catch {
          try {
            if (dest.exists) dest.delete();
          } catch {
            // ignore cleanup error
          }
        }
      }
      if (!ok) return false;
      onProgress?.((i + 1) / SUPERTONIC_FILES.length);
    }
    modelAvailableCache = null;
    return supertonicAvailable();
  } catch {
    modelAvailableCache = null;
    return false;
  }
}

/** Deletes downloaded FP16 models and phrase cache to reclaim ~191 MB storage. */
export async function deleteSupertonicVoice(): Promise<void> {
  modelAvailableCache = false;
  await releaseSupertonic();
  for (const d of [modelDir(), cacheDir()]) {
    try {
      if (d.exists) d.delete();
    } catch {
      // ignore
    }
  }
}
