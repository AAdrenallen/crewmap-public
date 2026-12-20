import { create } from 'zustand';
import type { FuelGrade, MergedHazard, Poi, SourceHealth } from '@crewmap/hazards';
import type { FriendPresence, QuipMeta, SharingPolicy, TransportConfig, UserOverride } from '@crewmap/p2p';
import type { AvatarConfig, CarConfig } from '@crewmap/shared/avatar';
import type { Activity, RiskyEvent } from '@crewmap/shared/driving';
import type { FasterOffer, NavRoute, NavSummary, ProgressState, RoadWarnPrefs, RouteCandidate } from '@crewmap/shared/navigation';
import type { Place, ProximityMoment } from '@crewmap/shared/places';
import type { AggSet, Period, SharedStats } from '@crewmap/shared/stats';
import type { EmoteMessage } from '@crewmap/shared/emotes';
import { NO_RIDE_MUTES, type RideMutes } from '@crewmap/shared/rideMutes';
import type { Fix } from '@crewmap/platform';
import type { MapboxKeyTrouble } from '@crewmap/shared/mapboxKey';
import type { SosMutes, SosRecipientPrefs } from '@crewmap/shared/safety';

export interface Profile {
  deviceId: string;
  name: string;
  avatar: AvatarConfig;
  car: CarConfig;
  /** UnifiedPush endpoint for content-free wake pings (shared inside the encrypted doc). */
  wake?: string | null;
  /** Only the fields the owner allowed (F1e), per period. */
  stats?: Partial<Record<Period, SharedStats>>;
  driving?: { drivingIntervalMs?: number };
}

export interface FriendView {
  profile: Profile;
  presence: FriendPresence | null;
  paused: boolean;
  /** Paused only because they share their location during trips or convoys only and aren't on one. */
  offTrip?: boolean;
  /** Routed ETA (s) and distance (m) from me, from Mapbox Matrix. */
  etaS: number | null;
  routeM: number | null;
  isOwner: boolean;
  /** Crews we share with this friend (a friend in two crews is shown once). */
  crews: string[];
  /** A one-time location share (D47) is what shows for this friend until `until` (ms epoch). */
  once?: { until: number };
}

export interface CrewInfo {
  id: string;
  name: string;
  ownerId: string;
  epoch: number;
  memberIds: string[];
  /** Full admin rights (remove members, rename). */
  isAdmin: boolean;
  /** D137: may invite and answer joins (owner, admin or promoted inviter). */
  canInvite: boolean;
  isOwner: boolean;
  /** D137: members (not the owner) who can invite. */
  inviters: string[];
}

export interface IncomingEmote {
  id: string;
  from: string;
  msg: EmoteMessage;
  at: number;
  /** Emotes combined into one celebration (absent = 1). */
  count?: number;
  /** Running combo of live emotes: one growing burst, not a planned multi-burst. */
  live?: boolean;
  /** Local file for custom clips. */
  clipUri?: string;
  /** A custom quip: meta (caption/emoji/creator) and the local image file. */
  quip?: { id: string; meta: QuipMeta; imageUri?: string };
}

export type AppThemeId = 'electric' | 'frost' | 'ember' | 'pine' | 'midnight' | 'festive';
export type MapTheme = 'adaptive' | 'light' | 'dark' | 'custom';
export type MapCustomLevel = 'dawn' | 'golden' | 'dusk' | 'twilight' | 'midnight';
export type MapCustomTone = 'default' | 'faded' | 'monochrome';

export interface Settings {
  ghost: boolean;
  /** D105: on low battery / power-save, replace continuous location with a coarse ping every 12 min. */
  batteryHeartbeat: boolean;
  /** D135: at a home place on Wi-Fi, keep direct links to housemates warm and catch up in bulk. */
  homeWifiBoost: boolean;
  /** D135: with crewmates beside me (same place or car), one phone holds the relay connection for the group. */
  groupHub: boolean;
  retentionDays: number;
  drivingEmoteSound: boolean;
  drivingEmotePopups: boolean;
  /** Crewmates may ring this phone (20 s loud tone) to find it. */
  allowRing: boolean;
  /** D139: crewmates' "Ping crew" alerts this phone (short notification; off = data refresh only). */
  allowCrewPing: boolean;
  /** D142: friend alerts (arrivals, emotes, moments) post silently from quietStart to quietEnd (minutes since midnight). */
  quietHours: boolean;
  quietStart: number;
  quietEnd: number;
  /** D110: walkie-horn pill (hold to talk to the convoy / nearby crew). */
  walkieEnabled: boolean;
  /** D110: play received walkie clips aloud when I am a car's speaker. */
  walkieAutoPlay: boolean;
  moments: boolean;
  friendsNearM: number;
  lang: 'en' | 'fr' | 'ru';
  pcRelayUrl: string;
  transport: TransportConfig;
  hazardAlerts: boolean;
  /** Open-Meteo weather along the navigated route (D95). */
  weatherRoute: boolean;
  /** Ghost rider (D111): replay your personal best on a repeated route. */
  ghostRider: boolean;
  /** Crew pulse home-screen widget (D113, Android). Opt-in. */
  crewPulseWidget: boolean;
  /** Lock-screen arrival chip while friends share an ETA with me (D122). */
  arrivalChip: boolean;
  /** Transient alert bubble over other apps while driving (D85, Android, needs "Display over other apps"). Opt-in. */
  alertBubble: boolean;
  /** Per road-warning type (bumps, tolls, level crossings, curves, limit drops): false turns it off; missing = on. */
  roadWarn: RoadWarnPrefs;
  /** Learned routines: suggest the usual destination and nudge "leave now" (D82). On-device only. */
  routines: boolean;
  /** Spoken output while driving: everything, hazard alerts only, or silent. */
  voice: VoiceMode;
  /** Navigation voice + Mapbox instruction language; null follows the app language. */
  voiceLang: 'en' | 'fr' | 'ru' | null;
  /** Use the bundled Australian Supertonic custom voice for English spoken navigation & alerts (default true). */
  enCustomVoice: boolean;
  /** Read road/place names with a voice of their own language (mixed speakers); off = one speaker per utterance. */
  namesOwnVoice: boolean;
  /** Read chat messages aloud while driving (only with voice 'on'). */
  readChatAloud: boolean;
  /** Hide message text in system notifications. */
  hideChatPreviews: boolean;
  /** Publish own hazard reports to the anonymous public network (D41; off until the user opts in). */
  anonPublish: boolean;
  /** Receive anonymous public hazard reports for the cells along the route (default on). */
  anonReceive: boolean;
  /** Switch to a faster route automatically instead of offering it (D43). */
  autoSwitchFaster: boolean;
  /** Keep "download map along route" packs persistently instead of deleting them when navigation ends (default false = temporary). */
  keepRouteMaps: boolean;
  /** Fuel grade whose price the map pins and fuel search show (D64). */
  fuelGrade: FuelGrade;
  /** Map shows EV chargers instead of gas stations (the "Electric" choice next to the fuel grades). */
  mapEv: boolean;
  /** Car consumption for trip fuel cost (D119), L/100 km; 0 = off. */
  fuelL100: number;
  /** Fuel prices, chargers and traffic cameras on the map. */
  mapPois: boolean;
  /** Floating overlay (Android) or lock-screen notification (iOS) after a handoff to Waze / Google Maps. */
  navOverlay: boolean;
  /** Explore map: unexplored areas drawn as pencil sketch (cells are tracked either way). */
  exploreMap: boolean;
  /** Live 1 km precipitation radar overlay (ECCC GeoMet / NOAA MRMS; GPU raster, 10-min cache, default on). */
  rainRadar: boolean;
  /** Selectable UI colour theme across the app shell (electric, frost, ember, pine, midnight, festive). */
  appTheme?: AppThemeId;
  /** Map lighting: follow local sun (adaptive), always light, always dark, or custom evening mood. */
  mapTheme: MapTheme;
  /** Evening/twilight level when `mapTheme === 'custom'`. */
  mapCustomLevel: MapCustomLevel;
  /** Mapbox Standard colour palette when `mapTheme === 'custom'`. */
  mapCustomTone: MapCustomTone;
  /** Safety check-in (D66): minutes stopped somewhere remote before the phone asks. */
  checkInWaitMin: number;
  /** Crash crew alert (D77): opt-in countdown that sends my SOS. Off by default. */
  crashCrewAlert: boolean;
  /** Silent SOS (D109): no sound, vibration or red banner on the sender's phone while active. */
  silentSos?: boolean;
  /** Who gets my SOS (D77); empty = every crewmate. */
  sosRecipients: SosRecipientPrefs;
  /** Crewmates whose SOS arrives silently (D80), by deviceId. */
  sosMutes: SosMutes;
  /** The one-time "let crew SOS ring through silent mode" prompt was shown (D80). */
  sosDndAsked: boolean;
  /** Dead-zone SMS fallback (D106): opt-in; local only, never shared. */
  smsFallback: boolean;
  emergencyPhone: string;
  /** T4 dashcam pothole detector (opt-in; foreground driving + battery/thermal gated). */
  dashcamEnabled: boolean;
  /** Pause dashcam inference unless plugged into a charger (default on for battery longevity). */
  dashcamChargingOnly: boolean;
}

export type VoiceMode = 'on' | 'alerts' | 'off';

export interface NavSession {
  route: NavRoute;
  /** Route preview choices (first = fastest); the selected one is `route`. */
  candidates: RouteCandidate[];
  destination: { name: string; lat: number; lng: number };
  progress: ProgressState | null;
  active: boolean;
  rerouting: boolean;
  /** "Faster route available, saves N min" (D43); the driving UI renders it, Navigator.acceptFaster/dismissFaster act. */
  faster?: FasterOffer | null;
  /** Brief notice after `autoSwitchFaster` switched routes automatically. */
  autoSwitched?: { savesS: number; at: number } | null;
  /**
   * Destination is a crewmate (D140): with `on`, the route follows them when they move (Navigator + LiveDestination).
   * `moved` is the brief "destination moved" notice (ETA delta, s); `area` = routed to an approximate position.
   */
  live?: { friendId: string; name: string; on: boolean; area: boolean; moved: { at: number; deltaS: number } | null } | null;
}

export type AppFriendAggs = Record<string, { t: number; a: AggSet }>;

export interface AppState {
  ready: boolean;
  onboarded: boolean;
  me: Profile | null;
  /** The crew in focus: the map filter's crew, else the first one. */
  circle: { id: string; name: string; ownerId: string; epoch: number } | null;
  crews: CrewInfo[];
  /** Map filter: one crew id, or null for all crews. */
  crewFilter: string | null;
  /** What this phone reveals to each crew. */
  sharing: Record<string, SharingPolicy>;
  /** Per-friend overrides of the crew policies (D52), by deviceId. */
  shareOverrides: Record<string, UserOverride>;
  /** All-Friends-wide sharing override: beats any crew policy, beaten by individual `shareOverrides`. */
  shareAllFriends: UserOverride | null;
  /** Leaderboard aggregates received from friends (D57); a friend who never sent one is absent. */
  friendAggs: AppFriendAggs;
  /** Every friend across crews (merged); friends is this filtered by crewFilter. */
  allFriends: Record<string, FriendView>;
  friends: Record<string, FriendView>;
  fix: Fix | null;
  activity: Activity;
  driving: boolean;
  /** Opt-in Free-Drive navigation mode (no destination): keeps HUD/lanes/hazards active while driving. */
  freeDrive: boolean;
  tripStartedAt: number | null;
  /** Last finished trip summary (for the calm trip-end card); never synced. */
  lastTripEnd: {
    id: string;
    at: number;
    durationS: number;
    events: number;
    passenger: boolean;
    roughSpot?: { lat: number; lng: number } | null;
  } | null;
  liveEvents: RiskyEvent[];
  limitKph: number | null;
  nav: NavSession | null;
  /** End-of-navigation summary (shared/navigation/summary), set by Navigator.end, cleared by Navigator.dismissSummary. */
  navSummary: NavSummary | null;
  hazards: MergedHazard[];
  hazardHealth: SourceHealth[];
  /** Brief Waze down / back-up toast (D76), cleared by core/wazeNotice after a few seconds. */
  wazeNotice: { kind: 'down' | 'up'; at: number } | null;
  /** Transient parked-car restriction toast (D101), cleared by core/parking after a few seconds. */
  parkWarn: { kind: 'snow' | 'sign'; text: string; at: number } | null;
  /** Fuel stations, chargers, traffic cameras around the view / route (D64), merged across sources. */
  pois: Poi[];
  emotes: IncomingEmote[];
  /** Per friend: emotes older than a day, summarised silently (never blasted). */
  emoteDigest: Record<string, { count: number; latestAt: number }>;
  /** 'Mute {name}' / 'Mute all' for emotes, until the ride ends (shared/rideMutes). */
  rideMutes: RideMutes;
  /** Unread chat messages per thread (friend deviceId or `crew:<id>`). */
  chatUnread: Record<string, number>;
  /** Bumped when any thread changes (chat screen reloads). */
  chatRev: number;
  /** Thread on screen right now (no notification, auto-read). */
  chatOpen: string | null;
  moments: ProximityMoment[];
  places: Place[];
  settings: Settings;
  online: boolean;
  mapboxKeyTrouble: MapboxKeyTrouble | null;
  customMapboxKey: boolean;
  mapboxTokenRev: number;
  set: (p: Partial<AppState>) => void;
  patchSettings: (p: Partial<Settings>) => void;
  patchFriend: (id: string, p: Partial<FriendView>) => void;
}

export const useApp = create<AppState>((set) => ({
  ready: false,
  onboarded: false,
  me: null,
  circle: null,
  crews: [],
  crewFilter: null,
  sharing: {},
  shareOverrides: {},
  shareAllFriends: null,
  friendAggs: {},
  allFriends: {},
  friends: {},
  fix: null,
  activity: 'unknown',
  driving: false,
  freeDrive: false,
  tripStartedAt: null,
  lastTripEnd: null,
  liveEvents: [],
  limitKph: null,
  nav: null,
  navSummary: null,
  hazards: [],
  hazardHealth: [],
  wazeNotice: null,
  parkWarn: null,
  pois: [],
  emotes: [],
  emoteDigest: {},
  rideMutes: NO_RIDE_MUTES,
  chatUnread: {},
  chatRev: 0,
  chatOpen: null,
  moments: [],
  places: [],
  settings: {
    ghost: false,
    batteryHeartbeat: true,
    homeWifiBoost: true,
    groupHub: true,
    retentionDays: 30,
    drivingEmoteSound: true,
    drivingEmotePopups: true,
    allowRing: true,
    allowCrewPing: true,
    quietHours: false,
    quietStart: 22 * 60,
    quietEnd: 7 * 60,
    walkieEnabled: true,
    walkieAutoPlay: true,
    moments: true,
    friendsNearM: 500,
    lang: 'en',
    pcRelayUrl: '',
    transport: { presence: 'p2p', emotes: 'p2p', arrivals: 'p2p', sync: 'p2p', chores: 'p2p', wake: 'p2p' },
    hazardAlerts: true,
    weatherRoute: true,
    ghostRider: true,
    crewPulseWidget: false,
    arrivalChip: true,
    alertBubble: false,
    roadWarn: {},
    routines: true,
    voice: 'on',
    voiceLang: null,
    enCustomVoice: true,
    namesOwnVoice: false,
    readChatAloud: false,
    hideChatPreviews: false,
    anonPublish: false,
    anonReceive: true,
    autoSwitchFaster: false,
    keepRouteMaps: false,
    fuelGrade: 'regular',
    mapEv: false,
    fuelL100: 0,
    mapPois: true,
    navOverlay: true,
    exploreMap: false,
    rainRadar: false,
    appTheme: 'electric',
    mapTheme: 'adaptive',
    mapCustomLevel: 'dusk',
    mapCustomTone: 'default',
    checkInWaitMin: 5,
    crashCrewAlert: false,
    silentSos: false,
    sosRecipients: {},
    sosMutes: {},
    sosDndAsked: false,
    smsFallback: false,
    emergencyPhone: '',
    dashcamEnabled: false,
    dashcamChargingOnly: true,
  },
  online: true,
  mapboxKeyTrouble: null,
  customMapboxKey: false,
  mapboxTokenRev: 0,
  set: (p) => set(p),
  patchSettings: (p) => set((s) => ({ settings: { ...s.settings, ...p } })),
  patchFriend: (id, p) =>
    set((s) => {
      const f = s.friends[id];
      if (!f) return {};
      return { friends: { ...s.friends, [id]: { ...f, ...p } } };
    }),
}));
