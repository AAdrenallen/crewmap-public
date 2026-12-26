import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSideStoreSource, keepOtherApps } from '../release/generate-sidestore-source.mjs';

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
  assert.equal(src.apps[0].versions[0].minOSVersion, '16.4');
  assert.equal(src.apps[0].versions[0].size, 48_000_000);
  assert.ok(src.apps[0].appPermissions.privacy.NSLocationAlwaysAndWhenInUseUsageDescription);
});

test('keepOtherApps keeps other apps in the live feed and never changes the CrewMap entry', () => {
  const mine = buildSideStoreSource({
    version: '1.0.1', buildVersion: '43', bundleIdentifier: 'app.crewmap.preview', downloadURL: 'https://x/c.ipa',
    sourceURL: 'https://x/s.json', iconURL: 'https://x/i.png', size: 1, date: '2026-12-25T00:00:00Z',
  });
  const live = {
    ...mine,
    apps: [{ bundleIdentifier: 'app.crewmap.preview', name: 'old CrewMap' }, { bundleIdentifier: 'app.govori', name: 'Govori' }],
  };
  const out = keepOtherApps(mine, live);
  assert.deepEqual(out.apps.map((a) => a.bundleIdentifier), ['app.crewmap.preview', 'app.govori']);
  assert.equal(out.apps[0].versions[0].buildVersion, '43');
  assert.equal(out.apps[1].name, 'Govori');
  assert.deepEqual(keepOtherApps(mine, null), mine);
});
