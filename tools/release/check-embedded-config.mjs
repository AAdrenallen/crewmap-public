#!/usr/bin/env node
// Fails when a built app embeds the wrong Expo config: an empty Mapbox token (grey map) or another variant's identity.
// Expo regenerates this file during the native build (Gradle / xcodebuild), not at prebuild, so it must be checked on
// the built artefact.
//
//   node tools/release/check-embedded-config.mjs <app.config | .apk | .ipa | .app dir> [--variant preview|release|dev]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--'));
const vi = args.indexOf('--variant');
const variant = vi >= 0 ? args[vi + 1] : 'preview';
if (!target || !existsSync(target)) {
  console.error('check-embedded-config: give an app.config, .apk, .ipa or .app path');
  process.exit(2);
}

function findInDir(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      const r = findInDir(p);
      if (r) return r;
    } else if (e === 'app.config' && dir.endsWith('EXConstants.bundle')) return p;
  }
  return null;
}

function load() {
  if (statSync(target).isDirectory()) {
    const f = findInDir(target);
    if (!f) throw new Error(`no EXConstants.bundle/app.config under ${target}`);
    return readFileSync(f, 'utf8');
  }
  if (/\.apk$/i.test(target)) return execFileSync('unzip', ['-p', target, 'assets/app.config'], { encoding: 'utf8' });
  if (/\.ipa$/i.test(target)) {
    const list = execFileSync('unzip', ['-Z1', target], { encoding: 'utf8' }).split(/\r?\n/);
    const entry = list.find((l) => /EXConstants\.bundle\/app\.config$/.test(l));
    if (!entry) throw new Error('no EXConstants.bundle/app.config in the IPA');
    return execFileSync('unzip', ['-p', target, entry], { encoding: 'utf8' });
  }
  return readFileSync(target, 'utf8');
}

const cfg = JSON.parse(load());
const want = {
  preview: { name: 'CrewMap Preview', id: 'app.crewmap.preview', scheme: 'crewmap' },
  release: { name: 'CrewMap', id: 'app.crewmap', scheme: 'crewmap' },
  dev: { name: 'CrewMap', id: 'app.crewmap', scheme: ['crewmapdev', 'crewmap'] },
}[variant];
if (!want) {
  console.error(`check-embedded-config: unknown variant ${variant}`);
  process.exit(2);
}
const problems = [];
const token = cfg.extra?.mapboxPublicToken ?? '';
if (!/^pk\.[A-Za-z0-9._-]{20,}$/.test(token)) problems.push('mapboxPublicToken is empty or not a public pk. token (the map renders grey)');
if (cfg.name !== want.name) problems.push(`name is "${cfg.name}", want "${want.name}"`);
if (cfg.android?.package !== want.id) problems.push(`android.package is "${cfg.android?.package}", want "${want.id}"`);
if (cfg.ios?.bundleIdentifier !== want.id) problems.push(`ios.bundleIdentifier is "${cfg.ios?.bundleIdentifier}", want "${want.id}"`);
if (JSON.stringify(cfg.scheme) !== JSON.stringify(want.scheme)) problems.push(`scheme is ${JSON.stringify(cfg.scheme)}, want ${JSON.stringify(want.scheme)}`);
if (problems.length) {
  console.error(`check-embedded-config: ${target} (${variant}) FAIL\n  - ${problems.join('\n  - ')}`);
  console.error('  Set APP_VARIANT and MAPBOX_PUBLIC_TOKEN for the native build step too, not only for prebuild.');
  process.exit(1);
}
console.log(`check-embedded-config: ok (${variant}, token present, ${want.id}, version ${cfg.version})`);
