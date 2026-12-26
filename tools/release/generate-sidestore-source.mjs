#!/usr/bin/env node
// Generates a valid AltStore / SideStore JSON v2 app source feed from a built .ipa file.
// Usage:
//   node tools/release/generate-sidestore-source.mjs \
//     --ipa CrewMap-iOS.ipa --version 1.0.0 --build 1 --bundle-id app.crewmap.preview \
//     --download-url https://.../CrewMap-iOS.ipa --source-url https://.../sidestore.json \
//     --icon-url https://.../icon.png [--existing live-sidestore.json] --out sidestore.json
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function buildSideStoreSource(opts) {
  const {
    version,
    buildVersion,
    bundleIdentifier,
    downloadURL,
    sourceURL,
    iconURL,
    size,
    date = new Date().toISOString(),
    sha256,
    localizedDescription = 'Private P2P E2E-encrypted friends map, driving stats, convoy walkie-horn & 3D trip postcards.',
    versionDescription = `Build ${buildVersion} (${version})`,
  } = opts;

  return {
    name: 'CrewMap Private',
    subtitle: 'Private P2P Friends Map & Navigation',
    description: 'Private SideStore source for CrewMap iOS releases.',
    iconURL,
    headerURL: iconURL,
    website: 'https://aadrenallen.github.io/crewmap-public/join',
    tintColor: '#4F5FFC',
    featuredApps: [bundleIdentifier],
    sourceURL,
    apps: [
      {
        name: bundleIdentifier.endsWith('.preview') ? 'CrewMap Preview' : 'CrewMap',
        bundleIdentifier,
        developerName: 'CrewMap',
        subtitle: 'Private P2P crew map, nav & walkie',
        localizedDescription,
        iconURL,
        tintColor: '#4F5FFC',
        category: 'navigation',
        versions: [
          {
            version,
            buildVersion: String(buildVersion),
            date,
            localizedDescription: versionDescription,
            downloadURL,
            size,
            minOSVersion: '16.4',
            ...(sha256 ? { sha256 } : {}),
          },
        ],
        appPermissions: {
          entitlements: [],
          privacy: {
            NSLocationWhenInUseUsageDescription: 'Share live location with your circle and provide turn-by-turn navigation.',
            NSLocationAlwaysAndWhenInUseUsageDescription: 'Detect drives and keep background location updates accurate with minimal battery draw.',
            NSMotionUsageDescription: 'Detect driving starts, stops, and road bumps locally.',
            NSMicrophoneUsageDescription: 'Record short voice emotes and convoy walkie-horn clips.',
            NSCameraUsageDescription: 'Scan a friend QR invite code to join a circle.',
            NSPhotoLibraryAddUsageDescription: 'Save trip and outing recap cards to your photos.',
            NSLocalNetworkUsageDescription: 'Connect directly to nearby crewmates on the same Wi-Fi.',
            NSAppleMusicUsageDescription: 'Browse and control Apple Music playback while driving.',
          },
        },
      },
    ],
  };
}

/**
 * The same feed also carries other apps (Govori ships its entry from its own repo's workflow). Keep every app in the
 * feed that is live now except the one being rebuilt, so a CrewMap build never drops them.
 */
export function keepOtherApps(source, existing) {
  const others = (Array.isArray(existing?.apps) ? existing.apps : []).filter(
    (a) => a?.bundleIdentifier && !source.apps.some((mine) => mine.bundleIdentifier === a.bundleIdentifier),
  );
  return others.length ? { ...source, apps: [...source.apps, ...others] } : source;
}

function arg(name, fallback = '') {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const ipa = arg('ipa');
  const out = arg('out', 'sidestore.json');
  const version = arg('version', '1.0.0');
  const buildVersion = arg('build', '1');
  const bundleIdentifier = arg('bundle-id', 'app.crewmap.preview');
  const downloadURL = arg('download-url');
  const sourceURL = arg('source-url');
  const iconURL = arg('icon-url', 'https://raw.githubusercontent.com/AAdrenallen/crewmap-public/main/apps/mobile/assets/icon.png');
  const shaFile = arg('sha256-file');

  if (!ipa || !downloadURL || !sourceURL) {
    console.error('usage: generate-sidestore-source.mjs --ipa <file> --download-url <url> --source-url <url> [--out sidestore.json]');
    process.exit(2);
  }
  const size = statSync(ipa).size;
  const sha256 = shaFile ? readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0] : undefined;
  let json = buildSideStoreSource({ version, buildVersion, bundleIdentifier, downloadURL, sourceURL, iconURL, size, sha256 });
  const existingFile = arg('existing');
  if (existingFile && existsSync(existingFile)) {
    try {
      json = keepOtherApps(json, JSON.parse(readFileSync(existingFile, 'utf8')));
    } catch {
      console.warn(`${existingFile} is not valid JSON: writing the CrewMap-only feed`);
    }
  }
  writeFileSync(out, `${JSON.stringify(json, null, 2)}\n`);
  console.log(`sidestore source written: ${out} (${size} bytes, ${bundleIdentifier} v${version}+${buildVersion})`);
}
