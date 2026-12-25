import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepPicks, sweepStaleParts, sweepTemp, type CacheDir, type CacheFile } from './tempCache';

const NOW = Date.UTC(2026, 11, 24);
let root = '';

/** A real folder behind the same shape as expo-file-system's Directory / File. */
const dir = (p: string): CacheDir => ({
  name: basename(p),
  exists: true,
  list: () => readdirSync(p, { withFileTypes: true }).map((e) => (e.isDirectory() ? dir(join(p, e.name)) : file(join(p, e.name)))),
});
const file = (p: string): CacheFile => ({ name: basename(p), modificationTime: statSync(p).mtimeMs, delete: () => rmSync(p) });
const put = (rel: string, ageH: number) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), 'x');
  const at = (NOW - ageH * 3600_000) / 1000;
  utimesSync(join(root, rel), at, at);
};
const left = () => (readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name)).sort();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cm-cache-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('sweepTemp', () => {
  it('removes day-old shots, recordings, snapshots and walkie clips', () => {
    for (const f of ['Camera/b.jpg', 'Audio/c.m4a', 'ExpoAudio/recording-1.m4a', 'GLView/d.png', 'memory-photos/e.jpg', 'walkie-1.m4a', 'emote-1.m4a', 'crewmap-recap-1.png']) put(f, 30);
    expect(sweepTemp(dir(root), NOW)).toBe(8);
    expect(left()).toEqual([]);
  });

  it('keeps fresh temp files unless the account is wiped', () => {
    put('Camera/b.jpg', 1);
    put('walkie-1.m4a', 1);
    expect(sweepTemp(dir(root), NOW)).toBe(0);
    expect(sweepTemp(dir(root), NOW, true)).toBe(2);
  });

  it('leaves picks alone while one may be in use: iOS keeps the date of the original', () => {
    put('DocumentPicker/just-picked.cmb', 900);
    expect(sweepTemp(dir(root), NOW)).toBe(0);
    expect(sweepTemp(dir(root), NOW, true)).toBe(1);
  });

  it('clears old picks, and only picks, at launch', () => {
    expect(sweepPicks(dir(root), NOW)).toBe(0);
    put('DocumentPicker/old.jpg', 30);
    put('DocumentPicker/new.jpg', 1);
    put('Camera/b.jpg', 30);
    expect(sweepPicks(dir(root), NOW)).toBe(1);
    expect(left()).toHaveLength(2);
  });

  it("never touches another library's cache or unknown files", () => {
    put('image_manager_disk_cache/x.0', 900);
    put('mapbox/tiles.db', 900);
    put('nowplaying-1.jpg', 900);
    expect(sweepTemp(dir(root), NOW, true)).toBe(0);
    expect(left()).toHaveLength(3);
  });
});

describe('sweepStaleParts', () => {
  const a = 'a'.repeat(32);
  const b = 'b'.repeat(32);

  it('removes only 3D parts of earlier app versions, however old the current ones are', () => {
    put(`ExponentAsset-${a}.glb`, 900);
    put(`ExponentAsset-${b}.glb`, 1);
    put(`ExponentAsset-${b}.ttf`, 900);
    expect(sweepStaleParts(dir(root), () => new Set([a]))).toBe(1);
    expect(left()).toEqual([`ExponentAsset-${a}.glb`, `ExponentAsset-${b}.ttf`]);
  });

  it('keeps everything when the kit list is empty, and does not build it without copies', () => {
    expect(sweepStaleParts(dir(root), () => { throw new Error('not needed'); })).toBe(0);
    put(`ExponentAsset-${a}.glb`, 900);
    expect(sweepStaleParts(dir(root), () => new Set())).toBe(0);
  });
});
