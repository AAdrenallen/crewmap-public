// Self-tests for the Maestro watchdog classifier (tools/device/maestro-watchdog.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyKeyguard, classifyLine, classifyTop, isAppProcessLine } from '../device/maestro-watchdog.mjs';

test('fatal log lines classify by kind', () => {
  const k = (l) => classifyLine(l)?.kind ?? null;
  assert.equal(k('E AndroidRuntime( 123): FATAL EXCEPTION: main'), 'crash');
  assert.equal(k('E ReactNativeJS( 9): Invariant Violation: "main" has not been registered'), 'crash');
  assert.equal(k('E ReactNativeJS( 9): Render Error: x is undefined'), 'crash');
  assert.equal(k('E unknown:ReactNative( 9): Unable to load script.'), 'bundle');
  assert.equal(k('W DevServerHelper( 9): Could not connect to development server.'), 'bundle');
  assert.equal(k('dev.mobile.maestro.DeviceServerDied'), 'maestro');
});

test('network and Mapbox noise is never fatal', () => {
  assert.equal(classifyLine('E Mapbox  ( 9): tile request failed: SocketTimeoutException'), null);
  assert.equal(classifyLine('E ReactNativeJS( 9): TypeError: Network request failed'), null);
  assert.equal(classifyLine('I ActivityManager( 1): Start proc app.crewmap'), null);
});

test('foreground activity classification', () => {
  const app = 'app.crewmap';
  assert.equal(classifyTop('topResumedActivity=ActivityRecord{1 u0 app.crewmap/.MainActivity t5}', app), null);
  assert.equal(
    classifyTop('topResumedActivity=ActivityRecord{1 u0 net.oneplus.launcher/.Launcher t1}', app)?.kind,
    'launcher',
  );
  assert.equal(
    classifyTop('topResumedActivity=ActivityRecord{1 u0 app.crewmap/expo.modules.devlauncher.launcher.DevLauncherActivity t5}', app)?.kind,
    'bundle',
  );
  assert.equal(classifyTop('topResumedActivity=ActivityRecord{1 u0 com.android.settings/.Settings t9}', app), null);
});

test('lock screen classification', () => {
  assert.equal(classifyKeyguard('    mShowingDream=false mDreamingLockscreen=false\n    isKeyguardShowing=false'), null);
  assert.equal(classifyKeyguard('    isKeyguardShowing=true')?.kind, 'locked');
  assert.equal(classifyKeyguard('    mShowingDream=false mDreamingLockscreen=true')?.kind, 'locked');
  assert.equal(classifyKeyguard(null), null);
});

test('AndroidRuntime Process line filters out third-party app crashes', () => {
  assert.equal(isAppProcessLine('E AndroidRuntime(123): Process: app.crewmap, PID: 123', 'app.crewmap'), true);
  assert.equal(isAppProcessLine('E AndroidRuntime(123): Process: app.crewmap:sync, PID: 123', 'app.crewmap'), true);
  assert.equal(isAppProcessLine('E AndroidRuntime(26512): Process: screen.dimmer.pixelfilter, PID: 26512', 'app.crewmap'), false);
});
