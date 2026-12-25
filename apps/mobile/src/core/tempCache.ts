/**
 * D160: what may be removed from the cache directory. Pure over a small directory interface (expo-file-system's `Directory`
 * and `File` fit it), so it is tested against real folders. Allowlist only: Mapbox, expo-image and others keep live
 * caches next to our temp files.
 */
export interface CacheFile {
  name: string;
  modificationTime: number | null;
  delete(): void;
}
export interface CacheDir {
  name: string;
  exists: boolean;
  list(): (CacheFile | CacheDir)[];
}

const DAY_MS = 86_400_000;

/** Temp files we write straight into the cache directory. */
const TEMP_FILES = [/^(emote|quip|walkie)-.*\.m4a$/, /^crewmap-recap-.*\.png$/, /^crewmap-backup-.*\.cmb$/];
/**
 * Folders that only ever hold one-shot files: gallery picks (expo-document-picker), camera shots (expo-camera), voice
 * recordings (expo-audio: `Audio` on Android, `ExpoAudio` on iOS), sprite snapshots (expo-gl) and compressed photos
 * (PhotoTools.kt; iOS writes those to `tmp`, which the system empties). Whoever asked for the file reads it at once;
 * what is left there was orphaned by a kill or an error.
 */
const TEMP_DIRS = new Set(['DocumentPicker', 'Camera', 'Audio', 'ExpoAudio', 'GLView', 'memory-photos']);

const PICKS = 'DocumentPicker';

const isDir = (e: CacheFile | CacheDir): e is CacheDir => 'list' in e;

function remove(f: CacheFile): number {
  try {
    f.delete();
    return 1;
  } catch {
    return 0;
  }
}

/**
 * Deletes temp files older than a day (`all`: of any age); returns how many went. Gallery and file picks are left to
 * `sweepPicks`: iOS copies them with the date of the original, so one picked a second ago can look years old.
 */
export function sweepTemp(cache: CacheDir, now: number, all = false): number {
  if (!cache.exists) return 0;
  const old = (f: CacheFile) => all || (f.modificationTime !== null && f.modificationTime < now - DAY_MS);
  let n = 0;
  for (const e of cache.list()) {
    if (isDir(e)) {
      if (TEMP_DIRS.has(e.name) && (all || e.name !== PICKS)) for (const f of e.list()) if (!isDir(f) && old(f)) n += remove(f);
    } else if (TEMP_FILES.some((r) => r.test(e.name)) && old(e)) n += remove(e);
  }
  return n;
}

/** Old gallery and file picks. Only safe before the app can be used, when no pick is in use. */
export function sweepPicks(cache: CacheDir, now: number): number {
  if (!cache.exists) return 0;
  const picks = cache.list().filter(isDir).find((d) => d.name === PICKS);
  return (picks?.list() ?? []).reduce((n, f) => (!isDir(f) && f.modificationTime !== null && f.modificationTime < now - DAY_MS ? n + remove(f) : n), 0);
}

/**
 * expo-asset copies each 3D part it opens to `ExponentAsset-<md5>.glb` and never removes it, so every app update that
 * changes the kit leaves the previous copies behind (up to 32 MB each time). Deletes the copies whose hash is not in
 * this build. `current` is only asked for when there is a copy to judge.
 */
export function sweepStaleParts(cache: CacheDir, current: () => Set<string>): number {
  if (!cache.exists) return 0;
  const copies = cache.list().flatMap((e) => {
    const hash = isDir(e) ? null : /^ExponentAsset-([0-9a-f]{32})\.glb$/.exec(e.name)?.[1];
    return hash ? [{ f: e as CacheFile, hash }] : [];
  });
  if (copies.length === 0) return 0;
  const keep = current();
  // An empty set means the kit list could not be read: keep everything.
  if (keep.size === 0) return 0;
  return copies.reduce((n, c) => (keep.has(c.hash) ? n : n + remove(c.f)), 0);
}
