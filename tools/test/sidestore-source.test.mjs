import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSideStoreSource } from '../release/generate-sidestore-source.mjs';

test('buildSideStoreSource emits valid SideStore v2 metadata', () => {
  const src = buildSideStoreSource({
    version: '1.0.0',
    buildVersion: '42',
    bundleIdentifier: 'app.crewmap.preview',
    downloadURL: 'https://github.com/AAdrenallen/crewmap-public/releases/download/ios-preview/CrewMap-iOS.ipa',
    sourceURL: 'https://github.com/AAdrenallen/crewmap-public/releases/download/ios-preview/sidestore.json',
    iconURL: 'https://raw.githubusercontent.com/AAdrenallen/crewmap-public/main/apps/mobile/assets/icon.png',
    size: 48_000_000,
    date: '2026-12-05T21:50:00Z',
  });
  assert.equal(src.apps.length, 1);
  assert.equal(src.apps[0].bundleIdentifier, 'app.crewmap.preview');
  assert.equal(src.apps[0].versions[0].buildVersion, '42');
  assert.equal(src.apps[0].versions[0].minOSVersion, '16.0');
  assert.equal(src.apps[0].versions[0].size, 48_000_000);
  assert.ok(src.apps[0].appPermissions.privacy.NSLocationAlwaysAndWhenInUseUsageDescription);
});
