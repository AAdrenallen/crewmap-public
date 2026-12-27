import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ExpoConfig } from 'expo/config';

/** Load the repo-root .env (git-ignored). Only public values are embedded in the app. */
function loadEnv(): Record<string, string> {
  const file = resolve(__dirname, '../../.env');
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = { ...loadEnv(), ...process.env } as Record<string, string | undefined>;
/** `APP_VARIANT=preview` builds a side-by-side install (own package + name) so testers keep the dev build's data. */
const preview = env.APP_VARIANT === 'preview';
/**
 * Dev client = no APP_VARIANT (`APP_VARIANT=release` for a store-style app.crewmap release). It registers its own scheme
 * `crewmapdev` so dev deep links (`crewmapdev://dev/...`, Maestro) never hit the preview install's `crewmap` scheme.
 * Invites (`crewmap://join#…`) still reach every variant through the join intent filter.
 */
const dev = !preview && env.APP_VARIANT !== 'release';
/**
 * Free Personal Team sideloading (SideStore) rejects provisioning profiles containing entitlements that require a
 * paid Apple Developer account (`time-sensitive`, APNs). Opt in via `IOS_PAID_SIGNING=1` for paid-account builds.
 */
const paidIos = env.IOS_PAID_SIGNING === '1';
const androidVersionCode = env.ANDROID_VERSION_CODE ? Math.max(1, Number.parseInt(env.ANDROID_VERSION_CODE, 10) || 1) : 1;

const LOCATION_WHY =
  'CrewMap shares your location with your circle, detects drives and gives turn-by-turn directions, including when the app is in the background.';

const config: ExpoConfig = {
  name: preview ? 'CrewMap Preview' : 'CrewMap',
  slug: 'crewmap',
  scheme: dev ? ['crewmapdev', 'crewmap'] : 'crewmap',
  version: env.IOS_BUILD_NUMBER ? `1.0.${env.IOS_BUILD_NUMBER}` : env.ANDROID_VERSION_CODE ? `1.0.${androidVersionCode}` : '1.0.0',
  orientation: 'default',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  android: {
    package: preview ? 'app.crewmap.preview' : 'app.crewmap',
    versionCode: androidVersionCode,
    adaptiveIcon: {
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
      backgroundColor: '#4F5FFC',
    },
    predictiveBackGestureEnabled: false,
    permissions: [
      'ACCESS_FINE_LOCATION',
      'ACCESS_COARSE_LOCATION',
      'ACCESS_BACKGROUND_LOCATION',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_LOCATION',
      'ACTIVITY_RECOGNITION',
      'POST_NOTIFICATIONS',
      'RECEIVE_BOOT_COMPLETED',
      'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
      'WAKE_LOCK',
      // SOS channel may bypass Do Not Disturb once the receiver grants access (D77, asked receiver-side per D80).
      'ACCESS_NOTIFICATION_POLICY',
      'RECORD_AUDIO',
      'CAMERA',
      'VIBRATE',
      'ACCESS_NETWORK_STATE',
      'ACCESS_WIFI_STATE',
    ],
    blockedPermissions: ['android.permission.READ_PHONE_STATE'],
    intentFilters: [
      {
        action: 'VIEW',
        data: [{ scheme: 'crewmap', host: 'join' }],
        category: ['BROWSABLE', 'DEFAULT'],
      },
      // The shared https invite (site/join). Not autoVerify: a Pages project site cannot host the root
      // /.well-known/assetlinks.json, so the page's intent:// button is the main way in (docs/DECISIONS.md D50).
      {
        action: 'VIEW',
        data: [{ scheme: 'https', host: 'aadrenallen.github.io', pathPrefix: '/crewmap-public/join' }],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  },
  ios: {
    bundleIdentifier: preview ? 'app.crewmap.preview' : 'app.crewmap',
    buildNumber: env.IOS_BUILD_NUMBER || '1',
    supportsTablet: false,
    infoPlist: {
      NSLocationWhenInUseUsageDescription: LOCATION_WHY,
      NSLocationAlwaysAndWhenInUseUsageDescription: LOCATION_WHY,
      NSMotionUsageDescription: 'CrewMap uses motion data to detect when you start and stop driving.',
      NSMicrophoneUsageDescription: 'Record short audio emotes for your friends.',
      NSCameraUsageDescription: 'Scan a friend’s QR code to join their crew and take photos for your trip memories.',
      NSPhotoLibraryAddUsageDescription: 'Save and share CrewMap trip memories and 3D postcards.',
      // D147: iOS asks before an app touches the LAN (home Wi-Fi warm links, D135) or the Apple Music library.
      NSLocalNetworkUsageDescription: 'CrewMap connects to friends’ phones on the same Wi-Fi directly.',
      NSAppleMusicUsageDescription: 'CrewMap plays the songs your crew queues in Apple Music.',
      LSApplicationQueriesSchemes: ['maps', 'waze', 'comgooglemaps', 'spotify', 'music', 'youtubemusic', 'deezer', 'amazonmusic', 'tidal', 'soundcloud', 'pandora'],
      // The refresh identifier is registered by patches/expo-background-task (D129): it must be listed, or iOS aborts at launch.
      BGTaskSchedulerPermittedIdentifiers: ['com.expo.modules.backgroundtask.processing', 'com.expo.modules.backgroundtask.refresh'],
      UIBackgroundModes: ['location', 'fetch', 'processing', ...(paidIos ? ['remote-notification'] : []), 'audio'],
      ITSAppUsesNonExemptEncryption: true,
    },
    ...(paidIos
      ? {
          entitlements: {
            'com.apple.developer.usernotifications.time-sensitive': true,
          },
        }
      : {}),
  },
  plugins: [
    'expo-router',
    // Dev menu: no onboarding, not opened at launch (manifest meta-data: takes effect after the next prebuild + native
    // build; until then tools/dev-relaunch.sh sets the same prefs via launch-URL params). Shake has no option.
    ['expo-dev-client', { skipOnboarding: true, showMenuAtLaunch: false }],
    ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 200, backgroundColor: '#0E1424' }],
    [
      'expo-build-properties',
      {
        android: {
          minSdkVersion: 26,
          // Phone builds ship arm64-v8a only (saves ~76 MB of unused x86_64 emulator native libs); set INCLUDE_X86=1 for x86_64 emulators.
          buildArchs: env.INCLUDE_X86 === '1' ? ['arm64-v8a', 'x86_64'] : ['arm64-v8a'],
          // R8: keep JNI-bound WebRTC classes; Dav1d decoder natives are optional in this WebRTC build.
          extraProguardRules: [
            '-keep class org.webrtc.** { *; }',
            '-dontwarn org.webrtc.Dav1dDecoder$Natives',
            '-keep class app.crewmap.platform.** { *; }',
            '-keep class org.unifiedpush.** { *; }',
            // WorkManager's Room DB is created reflectively (no-arg ctor); R8 stripped it -> crash at startup in release.
            '-keep class * extends androidx.room.RoomDatabase { <init>(); }',
            '-keep class androidx.work.impl.** { *; }',
            // expo-gl's JNI looks up GLContext.flush() by name (EXGLJniApi.cpp GetMethodID); R8 inlined it away ->
            // NoSuchMethodError on the first GL context = crash at the first avatar bake (onboarding) in release.
            '-keep class expo.modules.gl.** { *; }',
            // ONNX Runtime JNI bindings for on-device Supertonic TTS.
            '-keep class ai.onnxruntime.** { *; }',
          ].join('\n'),
        },
      },
    ],
    [
      'expo-location',
      {
        locationAlwaysAndWhenInUsePermission: LOCATION_WHY,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
        isIosBackgroundLocationEnabled: true,
      },
    ],
    ['expo-notifications', { color: '#5B6CFF' }],
    ['expo-camera', { cameraPermission: 'Scan a friend’s QR code to join their crew and take photos for your trip memories.', recordAudioAndroid: false }],
    ['expo-audio', { microphonePermission: 'Record short audio emotes for your friends.' }],
    'expo-sqlite',
    'expo-secure-store',
    'expo-font',
    'expo-asset',
    './plugins/withOrtGradle9Fix',
    'onnxruntime-react-native',
    '@rnmapbox/maps',
    ['@config-plugins/react-native-webrtc', { cameraPermission: false, microphonePermission: false }],
    'react-native-libsodium',
    './plugins/withReleaseSigning',
    './plugins/withGradleMemory',
    './plugins/withCmakeDir',
    './plugins/withExternalNav',
    './plugins/withExtraTrust',
    './plugins/withLibsodiumIosFix',
    './plugins/withMapboxToken',
    './plugins/withOkHttpPing',
  ],
  experiments: { typedRoutes: false },
  extra: {
    mapboxPublicToken: env.MAPBOX_PUBLIC_TOKEN ?? '',
    // Paid Waze fallback is off unless both a key and a monthly cap > 0 are set (docs/DECISIONS.md D11).
    wazePaidKey: Number(env.WAZE_PAID_MONTHLY_CAP_USD ?? 0) > 0 ? (env.WAZE_PAID_API_KEY ?? '') : '',
    wazePaidCapUsd: Number(env.WAZE_PAID_MONTHLY_CAP_USD ?? 0),
    // Open Charge Map (D64): free key from .env; empty = adapter off.
    ocmKey: env.OCM_API_KEY ?? '',
    router: {},
  },
};

export default config;
