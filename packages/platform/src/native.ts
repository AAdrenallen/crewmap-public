import { requireNativeModule, type EventSubscription } from 'expo';
import type { NativeNetEvent } from './nativeCaps';

/** Typed handle on the Kotlin module in android/src/main/java/app/crewmap/platform/CrewmapPlatformModule.kt. */
export interface CrewmapPlatformNative {
  startActivityUpdates(intervalMs: number): Promise<boolean>;
  stopActivityUpdates(): Promise<boolean>;
  getLastActivity(): { activity: string; confidence: number; t: number } | null;
  getScreenState(): { interactive: boolean; locked: boolean };
  setKeepScreenOn?(on: boolean): void;
  isIgnoringBatteryOptimizations(): boolean;
  requestIgnoreBatteryOptimizations(): boolean;
  openAppBatterySettings(): boolean;
  deviceInfo(): { manufacturer: string; brand: string; model: string; sdk: number; release: string };
  getPushEndpoint(): string | null;
  getPushDistributors(): string[];
  registerPush(): Promise<boolean>;
  unregisterPush(): void;
  setSharingEnabled(on: boolean): void;
  externalNavAvailable(): string[];
  externalNavLaunch(app: string, url: string): boolean;
  overlayCanDraw(): boolean;
  overlayRequestPermission(): boolean;
  overlayShow(): boolean;
  overlayHide(): void;
  overlayUpdate(json: string): void;
  navStatusHasAccess(): boolean;
  navStatusRequestAccess(): boolean;
  ttsSpeak(segments: { lang: string; text: string }[]): Promise<boolean>;
  ttsIsSpeaking(): boolean;
  ttsVoiceStatus(lang: string): Promise<'ok' | 'missing'>;
  ttsInstallVoice(): boolean;
  ttsVoiceName(lang: string): Promise<string | null>;
  ttsVoices(): Promise<{ name: string; locale: string; quality: number; network: boolean }[]>;
  soundPlay?(uri: string, volume: number, rate: number, duckUnderVoice: boolean): Promise<boolean>;
  mediaHasAccess(): boolean;
  mediaInstalled(): { pkg: string; label: string }[];
  mediaPreferred(): string | null;
  mediaSetPreferred(pkg: string | null): void;
  mediaStart(): void;
  mediaStop(): void;
  mediaCurrent(): NativeNowPlaying | null;
  mediaControl(action: string): boolean;
  mediaBrowse?(pkg: string | null, parentId: string | null): Promise<NativeMediaBrowseItem[]>;
  mediaPlayItem?(pkg: string | null, kind: string, id: string): boolean;
  /** Plays a song by search (D92): 'session' | 'intent' | 'none'. Missing on dev clients built before D92. */
  mediaPlaySearch?(pkg: string | null, query: string, title: string | null, artist: string | null): string;
  mediaOpenSplit(pkg: string | null): Promise<string>;
  /** D80; optional so a JS bundle on an older binary falls back instead of throwing. */
  sosCanFullScreen?(): boolean;
  sosRequestFullScreen?(): boolean;
  sosHasDndAccess?(): boolean;
  sosRequestDndAccess?(): boolean;
  sosShow?(json: string): boolean;
  sosCancel?(key: string): void;
  /** D85 alert bubble; optional so a JS bundle on an older binary skips it instead of throwing. */
  bubbleShow?(json: string): boolean;
  bubbleHide?(): void;
  /** D113 crew pulse widget; optional so a JS bundle on an older binary skips it. */
  pulseWidgetSet?(json: string): boolean;
  pulseWidgetClear?(label: string): void;
  /** D108; optional so a JS bundle on a binary built before D108 keeps expo-sensors / expo-network. */
  imuSource?(): 'linear' | 'accel' | null;
  imuStart?(hz: number): boolean;
  imuStop?(): void;
  /** Connected Wi-Fi name, in-process only (hashed at once, never stored or sent); null without Wi-Fi or permission. */
  wifiSsid?(): Promise<string | null>;
  netStart?(): boolean;
  netStop?(): void;
  netCurrent?(): NativeNetEvent;
  photoCompress(uri: string, maxEdge: number, maxBytes: number): Promise<{ uri: string; width: number; height: number; bytes: number } | null>;
  photoShare(uri: string, mime: string, title: string): Promise<boolean>;
  addListener(event: 'onMedia', cb: (e: ({ none: true } & Partial<NativeNowPlaying>) | ({ none: false } & NativeNowPlaying)) => void): EventSubscription;
  addListener(event: 'onActivity', cb: (e: { activity: string; confidence: number; t: number }) => void): EventSubscription;
  addListener(event: 'onScreen', cb: (e: { kind: 'screenOn' | 'screenOff' | 'unlocked'; t: number }) => void): EventSubscription;
  addListener(event: 'onPushEndpoint', cb: (e: { endpoint: string | null }) => void): EventSubscription;
  addListener(
    event: 'onExternalNavRaw',
    cb: (e: { app: string; title: string | null; text: string | null; subText: string | null; bigText: string | null; t: number }) => void,
  ): EventSubscription;
  addListener(event: 'onExternalNavEnded', cb: (e: { app: string; t: number }) => void): EventSubscription;
  addListener(event: 'onPushMessage', cb: (e: { t: number }) => void): EventSubscription;
  addListener(event: 'onAlertBubble', cb: (e: { key: string; reason: string }) => void): EventSubscription;
  addListener(event: 'onNavOverlayHidden', cb: (e?: { dismissed?: boolean }) => void): EventSubscription;
  addListener(event: 'onImu', cb: (e: { t: number[]; m: number[]; src: string }) => void): EventSubscription;
  addListener(event: 'onNetwork', cb: (e: NativeNetEvent) => void): EventSubscription;
}

export interface NativeNowPlaying {
  pkg: string;
  app: string | null;
  title: string | null;
  artist: string | null;
  art: string | null;
  playing: boolean;
  canPrev: boolean;
  canNext: boolean;
  canNextPlaylist: boolean;
  /** Track length (ms) from the session metadata; absent on dev clients built before D92. */
  duration?: number | null;
}

export interface NativeMediaBrowseItem {
  id: string;
  title: string;
  subtitle: string | null;
  art: string | null;
  kind: string;
  browsable: boolean;
}

export const native = requireNativeModule<CrewmapPlatformNative>('CrewmapPlatform');
