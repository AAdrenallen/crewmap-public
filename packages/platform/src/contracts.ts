import type { ExternalNavUpdate } from '@crewmap/shared/navigation/externalNavParse';
/**
 * Platform interfaces. Shared code talks only to these; implementations live in `src/<capability>/android.ts`, and each
 * capability folder has `ios/CONTRACT.md` describing the iOS native API and its limits (docs/IOS-PORT.md).
 */
import type { Activity } from '@crewmap/shared/driving';
import type { DirectLinks, Sodium } from '@crewmap/p2p';
import type { NativeCaps } from './nativeCaps';

export type PermissionState = 'granted' | 'denied' | 'undetermined';

// --- Location + background service -------------------------------------------------------------------------------

export interface Fix {
  t: number;
  lat: number;
  lng: number;
  accuracy: number;
  speed: number | null;
  heading: number | null;
  altitude: number | null;
}

/** Adaptive sampling profiles (docs/BATTERY.md). */
export type SamplingProfile = 'navigating' | 'driving' | 'walking' | 'still';

export interface HeadingReading {
  t: number;
  deg: number;
  /** True north (else magnetic). */
  isTrue: boolean;
}

export interface LocationService {
  foregroundPermission(): Promise<PermissionState>;
  requestForeground(): Promise<PermissionState>;
  backgroundPermission(): Promise<PermissionState>;
  requestBackground(): Promise<PermissionState>;
  /** One fix. `coarse` (D105): Balanced accuracy and a `timeoutMs` budget (battery heartbeat), null on timeout. */
  current(opts?: { coarse?: boolean; timeoutMs?: number }): Promise<Fix | null>;
  /** Starts/updates the background location service (Android: location-type foreground service + notification). */
  startBackground(profile: SamplingProfile, notification: { title: string; body: string }): Promise<void>;
  stopBackground(): Promise<void>;
  /** The OS's cached position if it is younger than `maxAgeMs`: free (no GNSS, no network scan), null when too old. */
  lastKnown(maxAgeMs: number): Promise<Fix | null>;
  /**
   * Re-applies the running request even when its options are unchanged. iOS: resumes updates CoreLocation paused
   * automatically (it never resumes them itself). Android: FLP never pauses, so nothing to do.
   */
  resume(profile: SamplingProfile): Promise<void>;
  /** Location services (the system switch) are on: a still phone is only vouched for while they are. */
  servicesEnabled(): Promise<boolean>;
  isBackgroundRunning(): Promise<boolean>;
  /** OS location request starts/stops in the last `windowMs` (diagnostics: a restart loop flicks the status-bar icon). */
  requestChurn(windowMs?: number): { starts: number; stops: number };
  /** Fixes from the background task and foreground watch, batched. */
  onFixes(cb: (fixes: Fix[]) => void): () => void;
  /**
   * Device compass while subscribed (start only when needed: it keeps the magnetometer on). Degrees clockwise from
   * true north when the OS knows it, else magnetic; unreliable readings are dropped. Returns the unsubscribe.
   */
  watchHeading(cb: (r: HeadingReading) => void): () => void;
}

// --- Motion / activity -------------------------------------------------------------------------------------------

export interface ActivityReading {
  t: number;
  activity: Activity;
  confidence: number;
}

export interface MotionService {
  permission(): Promise<PermissionState>;
  request(): Promise<PermissionState>;
  startActivity(intervalMs: number): Promise<void>;
  stopActivity(): Promise<void>;
  lastActivity(): ActivityReading | null;
  onActivity(cb: (a: ActivityReading) => void): () => void;
  /**
   * Linear acceleration magnitude (gravity removed), m/s², at `hz`. D108 binaries use native batched
   * TYPE_LINEAR_ACCELERATION (accelerometer minus low-pass gravity as fallback); older ones expo-sensors DeviceMotion.
   */
  startImu(hz: number, cb: (t: number, magnitude: number) => void): () => void;
  /** Steps counted from now (hardware pedometer); used for walk distance like the health apps do. */
  startSteps(): StepCounter;
}

export interface StepCounter {
  read(): number | null;
  stop(): void;
}

// --- Geofencing --------------------------------------------------------------------------------------------------

export interface GeofenceRegion {
  id: string;
  lat: number;
  lng: number;
  radiusM: number;
}

export interface GeofenceService {
  set(regions: GeofenceRegion[]): Promise<void>;
  clear(): Promise<void>;
  onEvent(cb: (e: { id: string; kind: 'enter' | 'exit'; t: number }) => void): () => void;
}

// --- Secure key storage ------------------------------------------------------------------------------------------

export interface SecureKeyStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

// --- Background networking / wake-ups -----------------------------------------------------------------------------

export interface WakeChannel {
  /** Ask the push distributor for an endpoint; resolves false when no distributor is installed. */
  register(): Promise<boolean>;
  unregister(): void;
  endpoint(): string | null;
  distributors(): string[];
  onEndpoint(cb: (endpoint: string | null) => void): () => void;
  onPing(cb: () => void): () => void;
  /** Persisted flag so sharing restarts after reboot. */
  setSharingEnabled(on: boolean): void;
  /** Register the headless sync handler (runs after a push when the app isn't running, and periodically). */
  registerHeadlessSync(handler: (reason: string) => Promise<void>): void;
}

export type SpeechLang = 'en' | 'fr' | 'ru';

// --- Audio ducking + speech ---------------------------------------------------------------------------------------

export interface AudioService {
  /** Speak a navigation/alert instruction; other app audio is ducked while speaking. */
  speak(text: string, lang: SpeechLang): Promise<void>;
  /**
   * Speak same-language segments back-to-back (queued, no gaps, never cutting each other off), each with its own
   * voice; other app audio is ducked for the whole sequence. Resolves when the last segment ends.
   */
  speakSegments(segments: readonly { text: string; lang: SpeechLang }[]): Promise<void>;
  /** Whether an offline system voice exists for `lang` ('missing' → offer installVoice). */
  voiceStatus(lang: SpeechLang): Promise<'ok' | 'missing'>;
  /** Open the system TTS voice-data install screen. */
  installVoice(): Promise<boolean>;
  /** Name of the specific system voice used for `lang` (Canadian locale preferred), or null. */
  voiceName(lang: SpeechLang): Promise<string | null>;
  /** Installed en/fr/ru voices (dev diagnostics). */
  voices(): Promise<{ name: string; locale: string; quality: number; network: boolean }[]>;
  isSpeaking(): boolean;
  /** Play a short clip (emote). When `duckUnderVoice`, it plays quietly and never interrupts speech. */
  /** `rate` (0.5-2) changes speed and pitch together (no pitch correction), for escalating layers. */
  /** `once`: a one-off file (walkie clip, D110): skips the SoundPool cache (keyed by path) and resolves when playback ends. */
  /** `duckOthers`: ducks other apps' audio and keeps background playback active, for spoken navigation clips (T9). */
  playClip(
    uri: string,
    opts: { duckUnderVoice: boolean; duckOthers?: boolean; volume?: number; rate?: number; once?: boolean },
  ): Promise<void>;
  /** Record up to `maxMs`; resolves with a file URI. */
  /** Records up to maxMs; `onStart` fires the moment the microphone is really recording (the UI countdown starts there). */
  record(maxMs: number, onStart?: () => void): Promise<{ uri: string; durationMs: number; bytes: number }>;
  stopRecording(): Promise<void>;
  micPermission(): Promise<PermissionState>;
  requestMic(): Promise<PermissionState>;
}

// --- Haptics --------------------------------------------------------------------------------------------------------

export type HapticKind = 'tap' | 'select' | 'success' | 'warning' | 'bounce';

export interface HapticsService {
  play(kind: HapticKind): void;
}

// --- Power / OEM guidance -------------------------------------------------------------------------------------------

export interface DeviceInfo {
  manufacturer: string;
  brand: string;
  model: string;
  sdk: number;
  release: string;
}

export interface PowerService {
  isIgnoringBatteryOptimizations(): boolean;
  requestIgnoreBatteryOptimizations(): boolean;
  openOemBatterySettings(): boolean;
  device(): DeviceInfo;
  battery(): Promise<{ level: number | null; charging: boolean }>;
  onBattery(cb: (b: { level: number | null; charging: boolean }) => void): () => void;
  network(): Promise<{ online: boolean; wifi: boolean }>;
  /** OS battery-saver mode on (D105 ghost heartbeat). */
  powerSave?(): Promise<boolean>;
  /**
   * Connectivity changes (D106 outbox flushes on offline → online). D108 binaries use the OS default-network callback
   * (online = validated internet; transport and signal when the OS reports them), older ones expo-network.
   */
  onNetwork(cb: (n: NetworkChange) => void): () => void;
}

export interface NetworkChange {
  online: boolean;
  transport?: string;
  validated?: boolean;
  /** dBm-like strength of the default network, null when not reported. */
  signal?: number | null;
}

/**
 * D105/D108: the connected Wi-Fi network as a salted keyed-BLAKE2b tag, to match a local place without GPS. The raw
 * name stays inside the platform adapter: never returned, stored, logged or sent. Uses the location permission the
 * app already holds; never prompts.
 */
export interface WifiService {
  available(): Promise<boolean>;
  /** Hex tag of the current Wi-Fi name under `salt`, or null (not on Wi-Fi, no permission, old binary). */
  currentSsidHash(salt: Uint8Array): Promise<string | null>;
}

// --- Screen state (phone-handling signal) ------------------------------------------------------------------------------

export interface ScreenService {
  current(): { interactive: boolean; locked: boolean };
  onChange(cb: (e: { kind: 'screenOn' | 'screenOff' | 'unlocked'; t: number }) => void): () => void;
  setKeepAwake(on: boolean): void;
}

// --- Deferred: health data + Bluetooth LE (contracts only) -------------------------------------------------------------

export interface HealthSession {
  kind: 'walk' | 'run' | 'cycle' | 'drive';
  start: number;
  end: number;
  distanceM: number;
  steps?: number;
  source: string;
}

/** Deferred (Section F5): Health Connect / HealthKit import. Merge plan in docs/DECISIONS.md D15. */
export interface HealthDataService {
  available(): Promise<boolean>;
  requestRead(): Promise<PermissionState>;
  sessions(since: number, until: number): Promise<HealthSession[]>;
}

/** Deferred (Section 2A): Bluetooth LE transport for nearby peers without internet. */
export interface BleTransport {
  available(): Promise<boolean>;
  advertise(serviceTag: Uint8Array): Promise<void>;
  scan(onPeer: (peerTag: Uint8Array, rssi: number) => void): Promise<() => void>;
  send(peerTag: Uint8Array, bytes: Uint8Array): Promise<boolean>;
  onMessage(cb: (peerTag: Uint8Array, bytes: Uint8Array) => void): () => void;
}

// --- Notification permission ----------------------------------------------------------------------------------------------

export interface NotificationPermission {
  permission(): Promise<PermissionState>;
  request(): Promise<PermissionState>;
}

// --- External navigation handoff (Waze / Google Maps) --------------------------------------------------------------

export type ExternalNavApp = 'waze' | 'gmaps' | 'amaps';

export interface ExternalNavService {
  /** Installed navigation apps we can hand a destination to. */
  available(): Promise<ExternalNavApp[]>;
  /** Opens the app in turn-by-turn mode; `via` shapes the route where the app supports waypoints (Google only). */
  launch(app: ExternalNavApp, dest: { lat: number; lng: number }, via?: { lat: number; lng: number }[]): Promise<boolean>;
}

// --- Floating overlay over other apps ----------------------------------------------------------------------------

export interface NavOverlaySnapshot {
  friends: { name: string; color: string; etaMin: number | null }[];
  lastEmote?: { from: string; label: string };
  speedKmh: number;
  score: number | null;
  /** Bubble initials and colour (the user's avatar). */
  me: { initials: string; color: string };
  /** Read from the Waze / Google Maps navigation notification (externalNavStatus). */
  nav?: { remainingMin: number | null; arrival: string | null; nextInstruction: string | null };
}

export interface NavOverlayService {
  /** "Display over other apps" granted. */
  canDraw(): boolean;
  /** Opens the system permission screen; the result shows up in `canDraw()` when the app resumes. */
  requestPermission(): boolean;
  show(): boolean;
  hide(): void;
  update(snapshot: NavOverlaySnapshot): void;
  /** Fired when the user dismisses the native overlay or it fails to attach. */
  onHide?(cb: (dismissed?: boolean) => void): () => void;
}

// --- Crewmate SOS alert (D80) ---------------------------------------------------------------------------------------

/** One crewmate's SOS as the receiver sees it. Every label is already translated by the caller. */
export interface SosAlertSpec {
  /** Sender deviceId: one alert per sender, replaced on repeat, removed by `cancel`. */
  key: string;
  title: string;
  /** Distance line ("2.4 km"), empty when unknown. */
  body: string;
  routeLabel: string;
  dismissLabel: string;
  muteLabel: string;
  /** App deep links (scheme-correct, built by the caller): route to the sender, mute choices. */
  routeUrl: string;
  muteUrl: string;
  /** Epoch ms after which the alarm removes itself (sender gone silent), even if no JS runs then. */
  expiresAt: number;
}

export interface SosAlertService {
  /** Native alarm alert available in this build (false on an older binary: the caller falls back to a notification). */
  available(): boolean;
  /** The OS lets the app show full-screen intents (Android 14+ needs a user grant; older: always). */
  canFullScreen(): boolean;
  /** Opens the system screen for the full-screen grant; false when there is none. */
  requestFullScreen(): boolean;
  /** "Do Not Disturb access" granted, so the alarm channel rings through silent mode. */
  hasDndAccess(): boolean;
  requestDndAccess(): boolean;
  /** Posts the alarm notification (full screen when allowed, else heads-up). False if it could not be posted. */
  show(a: SosAlertSpec): boolean;
  /** Removes the alert for this sender and closes its screen. */
  cancel(key: string): void;
}

// --- Transient alert bubble over other apps (D85) -------------------------------------------------------------------

/** One transient alert drawn over Waze / Google Maps. Text is already translated by the caller. */
export interface AlertBubbleSpec {
  /** Coalescing key; a show with the key on screen updates it in place and restarts its timer. */
  key: string;
  kind: 'sos' | 'hazard' | 'approach' | 'message' | 'emote';
  title: string;
  body?: string;
  /** Accent colour (#RRGGBB). */
  color: string;
  /** Shown as "×N" when above 1. */
  count: number;
  /** The bubble removes itself after this long (clamped to 2–15 s natively), even if no JS runs then. */
  durationMs: number;
  /** App deep link opened on tap; omitted opens the app. */
  url?: string;
}

export type AlertBubbleEnd = 'timeout' | 'tap' | 'failed';

export interface AlertBubbleService {
  /** Native bubble in this build (false on an older binary or iOS). */
  available(): boolean;
  /** "Display over other apps" granted. */
  canDraw(): boolean;
  /** Opens the system permission screen; the result shows up in `canDraw()` when the app resumes. */
  requestPermission(): boolean;
  /** Shows or updates the bubble (one at a time, snapped to a screen edge). False when it cannot be drawn. */
  show(spec: AlertBubbleSpec): boolean;
  /** Removes the bubble without an end event. */
  hide(): void;
  /** The bubble for `key` left the screen on its own: timed out, tapped (the app was opened) or could not be drawn. */
  onEnd(cb: (key: string, reason: AlertBubbleEnd) => void): () => void;
}

// --- Crew pulse home-screen widget (D113) --------------------------------------------------------------------------

export interface PulseWidgetService {
  /** Native widget in this build (false on an older binary or iOS). */
  available(): boolean;
  /** Stores the widget JSON (< 1 KB: names and status words, no coordinates) and redraws placed widgets. */
  set(json: string): boolean;
  /** Drops the stored data; placed widgets show the neutral `label` ("Open CrewMap"). */
  clear(label: string): void;
}

// --- Waze / Google Maps navigation status (Notification Access) -------------------------------------------------

export interface ExternalNavStatusService {
  /** Notification Access granted to CrewMap. */
  hasAccess(): boolean;
  /** Opens the system Notification Access screen; the result shows up in `hasAccess()` when the app resumes. */
  requestAccess(): boolean;
  /** Parsed updates from the ongoing navigation notification of Waze / Google Maps only. */
  onUpdate(cb: (u: ExternalNavUpdate) => void): () => void;
  /** The navigation notification went away (guidance ended or the app closed). */
  onEnded(cb: (e: { app: ExternalNavApp; t: number }) => void): () => void;
}

// --- Now playing + music app split screen ---------------------------------------------------------------------

export interface MediaApp {
  pkg: string;
  label: string;
}

/** The active media session of another app. Stays on this device: never logged, stored or sent (privacy rule). */
export interface NowPlaying {
  pkg: string;
  app: string | null;
  title: string | null;
  artist: string | null;
  /** Local file:// (app cache) or https cover URI. */
  art: string | null;
  playing: boolean;
  canPrev: boolean;
  canNext: boolean;
  /** The app exposes a playlist/radio/mix custom action. */
  canNextPlaylist: boolean;
  /** Track length when the app reports it (null = unknown). */
  durationMs: number | null;
}

/** How a play-by-search request went: the running session took it, the app was started with the search intent, or nothing could play it. */
export type MediaSearchResult = 'session' | 'intent' | 'none';

export type MediaAction = 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'nextPlaylist';

/** 'split' = opened beside CrewMap; 'app' = opened full screen (overlay bubble shown if permitted); 'none' = nothing to open. */
export type MediaOpenResult = 'split' | 'app' | 'none';

export interface MediaBrowseItem {
  id: string;
  title: string;
  subtitle: string | null;
  art: string | null;
  kind: 'queue' | 'media' | 'folder' | 'search';
  browsable: boolean;
  /** D148: song count when the source knows it (iOS library playlists). */
  count?: number;
}

export interface MediaService {
  /** Reading sessions needs Notification Access (the same grant as externalNavStatus). */
  hasAccess(): boolean;
  /** Installed music / podcast players. */
  installed(): MediaApp[];
  /** Optional listener notified when async player detection finishes (iOS). */
  onAppsChange?(cb: (apps: MediaApp[]) => void): () => void;
  /** User's pick; null = follow the most recently active session. */
  preferred(): string | null;
  setPreferred(pkg: string | null): void;
  current(): NowPlaying | null;
  /** Fires on every track / play-state change; read `current()` for the initial state. */
  onChange(cb: (np: NowPlaying | null) => void): () => void;
  /** False when the session is gone or the action isn't exposed: open the app instead. */
  control(action: MediaAction): boolean;
  /** Browse playlists / folders (MediaBrowserService) and active queue items for `pkg`. Rejects (BrowseError) when they could not be read. */
  browse(pkg?: string | null, parentId?: string | null): Promise<MediaBrowseItem[]>;
  /** Play a browsed item (`queue` id, `media` id, or `search` playlist query) or open the player (`open`). */
  playItem(pkg: string | null, kind: 'queue' | 'media' | 'search' | 'open', id: string): boolean;
  /** Opens `pkg` (default: preferred → active session → first installed) beside CrewMap in multi-window. */
  openSplit(pkg?: string): Promise<MediaOpenResult>;
  /**
   * Plays a song by search in `pkg` (default: preferred → active session → first installed): the running session's
   * play-from-search when it supports it, else `MEDIA_PLAY_FROM_SEARCH` with title/artist extras (D92).
   */
  playSearch(song: { query: string; title: string; artist: string }, pkg?: string | null): MediaSearchResult;
  /**
   * D148: plays an exact song link / URI (`spotify:track:…`, `https://music.apple.com/…/song/…`) in `pkg`: Android
   * hands it to the running session (`playFromUri`) or opens it in that app; iOS opens it (foreground only).
   */
  playUri?(pkg: string | null, uri: string): Promise<MediaSearchResult>;
  /** D148: iOS Apple Music through `MPMusicPlayerController.systemMusicPlayer` (Swift module); absent = not in this binary. */
  appleMusic?: AppleMusicPlayer | null;
}

/** D148: the iOS Music app as a player CrewMap can drive (no MusicKit entitlement; `NSAppleMusicUsageDescription`). */
export interface AppleMusicPlayer {
  /** Media library permission; 'granted' is needed for every call below. */
  auth(): 'granted' | 'denied' | 'undetermined';
  requestAuth(): Promise<'granted' | 'denied' | 'undetermined'>;
  /** Plays one catalog song: `now` replaces what plays; `next` inserts it after the current item (the playlist resumes). */
  playStoreId(id: string, mode: 'now' | 'next'): Promise<boolean>;
  /** Library playlists (title, song count, artwork as a local file). */
  playlists(): Promise<{ id: string; title: string; count: number; art: string | null }[]>;
  playPlaylist(id: string): Promise<boolean>;
}

// --- Trip memory photos (D68) --------------------------------------------------------------------------------------

export interface CompressedPhoto {
  /** file:// JPEG in the app cache. */
  uri: string;
  width: number;
  height: number;
  bytes: number;
}

export interface PhotoService {
  /** Re-encodes an image (file:// or content://) to a JPEG with its longest edge ≤ maxEdge and ≤ maxBytes; EXIF rotation applied, metadata dropped. Null = unreadable. */
  compress(uri: string, maxEdge: number, maxBytes: number): Promise<CompressedPhoto | null>;
  /** Saves a local image to the gallery (Pictures/CrewMap) and opens the share sheet for it. */
  share(uri: string, mime: 'image/png' | 'image/jpeg', title: string): Promise<boolean>;
}

export interface Platform {
  os: 'android' | 'ios';
  location: LocationService;
  motion: MotionService;
  geofence: GeofenceService;
  keys: SecureKeyStore;
  wake: WakeChannel;
  audio: AudioService;
  haptics: HapticsService;
  power: PowerService;
  wifi?: WifiService;
  screen: ScreenService;
  notifications: NotificationPermission;
  externalNav: ExternalNavService;
  navOverlay: NavOverlayService;
  sosAlert: SosAlertService;
  alertBubble: AlertBubbleService;
  pulseWidget: PulseWidgetService;
  externalNavStatus: ExternalNavStatusService;
  media: MediaService;
  photos: PhotoService;
  /** D108 optional native capabilities this binary has (Diagnostics). */
  caps?(): NativeCaps;
  /** libsodium implementation (JSI). */
  sodium: Sodium;
  /** WebRTC data-channel links for the router. */
  createDirectLinks(selfDeviceId: string): DirectLinks;
}

export type { ExternalNavUpdate } from '@crewmap/shared/navigation/externalNavParse';
