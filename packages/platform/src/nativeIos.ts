import { requireOptionalNativeModule, type EventSubscription } from 'expo';

/** Optional handle on `ios/CrewmapPlatformModule.swift` (null on older IPA binaries or in tests). */
export interface CrewmapPlatformIosNative {
  activityPermission(): 'granted' | 'denied' | 'undetermined';
  requestActivityPermission(): Promise<'granted' | 'denied' | 'undetermined'>;
  startActivityUpdates(intervalMs: number): Promise<boolean>;
  stopActivityUpdates(): Promise<boolean>;
  getLastActivity(): { activity: string; confidence: number; t: number } | null;
  getScreenState(): { interactive: boolean; locked: boolean };
  photoCompress(uri: string, maxEdge: number, maxBytes: number): Promise<{ uri: string; width: number; height: number; bytes: number } | null>;
  imuSource?(): 'accel' | null;
  imuStart?(hz: number): boolean;
  imuStop?(): void;
  addListener(event: 'onActivity', cb: (e: { activity: string; confidence: number; t: number }) => void): EventSubscription;
  addListener(event: 'onScreen', cb: (e: { kind: 'screenOn' | 'screenOff' | 'unlocked'; t: number }) => void): EventSubscription;
  addListener(event: 'onImu', cb: (e: { t: number[]; m: number[]; src: string }) => void): EventSubscription;
}

export const nativeIos = requireOptionalNativeModule<CrewmapPlatformIosNative>('CrewmapPlatform');
