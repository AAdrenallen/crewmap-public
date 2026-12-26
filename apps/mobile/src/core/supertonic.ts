import { AppState, NativeModules } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import type { InferenceSession, Tensor } from 'onnxruntime-react-native';
import { platform } from '@crewmap/platform';
import { LATEST_VOICE_PACK, packText, saysName, VOICE_PACKS, type PackLang, type VoicePack } from '@crewmap/shared/voicePack';
import { useApp } from './store';

/**
 * On-device Supertonic-3 voice for any sentence, street names included, in the languages the installed pack is good at
 * (`VOICE_PACKS`, D156). English also has pre-rendered clips; everything else falls back to the system voice.
 *
 * - Lazy-loaded on the first phrase that needs it; phrases are cached on disk (`voice/cache/<hash>.wav`, 80 files).
 * - ONNX sessions stay loaded while navigating and are released 45 s after.
 */
const IDLE_RELEASE_MS = 45_000;
const MAX_CACHE_FILES = 80;
/** Supertonic's official mobile default: 5 flow-matching ODE steps (1.74x faster than 10 steps, full clarity). */
const TOTAL_STEPS = 5;
/** Slightly relaxed pacing so final syllables (especially road names) never sound clipped. */
const SPEED = 0.96;

const packDir = (p: VoicePack): Directory => new Directory(Paths.document, 'voice', p.dir);

function packComplete(p: VoicePack): boolean {
  const dir = packDir(p);
  if (!dir.exists) return false;
  for (const { name, minBytes } of p.files) {
    const f = new File(dir, name);
    if (!f.exists || (f.size ?? 0) < minBytes) return false;
  }
  return true;
}

/** Newest complete pack on this phone. */
function installedPack(): VoicePack | null {
  try {
    return [...VOICE_PACKS].reverse().find(packComplete) ?? null;
  } catch {
    return null;
  }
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

let packCache: VoicePack | null | undefined;
let synthChain: Promise<string | null> = Promise.resolve(null);

function activePack(): VoicePack | null {
  if (!ortNativeReady()) return null;
  if (packCache === undefined) packCache = installedPack();
  return packCache;
}

/** True when a pack that is good at `lang` is on this phone and the native runtime is linked. */
export function supertonicSpeaks(lang: PackLang): boolean {
  return activePack()?.langs.includes(lang) ?? false;
}

/** The pack offered for download speaks `lang`. */
export function supertonicOffers(lang: PackLang): boolean {
  return LATEST_VOICE_PACK.langs.includes(lang);
}

/** The newest pack is installed (an older one keeps speaking until the new one is complete). */
export function supertonicUpToDate(): boolean {
  return activePack() === LATEST_VOICE_PACK;
}

interface LoadedEngine {
  pack: VoicePack;
  ort: typeof import('onnxruntime-react-native');
  dp: InferenceSession;
  /** Second pair of the text models, for lines with a street name (`nameEncoder` packs). */
  names: { dp: InferenceSession; te: InferenceSession } | null;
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

/** Speed test only (dev/voice): other execution providers than the app's. */
let benchProviders: string[] | null = null;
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

/** Release ONNX sessions and free ~200 MB RAM when idle or disabled. Serialized with active synthesis. */
export async function releaseSupertonic(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const run = synthChain.then(
    async (): Promise<string | null> => {
      const p = enginePromise;
      enginePromise = null;
      if (!p) return null;
      try {
        const e = await p;
        await Promise.allSettled([e.dp, e.te, e.ve, e.vo, ...(e.names ? [e.names.dp, e.names.te] : [])].map((x) => x.release()));
      } catch {
        // ignore release errors
      }
      return null;
    },
    async (): Promise<string | null> => {
      const p = enginePromise;
      enginePromise = null;
      if (!p) return null;
      try {
        const e = await p;
        await Promise.allSettled([e.dp, e.te, e.ve, e.vo, ...(e.names ? [e.names.dp, e.names.te] : [])].map((x) => x.release()));
      } catch {
        // ignore release errors
      }
      return null;
    },
  );
  synthChain = run.catch(() => null);
  await run;
}

async function loadEngine(): Promise<LoadedEngine> {
  touchIdle();
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const pack = activePack();
    if (!pack) throw new Error('no voice pack');
    const dir = packDir(pack);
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
    // CoreML (iOS) with CPU fallback; Android's slim engine is CPU only (D156).
    const opts = {
      executionProviders: benchProviders ?? (platform.os === 'ios' ? ['coreml', 'cpu'] : ['cpu']),
      intraOpNumThreads: 4,
      interOpNumThreads: 1,
      executionMode: 'sequential' as const,
      graphOptimizationLevel: 'all' as const,
    };
    const pathOf = (name: string) => stripFileScheme(new File(dir, name).uri);
    // Create sessions sequentially instead of Promise.all to avoid a ~120 MB peak RAM spike on 3-4 GB phones.
    const dp = await ort.InferenceSession.create(pathOf('duration_predictor.onnx'), opts);
    const te = await ort.InferenceSession.create(pathOf('text_encoder.onnx'), opts);
    const names = pack.nameEncoder
      ? {
          dp: await ort.InferenceSession.create(pathOf('duration_predictor_names.onnx'), opts),
          te: await ort.InferenceSession.create(pathOf('text_encoder_names.onnx'), opts),
        }
      : null;
    const ve = await ort.InferenceSession.create(pathOf('vector_estimator.onnx'), opts);
    const vo = await ort.InferenceSession.create(pathOf('vocoder.onnx'), opts);
    return {
      pack,
      ort,
      dp,
      names,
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
 * Says `rawText` in this voice and returns a `file://` WAV ready for `platform.audio.playClip`, or null when the
 * installed pack does not speak `lang` (the caller uses the system voice). `names`: road and place names the text may hold.
 */
export async function synthesizeSupertonic(rawText: string, lang: PackLang, names: readonly string[] = []): Promise<string | null> {
  const pack = activePack();
  if (!pack?.langs.includes(lang)) return null;
  const proc = packText(rawText, lang, pack.text);
  if (!proc) return null;
  const named = pack.nameEncoder === true && saysName(rawText, names);
  const run = synthChain.then(() => synthesizeCached(pack, proc, named), () => synthesizeCached(pack, proc, named));
  synthChain = run.catch(() => null);
  return run;
}

async function synthesizeCached(pack: VoicePack, proc: string, named: boolean): Promise<string | null> {
  const cDir = cacheDir();
  if (!cDir.exists) cDir.create({ intermediates: true, idempotent: true });
  const cached = new File(cDir, `${pack.id}_${hashText(proc)}_${proc.length}${named ? 'n' : ''}.wav`);
  if (cached.exists && (cached.size ?? 0) > 1024) return cached.uri;

  // Battery guard: below 15% and unplugged, skip live neural synthesis (caller falls back to 0%-CPU pre-rendered clips).
  const bat = await platform.power.battery().catch(() => null);
  if (bat && !bat.charging && bat.level !== null && bat.level <= 15) return null;

  const e = await loadEngine();
  if (e.pack !== pack) return null; // replaced or deleted while this phrase waited
  touchIdle();
  try {
    await cached.write(encodeWav16(await runModel(e, proc, named), e.sampleRate));
  } catch (err) {
    try {
      if (cached.exists) cached.delete();
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
  pruneCache();
  touchIdle();
  return cached.uri;
}

async function runModel(e: LoadedEngine, proc: string, named: boolean): Promise<Float32Array> {
  const { dp, te } = (named && e.names) || e;
  const chars = [...proc];
  const ids = new BigInt64Array(chars.length);
  const maskData = new Float32Array(chars.length).fill(1.0);
  for (let i = 0; i < chars.length; i++) {
    const mapped = e.indexer[chars[i]!.charCodeAt(0)];
    ids[i] = BigInt(typeof mapped === 'number' && mapped >= 0 ? mapped : 0);
  }
  const textIds = new e.ort.Tensor('int64', ids, [1, chars.length]);
  const textMask = new e.ort.Tensor('float32', maskData, [1, 1, chars.length]);

  const dpOut = await dp.run({ text_ids: textIds, style_dp: e.styleDp, text_mask: textMask });
  const dur = Number((dpOut[dp.outputNames[0]!]!.data as Float32Array)[0]) / SPEED;
  const encOut = await te.run({ text_ids: textIds, style_ttl: e.styleTtl, text_mask: textMask });
  const textEmb = encOut[te.outputNames[0]!]!;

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
  return vocOut[e.vo.outputNames[0]!]!.data as Float32Array;
}

/** One file, tried twice; resumes a pack by skipping files that are already right. */
async function fetchPackFile(dir: Directory, baseUrl: string, f: VoicePack['files'][number]): Promise<boolean> {
  const dest = new File(dir, f.name);
  const right = async (): Promise<boolean> => {
    if (!dest.exists || (dest.size ?? 0) < f.minBytes) return false;
    if (f.md5) return dest.md5 === f.md5;
    if (f.name.endsWith('.json')) JSON.parse(await dest.text());
    return true;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (await right()) return true;
    } catch {
      // broken JSON: fetch it again
    }
    if (attempt === 2) break;
    try {
      if (dest.exists) dest.delete();
      await File.downloadFileAsync(`${baseUrl}/${f.name}`, dest, { idempotent: true });
    } catch {
      // checked by the next round
    }
  }
  try {
    if (dest.exists) dest.delete();
  } catch {
    // ignore cleanup error
  }
  return false;
}

/** Downloads the newest pack beside any older one, then removes the older one. Progress 0..1. */
export async function downloadSupertonicVoice(onProgress?: (pct: number) => void, baseUrl = LATEST_VOICE_PACK.url): Promise<boolean> {
  // Never download if this binary does not link the native ONNX Runtime module.
  if (!ortNativeReady()) return false;
  const pack = LATEST_VOICE_PACK;
  const dir = packDir(pack);
  try {
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    for (let i = 0; i < pack.files.length; i++) {
      if (!(await fetchPackFile(dir, baseUrl, pack.files[i]!))) return false;
      onProgress?.((i + 1) / pack.files.length);
    }
    await releaseSupertonic();
    for (const old of VOICE_PACKS) if (old !== pack && packDir(old).exists) packDir(old).delete();
    return true;
  } catch {
    return false;
  } finally {
    packCache = undefined;
  }
}

/** Deletes every installed pack and the phrase cache. */
export async function deleteSupertonicVoice(): Promise<void> {
  packCache = null;
  await releaseSupertonic();
  for (const d of [...VOICE_PACKS.map(packDir), cacheDir()]) {
    try {
      if (d.exists) d.delete();
    } catch {
      // ignore
    }
  }
  packCache = undefined;
}

/** Speed test (dev/voice route only): fresh load, then each line without the cache. Times in ms, audio in s. */
export async function benchSupertonic(lines: readonly { lang: PackLang; text: string }[], report: (r: Record<string, unknown>) => void, providers: string[] | null): Promise<void> {
  const pack = activePack();
  if (!pack) return report({ error: ortNativeReady() ? 'no pack installed' : 'runtime not linked' });
  await releaseSupertonic();
  benchProviders = providers;
  try {
    let t = Date.now();
    const e = await loadEngine();
    report({ what: 'load', pack: pack.id, providers: providers ?? 'app', ms: Date.now() - t });
    for (const l of lines) {
      const proc = packText(l.text, l.lang, pack.text);
      t = Date.now();
      const samples = await runModel(e, proc, l.text.length > 20);
      const ms = Date.now() - t;
      const audio = samples.length / e.sampleRate;
      report({ what: 'phrase', lang: l.lang, chars: l.text.length, ms, audio: Math.round(audio * 100) / 100, rtf: Math.round(ms / audio) / 1000 });
    }
  } catch (err) {
    report({ error: String(err).slice(0, 300) });
  } finally {
    benchProviders = null;
    await releaseSupertonic();
  }
}
