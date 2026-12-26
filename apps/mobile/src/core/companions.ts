import { DeadReckonGate } from '@crewmap/shared/motion';
import { Alert } from 'react-native';
import { create } from 'zustand';
import {
  crewOfThread,
  fromUtf8,
  livePresenceFor,
  openJson,
  parseRouteShare,
  peerSupports,
  type Capability,
  type ChatAttachment,
  type DeviceIdentity,
  type Incoming,
  type Kind,
  type Presence,
} from '@crewmap/p2p';
import {
  adoptDest,
  allArrived,
  applyOp,
  atDestination,
  changeDest,
  groupSummary,
  markArrived,
  BatteryWatch,
  CompanionCues,
  consumeOnce,
  etaShareDue,
  heard,
  inviteOp,
  liveTargets,
  livePeriodMs,
  LocateLimiter,
  newSession,
  NearWatch,
  SlipWatch,
  nearCrewmate,
  parseEtaShare,
  parseOp,
  regroupPoint,
  relation,
  routeRef,
  sessionFromInvite,
  thinRoute,
  tick,
  type DriveAlongOp,
  type DriveAlongSession,
  type EtaShare,
  type GroupDest,
  type GroupSummary,
  type Relation,
  applyConvoy,
  CONVOY,
  DRIVE_ALONG,
  ConvoyCallouts,
  convoyCrew,
  convoyLeader,
  convoyOp,
  convoyOrderMap,
  ConvoyTracker,
  SPOT_HAZARD_COOLDOWN_MS,
  SPOT_HAZARD_TTL_MS,
  shouldAnnounceSpotHazard,
  type SpotHazard,
  type SpotHazardKind,
  followLine,
  gapLabel,
  lightsBetween,
  neighbours,
  regroupAudience,
  RegroupWatch,
  FallBehindWatch,
  PickupWatcher,
  type ConvoyStanding,
  type GapLabel,
} from '@crewmap/shared/companions';
import type { LatLng } from '@crewmap/shared/geo';
import { currentRouteQuery, excludeList, type NavRoute } from '@crewmap/shared/navigation';
import { lang, t, tIn, type Lang } from '@crewmap/shared/i18n';
import { formatClock, formatDistance } from '@crewmap/shared/units';
import { decodeRouteLine, encodeRouteLine, lineLengthM, nextStillSince, planCardTargets, REROUTE_PUSH_MS, reroutePushDue } from '@crewmap/shared/navigation';
import { isConvoyMuted, loadConvoyPrefs, useConvoyPrefs } from './convoyPrefs';
import { isCopilotPassenger } from './copilotGate';
import { directionsQuery } from './mapbox';
import { getRouteOptions } from './nav';
import { DRIVE_UX } from '../ui/drive/driveUx';
import type { Crews } from './crews';
import { isMuted } from './friendPrefs';
import * as db from './db';
import { etaTargetsFor, forgetEtaTarget, rememberEtaTarget, type EtaTargetMap } from '@crewmap/shared/insight';
import { say, voiceLang } from './nav';
import { notifyMode } from '../ui/drive/driveUx';
import { friendContextNow } from './friendContext';
import { notify } from './notify';
import { bubbleAlert } from './alertBubble';
import { attachPassenger, type ConvoyTopology } from '@crewmap/shared/convoy';
import { driverOf, resetConvoyTopo, useConvoyTopo } from './convoyTopo';
import { useApp } from './store';

/** A pending invite from someone else (accept / decline / ignore = let it lapse). */
export interface DriveAlongInvite {
  from: string;
  op: Extract<DriveAlongOp, { op: 'invite' }>;
  at: number;
}

export interface CompanionRoute {
  line: LatLng[];
  dest: string;
  eta: number | null;
}

/** Low-rate state: session, invites, shared routes, regroup point, live ETA shares. */
interface DriveAlongState {
  session: DriveAlongSession | null;
  invites: DriveAlongInvite[];
  routes: Record<string, CompanionRoute>;
  regroup: { name: string; lat: number; lng: number } | null;
  /** Live ETA shares received, per friend. */
  etaIn: Record<string, EtaShare>;
  /** Friends I am sharing my live ETA with. */
  etaOut: string[];
  /** Group drive: who arrived and when, shown once everyone is in or the drive ended. */
  summary: GroupSummary | null;
  /** Start of the session the summary is about (3D postcard window, D112). */
  summaryFrom: number | null;
  /** Convoy (D65): order number per member (1 = front), changes only when the order does (map badges read it). */
  convoyOrder: Record<string, number>;
  /** Convoy regroup alert for the non-interactive banner. */
  convoyAlert: { id: string; text: string; at: number } | null;
  /** Leader whose route I adopted or dismissed (the follow prompt is not offered again for them). */
  followDone: string | null;
  /** Follow a drive (D93): planned lines received with live ETA shares, per friend. */
  followLines: Record<string, FollowLine>;
  /** The friend whose drive I follow on the map (null = none). */
  following: string | null;
  /** D133 Pickup "I'm outside": calm approach banner within 600 m; auto-sends once within 150 m. */
  pickup: { id: string; name: string; distanceM: number; sent: boolean } | null;
}

export interface FollowLine {
  sid: string;
  rr: number;
  line: LatLng[];
  lenM: number;
  reroutedAt: number | null;
  end?: EtaShare['end'];
}

export const useDriveAlong = create<DriveAlongState>(() => ({
  convoyOrder: {},
  convoyAlert: null,
  followDone: null,
  followLines: {},
  following: null,
  pickup: null,
  summary: null,
  summaryFrom: null,
  session: null,
  invites: [],
  routes: {},
  regroup: null,
  etaIn: {},
  etaOut: [],
}));

export interface LiveCompanion {
  lat: number;
  lng: number;
  spd: number | null;
  hdg: number | null;
  /** Their own navigation ETA (ms epoch) when they share one. */
  eta: number | null;
  t: number;
  receivedAt: number;
  rel: Relation | null;
}

/** Convoy view (D65): standings along the leader's line and each member's gap relative to me. */
export interface ConvoyView {
  leader: string;
  rows: ConvoyStanding[];
  /** Signed gap to me (> 0 ahead): metres and seconds along the route, signals between us when known. */
  rel: Record<string, { m: number; s: number; lights: number | null }>;
}

/** High-rate state (1–2 s): read by the companion strip and edge blips only, never by the map tree (D28). */
export const useCompanionLive = create<{ live: Record<string, LiveCompanion>; convoy: ConvoyView | null }>(() => ({ live: {}, convoy: null }));

/** Short gap text: "2 lights", "3 min", "1.0 km". */
export function gapText(l: GapLabel, lang: Lang): string {
  if (l.kind === 'lights') return tIn(lang, l.n === 1 ? 'cv.light1' : 'cv.lightsN', { n: l.n });
  if (l.kind === 'min') return tIn(lang, 'cv.minN', { n: l.n });
  return formatDistance(l.n, lang);
}

export type DriveAlongAvailability = 'ok' | 'old' | 'policy' | 'offline';

const RELATION_EVERY_MS = 2000;
const ROUTE_EVERY_MS = 60_000;
const TICK_MS = 5000;

/**
 * Friend companion features (D31): drive-along sessions with live presence among participants only, shared route
 * lines + regroup point + voice cues; "ask for location"; live ETA shares; friend battery-low alerts; one-shot arrival
 * alerts. Every outgoing message goes through `Crews.companionSend`, i.e. the carrying crew's policy, sealed to one
 * recipient.
 */
export class Companions {
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastLiveAt = 0;
  private readonly liveGate = new DeadReckonGate(DRIVE_ALONG.live);
  private lastRelAt = 0;
  private lastRouteAt = 0;
  private lastRouteId: string | null = null;
  private parkedSince: number | null = null;
  private readonly cues = new Map<string, CompanionCues>();
  private readonly battery = new Map<string, BatteryWatch>();
  private readonly locate = new LocateLimiter();
  private readonly etaSent = new Map<string, { eta: number; at: number }>();
  private etaSid = '';
  private etaTargetChain: Promise<void> = Promise.resolve();
  /** "Let them know when I'm close" (D81): the crewmate I armed for this trip, with the threshold watch. */
  private near: { friendId: string; sid: string; watch: NearWatch; slip: SlipWatch | null } | null = null;
  private offeredFor: string | null = null;
  private readonly tracker = new ConvoyTracker();
  private readonly callouts = new Map<string, ConvoyCallouts>();
  /** Convoy spot hazards (D100) waiting to be announced, and the ones already announced. */
  private readonly spots = new Map<string, SpotHazard>();
  private readonly spotSeen = new Set<string>();
  private lastSpotSentAt = 0;
  private readonly regroupWatch = new Map<string, RegroupWatch>();
  private readonly fallWatch = new Map<string, FallBehindWatch>();
  private readonly fallAlertAt = new Map<string, number>();
  private readonly pickupWatch = new PickupWatcher();
  private pendingSay: { text: string; names: string[]; kind: 'guidance' | 'alert'; at: number } | null = null;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
    private readonly publishNow: () => Promise<void>,
    /** Route to a group destination and start turn-by-turn (the Navigator's preview + start). */
    private readonly startNav: (dest: GroupDest) => Promise<boolean>,
    /** Start turn-by-turn on a route already fetched (convoy: the leader's line). */
    private readonly startRoute: (dest: GroupDest, route: NavRoute) => void,
    /** Send one E2E-sealed "I'm here!" emote when within ~150 m of a pickup crewmate (D133). */
    private readonly sendPickupNote?: (id: string) => void,
  ) {}

  /** D133: record a received `needRide` pickup ask from `friendId`. */
  notePickupRequest(friendId: string, at = Date.now()): void {
    this.pickupWatch.noteRequest(friendId, at);
    this.evaluatePickup();
  }

  /** D133: dismiss the pickup approach pill and clear the active request for that friend. */
  dismissPickup(): void {
    const cur = useDriveAlong.getState().pickup;
    if (cur) this.pickupWatch.clearRequest(cur.id);
    if (cur !== null) useDriveAlong.setState({ pickup: null });
  }

  private evaluatePickup(): void {
    const st = useApp.getState();
    const fix = st.fix;
    const driving = st.driving || st.nav?.active === true;
    // Early-out before allocating friends[]: ghost mode, parked, no fix, passenger, or no active request & no nav dest.
    if (!fix || !driving || st.settings.ghost || isCopilotPassenger() || (!this.pickupWatch.hasRequests() && !st.nav?.active)) {
      if (useDriveAlong.getState().pickup !== null) useDriveAlong.setState({ pickup: null });
      return;
    }
    const friends: { id: string; lat: number; lng: number; t: number; paused?: boolean }[] = [];
    for (const f of Object.values(st.allFriends)) {
      if (!f.presence || isMuted(f.profile.deviceId)) continue;
      friends.push({ id: f.profile.deviceId, lat: f.presence.lat, lng: f.presence.lng, t: f.presence.t, paused: f.paused });
    }
    const res = this.pickupWatch.evaluate({
      fix: { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, t: fix.t },
      driving,
      passenger: false,
      dest: st.nav?.active ? st.nav.destination : null,
      friends,
      now: Date.now(),
    });
    for (const n of res.notify) this.sendPickupNote?.(n.id);
    const next = res.approach
      ? {
          id: res.approach.id,
          name: st.allFriends[res.approach.id]?.profile.name ?? '',
          distanceM: Math.round(res.approach.distanceM / 10) * 10,
          sent: res.approach.sent,
        }
      : null;
    const prev = useDriveAlong.getState().pickup;
    if (prev?.id === next?.id && prev?.sent === next?.sent && prev?.distanceM === next?.distanceM && prev?.name === next?.name) return;
    useDriveAlong.setState({ pickup: next });
  }

  start(): void {
    const r = this.crews.router;
    if (!r || this.offs.length) return;
    void loadConvoyPrefs();
    const on = (kind: Kind, h: (m: Incoming, v: unknown) => void) =>
      r.on(kind, (m) => h(m, openJson(this.me, m.payload)));
    this.offs.push(
      on('drive-along', (m, v) => this.onOp(m.sender, v)),
      on('presence-live', (m, v) => this.onLive(m, v)),
      on('route-share', (m, v) => this.onRoute(m.sender, v)),
      on('loc-request', (m) => void this.onLocateRequest(m.sender)),
      on('eta-share', (m, v) => this.onEta(m.sender, v)),
      r.on('arrival', (m) => this.onArrivalOnce(m)),
      useApp.subscribe((s, prev) => {
        if (s.fix !== prev.fix && s.fix) void this.onFix();
        if (
          s.fix !== prev.fix ||
          s.driving !== prev.driving ||
          s.nav?.active !== prev.nav?.active ||
          s.nav?.destination !== prev.nav?.destination ||
          s.allFriends !== prev.allFriends ||
          s.settings.ghost !== prev.settings.ghost
        ) {
          this.evaluatePickup();
        }
        if (s.driving !== prev.driving) this.parkedSince = s.driving ? null : Date.now();
        if (s.allFriends !== prev.allFriends) this.checkBatteries();
        if (s.nav?.active !== prev.nav?.active && !s.nav?.active) {
          void this.endEtaShares(s.navSummary?.arrived ? 'arrived' : 'cancelled');
        }
        if (s.nav?.active !== prev.nav?.active) this.onNavToggle(!!s.nav?.active);
        if (s.nav?.progress !== prev.nav?.progress) void this.nearTick();
        if (s.nav?.active && prev.nav?.active && s.nav.route.id !== prev.nav.route.id) this.onRouteChanged();
      }),
    );
  }

  stop(): void {
    for (const o of this.offs) o();
    this.offs = [];
    this.setTimer(false);
    if (this.rerouteTimer) clearTimeout(this.rerouteTimer);
    this.rerouteTimer = null;
    this.pickupWatch.reset();
    if (useDriveAlong.getState().pickup !== null) useDriveAlong.setState({ pickup: null });
  }

  // --- availability ----------------------------------------------------------------------------------------------

  /** Whether drive-along (or another companion feature) can reach this friend: app version, then crew policy. */
  availability(
    friendId: string,
    cap: Capability = 'driveAlong',
    kind: Kind = 'drive-along',
  ): DriveAlongAvailability {
    if (!this.crews.router) return 'offline';
    const f = useApp.getState().allFriends[friendId];
    // Unknown (never heard presence yet) is tried like asks.ts; only known older builds are blocked as 'old'.
    if (peerSupports(f?.presence, cap) === false) return 'old';
    if (!this.crews.companionAllowed(kind, friendId)) return 'policy';
    if ((kind === 'drive-along' || kind === 'eta-share') && useApp.getState().settings.ghost) return 'policy';
    return 'ok';
  }

  // --- drive-along -----------------------------------------------------------------------------------------------

  /**
   * Whether `friendId` can be invited to a group drive: 'old' when their app lacks the capability (it is then not
   * offered; a plain drive-along stays possible through `startDriveAlong` without a destination).
   */
  groupAvailability(friendId: string): DriveAlongAvailability {
    const a = this.availability(friendId, 'groupDrive');
    return a === 'ok' ? 'ok' : a;
  }

  /**
   * Start (or extend, when I already host one) a drive-along / group drive with these friends. With `dest` it is a
   * group drive and only friends whose app supports it are invited. Returns who was invited.
   */
  async startDriveAlong(
    ids: string[],
    crew: string | null = null,
    dest: GroupDest | null = null,
    convoy = false,
    vehicles?: Record<string, string>,
  ): Promise<string[]> {
    const st = useApp.getState();
    const me = { id: this.me.deviceId, name: st.me?.name ?? '' };
    // Never silently drop a picked friend for a stale `groupDrive` cap flag; only enforce router & sharing policy.
    const ok = ids.filter((id) => this.availability(id) === 'ok');
    if (ok.length === 0) return [];
    const invitees = ok.map((id) => ({ id, name: st.allFriends[id]?.profile.name ?? '' }));
    const now = Date.now();
    let s = useDriveAlong.getState().session;
    const extending = !!(s && s.owner === me.id);
    if (extending && s) {
      s = applyOp(s, me.id, { ...inviteOp(newSession(s.sid, me, invitees, crew, now, dest, convoy, vehicles), now), sid: s.sid }, now)!;
      if (dest && !s.dest) s = changeDest(s, dest);
      if (vehicles) s = { ...s, vehicles: Object.keys(vehicles).length > 0 ? { ...vehicles } : undefined };
      // The re-sent invite carries the convoy, so members already in learn it from the same op.
      if (convoy && !convoyLeader(s)) s = applyConvoy(s, me.id, convoyOp(s, true, me.id, now));
    } else {
      if (s) await this.leaveDriveAlong();
      s = newSession(`da-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`, me, invitees, crew, now, dest, convoy, vehicles);
    }
    this.setSession(s);
    this.applySessionVehicles(s.vehicles, now);
    const op = inviteOp(s, now);
    // Bounded 6 s send deadline so slow relays never freeze "Send invites"; roll back if every send fails immediately.
    const targets = Object.entries(s.members)
      .filter(([id, m]) => id !== me.id && (m.state === 'invited' || m.state === 'joined'))
      .map(([id]) => id);
    const sendAll = Promise.allSettled(
      targets.map((id) => this.crews.companionSend(id, 'drive-along', () => op)),
    );
    const outcome = await Promise.race([
      sendAll.then((results) => ({ timedOut: false as const, results })),
      new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 6_000)),
    ]);
    if (!outcome.timedOut) {
      const anyDelivered = outcome.results.some((r) => r.status === 'fulfilled' && r.value === true);
      if (!anyDelivered) {
        if (!extending) {
          this.setSession(null);
          resetConvoyTopo();
        }
        return [];
      }
    }
    this.lastLiveAt = 0;
    this.liveGate.reset();
    void this.onFix();
    return ok;
  }

  /** Replace `convoyTopo` from the authoritative session vehicle map so role flips (driver <-> passenger) never fail. */
  private applySessionVehicles(vehicles: Record<string, string> | undefined, now: number): void {
    if (!vehicles) return;
    let nextTopo: ConvoyTopology = {};
    const nextLastAt: Record<string, number> = {};
    for (const [pax, drv] of Object.entries(vehicles)) {
      nextTopo = attachPassenger(nextTopo, drv, pax, now);
      nextLastAt[pax] = now;
    }
    useConvoyTopo.setState({ topo: nextTopo, lastAt: nextLastAt });
  }

  /** Accept an invite; for a group drive, also start navigating to the host's destination. Returns false when routing failed. */
  async accept(from: string): Promise<boolean> {
    const inv = useDriveAlong.getState().invites.find((i) => i.from === from);
    if (!inv) return true;
    const cur = useDriveAlong.getState().session;
    if (cur && cur.sid !== inv.op.sid) await this.leaveDriveAlong();
    const now = Date.now();
    this.setSession(sessionFromInvite(inv.op, from, this.me.deviceId, now));
    this.applySessionVehicles(inv.op.vehicles, now);
    useDriveAlong.setState((s) => ({ invites: s.invites.filter((i) => i.from !== from) }));
    const op: DriveAlongOp = { v: 1, op: 'accept', sid: inv.op.sid, t: now };
    // Everyone in the session learns I joined (they start sending me their live position).
    const sent = Promise.all(
      [from, ...inv.op.members.map((m) => m.id)]
        .filter((id) => id !== this.me.deviceId)
        .map((id) => this.crews.companionSend(id, 'drive-along', () => op)),
    );
    this.lastLiveAt = 0;
    this.liveGate.reset();
    void this.onFix();
    const routed = inv.op.dest ? await this.startNav(inv.op.dest) : true;
    await sent;
    return routed;
  }

  /** Group drive: the host changed the destination; take it and navigate there. */
  async acceptDest(): Promise<boolean> {
    const s = useDriveAlong.getState().session;
    if (!s?.pendingDest) return true;
    const dest = s.pendingDest.dest;
    this.setSession(adoptDest(s));
    return this.startNav(dest);
  }

  dismissDest(): void {
    const s = useDriveAlong.getState().session;
    if (s?.pendingDest) this.setSession({ ...s, pendingDest: null });
  }

  /** Host: send everyone to a new destination (they get a prompt), and navigate there myself. */
  async changeDestination(dest: GroupDest): Promise<boolean> {
    const s = useDriveAlong.getState().session;
    if (!s || s.owner !== this.me.deviceId) return false;
    const next = changeDest(s, dest);
    this.setSession(next);
    const op: DriveAlongOp = { v: 1, op: 'dest', sid: s.sid, t: Date.now(), dest, rev: next.destRev };
    await Promise.all(
      Object.entries(next.members)
        .filter(([id, m]) => id !== this.me.deviceId && (m.state === 'joined' || m.state === 'invited'))
        .map(([id]) => this.crews.companionSend(id, 'drive-along', () => op)),
    );
    return true;
  }

  dismissSummary(): void {
    useDriveAlong.setState({ summary: null });
  }

  // --- convoy (D65) ----------------------------------------------------------------------------------------------

  /** Host: turn convoy mode on (leader = `leader`, default me) or off. Leader: hand the lead to `leader`. */
  async setConvoy(on: boolean, leader: string = this.me.deviceId): Promise<boolean> {
    const s = useDriveAlong.getState().session;
    if (!s?.dest) return false;
    const op = convoyOp(s, on, leader, Date.now());
    const next = applyConvoy(s, this.me.deviceId, op);
    if (next === s) return false;
    this.onConvoyChange(s, next);
    this.setSession(next);
    await Promise.all(
      Object.entries(next.members)
        .filter(([id, m]) => id !== this.me.deviceId && (m.state === 'joined' || m.state === 'invited'))
        .map(([id]) => this.crews.companionSend(id, 'drive-along', () => op)),
    );
    return true;
  }

  /** Follower: drive the leader's shared line from where I am (one via-constrained Directions call). */
  async followLeader(): Promise<boolean> {
    const s = useDriveAlong.getState().session;
    const leader = s ? convoyLeader(s) : null;
    const st = useApp.getState();
    const line = leader ? useDriveAlong.getState().routes[leader]?.line : undefined;
    if (!s?.dest || !leader || leader === this.me.deviceId || !line || !st.fix) return false;
    const rest = followLine(line, st.fix);
    const q = rest ? currentRouteQuery(rest, st.fix.heading, excludeList(getRouteOptions())) : null;
    if (!q) return false;
    try {
      const route = (await directionsQuery(q, voiceLang()))[0];
      if (!route) return false;
      this.startRoute(s.dest, route);
      useDriveAlong.setState({ followDone: leader });
      return true;
    } catch {
      return false;
    }
  }

  dismissFollow(): void {
    const s = useDriveAlong.getState().session;
    const leader = s ? convoyLeader(s) : null;
    if (leader) useDriveAlong.setState({ followDone: leader });
  }

  /** Convoy changes seen on this phone: share my route at once when I take the lead, withdraw it when I hand it over. */
  private onConvoyChange(prev: DriveAlongSession, next: DriveAlongSession): void {
    const me = this.me.deviceId;
    const was = convoyLeader(prev) === me;
    const now = convoyLeader(next) === me;
    if (now && !was) {
      this.lastRouteAt = 0;
      this.lastRouteId = null;
      void this.sendRoute(false);
    } else if (was && !now && !next.shareRoute) void this.sendRoute(true);
  }

  private convoyMuted(s: DriveAlongSession): boolean {
    return isConvoyMuted(convoyCrew(s, useApp.getState().crews));
  }

  /** Spoken convoy line, held back while a turn is close (the turn instruction wins); stale lines are dropped. */
  private sayConvoy(text: string, names: string[], kind: 'guidance' | 'alert' = 'guidance'): void {
    const next = useApp.getState().nav?.progress?.next?.distanceM ?? null;
    if (next !== null && next < DRIVE_UX.maneuverQuietM) this.pendingSay = { text, names, kind, at: Date.now() };
    else say(text, kind, names);
  }

  private flushSay(): void {
    const p = this.pendingSay;
    if (!p) return;
    const next = useApp.getState().nav?.progress?.next?.distanceM ?? null;
    if (Date.now() - p.at > 60_000) this.pendingSay = null;
    else if (next === null || next >= DRIVE_UX.maneuverQuietM) {
      this.pendingSay = null;
      say(p.text, p.kind, p.names);
    }
  }

  /** Convoy member: relay a spot hazard at my position to the others (one tap; at most one per cooldown). False when not sent. */
  async sendSpotHazard(kind: SpotHazardKind): Promise<boolean> {
    const s = useDriveAlong.getState().session;
    const fix = useApp.getState().fix;
    const now = Date.now();
    if (!s || !fix || !convoyLeader(s) || now - this.lastSpotSentAt < SPOT_HAZARD_COOLDOWN_MS) return false;
    this.lastSpotSentAt = now;
    const op: DriveAlongOp = { v: 1, op: 'convoy-spot', sid: s.sid, t: now, kind, lat: fix.lat, lng: fix.lng, sourceCarDriverId: driverOf(this.me.deviceId) };
    await Promise.all(liveTargets(s, this.me.deviceId).map((id) => this.crews.companionSend(id, 'drive-along', () => op)));
    return true;
  }

  private onSpot(from: string, op: Extract<DriveAlongOp, { op: 'convoy-spot' }>): void {
    const s = useDriveAlong.getState().session;
    if (!s || op.sid !== s.sid || s.members[from]?.state !== 'joined' || !convoyLeader(s)) return;
    // Flagged from my own car (D110): my car's passengers saw it; the driver still hears it (D107).
    if (op.sourceCarDriverId && op.sourceCarDriverId !== this.me.deviceId && op.sourceCarDriverId === driverOf(this.me.deviceId)) return;
    const id = `${from}:${op.t}`;
    if (this.spots.has(id) || this.spotSeen.has(id)) return;
    this.spots.set(id, { id, kind: op.kind, lat: op.lat, lng: op.lng, t: op.t, sender: from });
  }

  /** Per fix: speak a received spot hazard once when it is close and ahead. Brake ignores the turn-quiet rule. */
  private announceSpots(fix: { lat: number; lng: number; heading: number | null }, now: number): void {
    const s = useDriveAlong.getState().session;
    for (const [id, h] of this.spots) {
      if (now - h.t > SPOT_HAZARD_TTL_MS) this.spots.delete(id);
      else if (shouldAnnounceSpotHazard(h, fix, fix.heading, this.spotSeen, now)) {
        this.spots.delete(id);
        this.spotSeen.add(id);
        if (!s || this.convoyMuted(s)) continue;
        const key = h.kind === 'brake' ? 'cv.spot.brake' : h.kind === 'pothole' ? 'cv.spot.pothole' : 'cv.spot.merge';
        useDriveAlong.setState({ convoyAlert: { id, text: t(key), at: now } });
        if (h.kind === 'brake') say(tIn(voiceLang(), key), 'alert');
        else this.sayConvoy(tIn(voiceLang(), key), [], 'alert');
      }
    }
  }

  private clearConvoy(): void {
    this.spots.clear();
    this.spotSeen.clear();
    this.tracker.setLine(null);
    this.callouts.clear();
    this.regroupWatch.clear();
    this.fallWatch.clear();
    this.fallAlertAt.clear();
    this.pendingSay = null;
    if (useCompanionLive.getState().convoy) useCompanionLive.setState({ convoy: null });
    const d = useDriveAlong.getState();
    if (Object.keys(d.convoyOrder).length || d.convoyAlert) useDriveAlong.setState({ convoyOrder: {}, convoyAlert: null });
  }

  /** Standings, map order, gap callouts and regroup alerts (every ~2 s and on each leader route). */
  private updateConvoy(): void {
    const s = useDriveAlong.getState().session;
    const leader = s ? convoyLeader(s) : null;
    if (!s || !leader) return this.clearConvoy();
    const me = this.me.deviceId;
    const st = useApp.getState();
    const nav = st.nav;
    const line = leader === me ? (nav?.active ? nav.route.geometry : null) : (useDriveAlong.getState().routes[leader]?.line ?? null);
    this.tracker.setLine(line, leader);
    const live = useCompanionLive.getState().live;
    // Re-feed the latest positions (a no-op unless the line just changed and the tracks were reset).
    if (st.fix) this.tracker.update(me, { lat: st.fix.lat, lng: st.fix.lng, t: st.fix.t, spd: st.fix.speed });
    for (const [id, c] of Object.entries(live)) this.tracker.update(id, { lat: c.lat, lng: c.lng, t: c.t, spd: c.spd });
    const now = Date.now();
    const fresh = (id: string) => id === me || (!!live[id] && now - live[id]!.receivedAt <= DRIVE_ALONG.staleMs);
    const ids = [me, ...liveTargets(s, me)].filter(fresh);
    const rows = this.tracker.standings(ids, new Set(Object.keys(s.arrived)));
    const rel: ConvoyView['rel'] = {};
    for (const id of ids) {
      if (id === me) continue;
      const r = this.tracker.relative(me, id);
      if (!r) continue;
      // "N lights": signals on my own route between us, when both of us are on it.
      const g = live[id]?.rel?.alongGapM ?? null;
      const myAlong = nav?.active ? (nav.progress?.alongM ?? null) : null;
      const lights = g !== null && myAlong !== null ? lightsBetween(nav!.route.signalsAlongM, myAlong, myAlong + g) : null;
      rel[id] = { m: r.m, s: r.s, lights };
    }
    useCompanionLive.setState({ convoy: { leader, rows, rel } });
    const order = convoyOrderMap(rows);
    if (JSON.stringify(order) !== JSON.stringify(useDriveAlong.getState().convoyOrder)) useDriveAlong.setState({ convoyOrder: order });

    const muted = this.convoyMuted(s);
    const moving = !!nav?.active || st.driving;
    const vl = voiceLang();
    const name = (id: string) => s.members[id]?.name ?? '';
    // Gap callouts about my neighbours only (the car ahead of me, the car behind me).
    const nb = neighbours(rows, me);
    for (const [dir, n] of [['ahead', nb.ahead], ['behind', nb.behind]] as const) {
      if (!n) continue;
      let c = this.callouts.get(n.id);
      if (!c) this.callouts.set(n.id, (c = new ConvoyCallouts()));
      const label = gapLabel(dir, n.gapM, n.gapS, rel[n.id]?.lights ?? null);
      const said = c.update(label, now);
      if (said && moving && !muted && name(n.id)) this.sayConvoy(tIn(vl, dir === 'ahead' ? 'cv.say.ahead' : 'cv.say.behind', { name: name(n.id), gap: gapText(said, vl) }), [name(n.id)]);
    }
    // Fall-behind (D96): time gap / off route / stopped; the leader and the car ahead hear about it, the laggard hears the convoy is ahead.
    const speedOf = (id: string) => (id === me ? (st.fix?.speed ?? null) : (live[id]?.spd ?? null));
    for (const r of rows) {
      let fw = this.fallWatch.get(r.id);
      if (!fw) this.fallWatch.set(r.id, (fw = new FallBehindWatch()));
      const spd = speedOf(r.id);
      const ev = fw.update(
        {
          arrived: r.arrived,
          onRoute: r.onRoute,
          gapS: r.gapS,
          stopped: spd !== null && spd < CONVOY.fallStoppedMps,
          othersMoving: rows.some((o) => o.id !== r.id && !o.arrived && (speedOf(o.id) ?? 0) > CONVOY.fallMovingMps),
        },
        now,
      );
      if (!ev) continue;
      if (ev.kind === 'behind') this.fallAlertAt.set(r.id, now);
      if (muted || !name(r.id)) continue;
      const gl = gapLabel(r.id === me ? 'ahead' : 'behind', r.gapM ?? 0, r.gapS, null);
      const gap = (l: Lang) => (gl ? gapText(gl, l) : '');
      const cause = ev.kind === 'behind' ? ev.cause : null;
      const key = (own: boolean) =>
        ev.kind === 'caught' ? 'cv.fb.caught' : cause === 'off' ? (own ? 'cv.fb.meOff' : 'cv.fb.off') : cause === 'stopped' ? (own ? 'cv.fb.meStopped' : 'cv.fb.stopped') : own ? 'cv.fb.meGap' : 'cv.fb.gap';
      if (r.id === me) {
        if (ev.kind === 'behind' && moving) this.sayConvoy(tIn(vl, key(true), { gap: gap(vl) }), [], 'alert');
        continue;
      }
      if (!regroupAudience(rows, leader, r.id).includes(me)) continue;
      useDriveAlong.setState({ convoyAlert: { id: r.id, text: t(key(false), { name: name(r.id), gap: gap(lang()) }), at: now } });
      if (moving) this.sayConvoy(tIn(vl, key(false), { name: name(r.id), gap: gap(vl) }), [name(r.id)], 'alert');
    }
    // Regroup: every phone runs the same watches; only the leader and the car ahead of the gap are told.
    const prefs = useConvoyPrefs.getState();
    const lim = { m: prefs.regroupM, s: prefs.regroupMin * 60 };
    for (const r of rows) {
      let w = this.regroupWatch.get(r.id);
      if (!w) this.regroupWatch.set(r.id, (w = new RegroupWatch()));
      if (!w.update(r.arrived ? null : r.gapM, r.gapS, lim, now)) continue;
      if (now - (this.fallAlertAt.get(r.id) ?? -Infinity) < CONVOY.fallEveryMs) continue;
      if (muted || !regroupAudience(rows, leader, r.id).includes(me) || !name(r.id)) continue;
      const gl = gapLabel('behind', r.gapM ?? 0, r.gapS, null);
      const gap = gl ? gapText(gl, vl) : '';
      useDriveAlong.setState({ convoyAlert: { id: r.id, text: t('cv.fellBehind', { name: name(r.id), gap: gl ? gapText(gl, lang()) : '' }), at: now } });
      if (moving) this.sayConvoy(tIn(vl, 'cv.say.regroup', { name: name(r.id), gap }), [name(r.id)], 'alert');
    }
    this.flushSay();
  }

  async decline(from: string): Promise<void> {
    const inv = useDriveAlong.getState().invites.find((i) => i.from === from);
    useDriveAlong.setState((s) => ({ invites: s.invites.filter((i) => i.from !== from) }));
    if (inv)
      await this.crews.companionSend(
        from,
        'drive-along',
        () => ({ v: 1, op: 'decline', sid: inv.op.sid, t: Date.now() }) satisfies DriveAlongOp,
      );
  }

  ignore(from: string): void {
    useDriveAlong.setState((s) => ({ invites: s.invites.filter((i) => i.from !== from) }));
  }

  /** Organiser: stop for everyone. Participant: leave. */
  async stopDriveAlong(): Promise<void> {
    const s = useDriveAlong.getState().session;
    return this.finish(s?.owner === this.me.deviceId ? 'stop' : 'leave');
  }

  /** Leave without ending it for the others; a leaving host hands over (see `successor`). */
  async leaveDriveAlong(): Promise<void> {
    return this.finish('leave');
  }

  private async finish(kind: 'stop' | 'leave'): Promise<void> {
    const s = useDriveAlong.getState().session;
    if (!s) return;
    const op: DriveAlongOp = { v: 1, op: kind, sid: s.sid, t: Date.now() };
    this.setSession(null);
    await Promise.all(
      Object.keys(s.members)
        .filter((id) => id !== this.me.deviceId)
        .map((id) => this.crews.companionSend(id, 'drive-along', () => op)),
    );
  }

  setShareRoute(on: boolean): void {
    const s = useDriveAlong.getState().session;
    if (!s) return;
    this.setSession({ ...s, shareRoute: on });
    this.lastRouteAt = 0;
    this.lastRouteId = null;
    if (!on) void this.sendRoute(true);
    else void this.sendRoute(false);
  }

  private setSession(s: DriveAlongSession | null): void {
    const prev = useDriveAlong.getState().session;
    if (!s) {
      this.cues.clear();
      this.clearConvoy();
      useCompanionLive.setState({ live: {} });
      // Group drive: keep who arrived for the summary card.
      const summary = prev ? groupSummary(prev) : null;
      useDriveAlong.setState({ session: null, routes: {}, regroup: null, followDone: null, ...(summary ? { summary, summaryFrom: prev!.startedAt } : {}) });
    } else {
      const wasAll = prev ? allArrived(prev) : false;
      useDriveAlong.setState({ session: s, ...(!wasAll && allArrived(s) ? { summary: groupSummary(s), summaryFrom: s.startedAt } : {}) });
    }
    this.setTimer(!!s);
    if (prev && !s) void notify(t('da.ended'), '', { channel: 'circle', silent: true });
  }

  private setTimer(on: boolean): void {
    if (on && !this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    if (!on && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const s = useDriveAlong.getState().session;
    if (!s) return this.setTimer(false);
    const r = tick(s, this.me.deviceId, Date.now(), useApp.getState().driving ? null : this.parkedSince);
    if (r.end) {
      // Five minutes after I arrived I stop sending live positions, but the others keep driving.
      void (r.end === 'arrived' ? this.leaveDriveAlong() : this.stopDriveAlong());
      return;
    }
    if (r.session !== s) useDriveAlong.setState({ session: r.session });
    // Parked and waiting for the group: no new fix arrives, so keep the live stream (and my position) going.
    void this.onFix();
    this.updateRegroup();
  }

  private onOp(from: string, raw: unknown): void {
    const op = parseOp(raw);
    if (!op) return;
    if (op.op === 'convoy-spot') return this.onSpot(from, op);
    const now = Date.now();
    const s = useDriveAlong.getState().session;
    if (op.op === 'invite') {
      if (s?.sid === op.sid) {
        const merged = applyOp(s, from, op, now);
        if (merged) {
          this.onConvoyChange(s, merged);
          if (op.vehicles) this.applySessionVehicles(merged.vehicles, now);
        }
        useDriveAlong.setState({ session: merged });
        return;
      }
      const alreadyPending = useDriveAlong.getState().invites.some((i) => i.from === from && i.op.sid === op.sid);
      // Always refresh the pending invite payload (updated members, vehicles, dest, convoy) without spamming notifications.
      useDriveAlong.setState((st) => ({
        invites: [...st.invites.filter((i) => i.from !== from), { from, op, at: now }],
      }));
      if (alreadyPending) return;
      const crewName = op.crew ? useApp.getState().crews.find((c) => c.id === op.crew)?.name : null;
      const title = op.dest
        ? t('gd.invite', { name: op.ownerName, dest: op.dest.name })
        : crewName
          ? t('da.inviteCrew', { name: op.ownerName, crew: crewName })
          : t('da.invite', { name: op.ownerName });
      if (!isMuted(from)) {
        // High-priority alerts channel + bubble so crewmates never miss a Drive Together invite.
        void notify(title, '', { channel: 'alerts', data: { type: 'driveAlong', friendId: from } });
        bubbleAlert({ kind: 'message', id: op.sid, title, path: '/drive-along' });
      }
      return;
    }
    if (!s) {
      // Organiser withdrew an invite I had not answered yet.
      if (op.op === 'stop')
        useDriveAlong.setState((st) => ({
          invites: st.invites.filter((i) => !(i.from === from && i.op.sid === op.sid)),
        }));
      return;
    }
    const next = applyOp(s, from, op, now);
    if (!next) return this.setSession(null);
    if (op.op === 'accept' && s.members[from]?.state !== 'joined') {
      this.lastLiveAt = 0;
      this.liveGate.reset();
      this.lastRouteAt = 0;
      this.lastRouteId = null;
    }
    if (op.op === 'leave' || op.op === 'decline') {
      useCompanionLive.setState((l) => {
        const { [from]: _gone, ...live } = l.live;
        return { live };
      });
    }
    this.onConvoyChange(s, next);
    const me = this.me.deviceId;
    if (convoyLeader(next) === me && convoyLeader(s) !== me && !this.convoyMuted(next) && (useApp.getState().nav?.active || useApp.getState().driving))
      this.sayConvoy(tIn(voiceLang(), 'cv.say.youLead'), []);
    this.setSession(next);
    const who = s.members[from]?.name ?? '';
    if (op.op === 'dest' && next.pendingDest && next.pendingDest !== s.pendingDest && !isMuted(from))
      void notify(t('gd.destChanged', { name: who, dest: next.pendingDest.dest.name }), '', {
        channel: 'circle',
        data: { type: 'driveAlong', friendId: from },
      });
    if (op.op === 'arrive' && next !== s && who && !isMuted(from))
      void notify(t('gd.arrivedAt', { name: who, dest: next.dest?.name ?? '' }), '', {
        channel: 'circle',
        silent: true,
        data: { type: 'driveAlong', friendId: from },
      });
  }

  private onLive(m: Incoming, raw: unknown): void {
    const s = useDriveAlong.getState().session;
    if (!s || !s.members[m.sender] || !raw || typeof raw !== 'object') return;
    const p = raw as Presence & { sid?: string };
    if (p.sid !== s.sid || !Number.isFinite(p.lat) || !Number.isFinite(p.lng) || typeof p.t !== 'number')
      return;
    const prev = useCompanionLive.getState().live[m.sender];
    if (prev && prev.t > p.t) return;
    const fix = useApp.getState().fix;
    const rel = fix ? relation(fix, p, this.myRoute()) : null;
    useCompanionLive.setState((l) => ({
      live: {
        ...l.live,
        [m.sender]: {
          lat: p.lat,
          lng: p.lng,
          spd: p.spd ?? null,
          hdg: p.hdg ?? null,
          eta: typeof p.eta === 'number' ? p.eta : null,
          t: p.t,
          receivedAt: m.receivedAt,
          rel,
        },
      },
    }));
    this.tracker.update(m.sender, { lat: p.lat, lng: p.lng, t: p.t, spd: p.spd ?? null });
    const now = Date.now();
    const cur = s.members[m.sender];
    // Throttle session.heard updates to 15 s so 1.5 s live fixes don't re-render the low-rate store or hammer SQLite.
    if (!cur || cur.state !== 'joined' || now - (s.heard[m.sender] ?? 0) >= 15_000) {
      useDriveAlong.setState({ session: heard(s, m.sender, now) });
    }
  }

  private onRoute(from: string, raw: unknown): void {
    const s = useDriveAlong.getState().session;
    const r = parseRouteShare(raw);
    if (!s || !r || r.sid !== s.sid || !s.members[from]) return;
    useDriveAlong.setState((st) => {
      const routes = { ...st.routes };
      if (r.line.length < 2) delete routes[from];
      else routes[from] = { line: r.line.map(([lat, lng]) => ({ lat, lng })), dest: r.dest, eta: r.eta };
      return { routes };
    });
    this.updateRegroup();
    if (from === convoyLeader(s)) this.updateConvoy();
  }

  private cachedRouteGeom: unknown = null;
  private cachedRouteRef: ReturnType<typeof routeRef> | null = null;

  private myRoute() {
    const nav = useApp.getState().nav;
    if (!nav?.active) {
      this.cachedRouteGeom = null;
      this.cachedRouteRef = null;
      return null;
    }
    if (this.cachedRouteGeom !== nav.route.geometry) {
      this.cachedRouteGeom = nav.route.geometry;
      this.cachedRouteRef = routeRef(nav.route.geometry);
    }
    return this.cachedRouteRef;
  }

  /** Per fix (store subscription): live presence to companions at 1.5 s while driving, relations and voice cues. */
  private async onFix(): Promise<void> {
    const s = useDriveAlong.getState().session;
    const st = useApp.getState();
    const fix = st.fix;
    if (!s || !fix) return;
    const now = Date.now();
    if (this.spots.size) this.announceSpots(fix, now);
    if (s.dest && s.arrived[this.me.deviceId] === undefined && atDestination(fix, s.dest)) {
      // Group drive: tell everyone I got there (distance to the destination, not "navigation ended").
      this.setSession(markArrived(s, this.me.deviceId, now));
      const op: DriveAlongOp = { v: 1, op: 'arrive', sid: s.sid, t: now, rev: s.destRev };
      void Promise.all(liveTargets(s, this.me.deviceId).map((id) => this.crews.companionSend(id, 'drive-along', () => op)));
      return void this.onFix();
    }
    const targets = liveTargets(s, this.me.deviceId);
    const mf = { t: fix.t, lat: fix.lat, lng: fix.lng, speed: fix.speed, heading: fix.heading };
    if (targets.length && (st.driving ? this.liveGate.due(mf, now) : now - this.lastLiveAt >= livePeriodMs())) {
      this.lastLiveAt = now;
      this.liveGate.sent(mf, now);
      const p: Presence = {
        lat: fix.lat,
        lng: fix.lng,
        acc: Math.round(fix.accuracy),
        spd: fix.speed,
        hdg: fix.heading,
        act: st.driving ? 'automotive' : st.activity,
        bat: null,
        chg: false,
        t: fix.t,
        prec: 'p',
      };
      if (st.nav?.active && st.nav.progress) p.eta = st.nav.progress.eta;
      await Promise.all(
        targets.map((id) =>
          this.crews.companionSend(id, 'presence-live', (pol) => {
            const live = livePresenceFor(p, pol, useApp.getState().settings.ghost);
            return live ? { ...live, sid: s.sid } : null;
          }),
        ),
      );
    }
    if (now - this.lastRelAt >= RELATION_EVERY_MS) {
      this.lastRelAt = now;
      this.updateRelations(fix);
      this.updateConvoy();
    }
    // Convoy: the leader always shares the route (followers adopt it and gaps are measured along it).
    if ((s.shareRoute && s.owner === this.me.deviceId) || convoyLeader(s) === this.me.deviceId) void this.sendRoute(false);
    void this.shareEtaTick();
  }

  private updateRelations(fix: LatLng): void {
    const live = useCompanionLive.getState().live;
    if (Object.keys(live).length === 0) return;
    const route = this.myRoute();
    const now = Date.now();
    const out: Record<string, LiveCompanion> = {};
    const names = useDriveAlong.getState().session?.members ?? {};
    const vl = voiceLang();
    const sess = useDriveAlong.getState().session;
    const convoyOn = !!sess && !!convoyLeader(sess);
    for (const [id, c] of Object.entries(live)) {
      const rel = relation(fix, c, route);
      out[id] = { ...c, rel };
      if (!useApp.getState().nav?.active && !useApp.getState().driving) continue;
      let cue = this.cues.get(id);
      if (!cue) this.cues.set(id, (cue = new CompanionCues()));
      const said = cue.update(rel, now);
      const name = names[id]?.name ?? '';
      if (!said || !name) continue;
      // In a convoy the gaps are called by the convoy callouts (along the leader's route).
      if (said.kind === 'gap' && convoyOn) continue;
      if (said.kind === 'gap')
        say(
          tIn(vl, `da.say.${said.label.kind === 'here' ? 'away' : said.label.kind}`, {
            name,
            dist: formatDistance(said.label.m, vl),
          }),
          'guidance',
          [name],
        );
      else
        say(
          tIn(vl, said.kind === 'offRoute' ? 'da.say.offRoute' : 'da.say.backOnRoute', { name }),
          'guidance',
          [name],
        );
    }
    useCompanionLive.setState({ live: out });
  }

  /** Share (or withdraw) my route line with joined companions: on route change, else once a minute. */
  private async sendRoute(withdraw: boolean): Promise<void> {
    const s = useDriveAlong.getState().session;
    const nav = useApp.getState().nav;
    if (!s) return;
    const now = Date.now();
    const routeId = nav?.active ? nav.route.id : null;
    if (!withdraw && (!routeId || (routeId === this.lastRouteId && now - this.lastRouteAt < ROUTE_EVERY_MS)))
      return;
    this.lastRouteAt = now;
    this.lastRouteId = routeId;
    const line =
      withdraw || !nav ? [] : thinRoute(nav.route.geometry).map((p) => [p.lat, p.lng] as [number, number]);
    const value = {
      v: 1,
      sid: s.sid,
      line,
      dest: nav?.destination.name ?? '',
      eta: nav?.progress?.eta ?? null,
      t: now,
    };
    await Promise.all(
      liveTargets(s, this.me.deviceId).map((id) => this.crews.companionSend(id, 'route-share', () => value)),
    );
  }

  /** Regroup suggestion: a shared place (or one of mine) ahead on my route that is also on a companion's route. */
  private updateRegroup(): void {
    const st = useApp.getState();
    const mine = this.myRoute();
    const routes = useDriveAlong.getState().routes;
    let best: { name: string; lat: number; lng: number } | null = null;
    if (mine && st.fix) {
      for (const r of Object.values(routes)) {
        const theirs = routeRef(r.line);
        if (!theirs) continue;
        const p = regroupPoint(st.fix, mine, theirs, st.places);
        if (p) {
          best = { name: p.name, lat: p.lat, lng: p.lng };
          break;
        }
      }
    }
    const cur = useDriveAlong.getState().regroup;
    if (cur?.name !== best?.name) useDriveAlong.setState({ regroup: best });
  }

  // --- ask for location ------------------------------------------------------------------------------------------

  async askLocation(friendId: string): Promise<boolean> {
    if (this.availability(friendId, 'locate', 'loc-request') !== 'ok') return false;
    return this.crews.companionSend(friendId, 'loc-request', () => ({ v: 1, t: Date.now() }));
  }

  private async onLocateRequest(from: string): Promise<void> {
    // Answer = one normal presence update, so every crew policy, ghost mode and per-friend override still apply.
    if (useApp.getState().settings.ghost || !this.locate.allow(from, Date.now())) return;
    await this.publishNow().catch(() => undefined);
    const name = useApp.getState().allFriends[from]?.profile.name ?? '';
    if (name && !isMuted(from))
      void notify(t('fa.locateAsked', { name }), '', {
        channel: 'circle',
        silent: true,
        data: { type: 'friendAlert', friendId: from },
      });
  }

  // --- live ETA share --------------------------------------------------------------------------------------------

  /** Share my live ETA with a friend while navigating; it auto-updates until I arrive or stop. */
  async shareEta(friendId: string, on: boolean): Promise<boolean> {
    const cur = useDriveAlong.getState().etaOut;
    const dest = useApp.getState().nav?.destination;
    if (!on) {
      if (dest) void this.updateEtaTargets((m) => forgetEtaTarget(m, dest, friendId));
      useDriveAlong.setState({ etaOut: cur.filter((x) => x !== friendId) });
      this.etaSent.delete(friendId);
      this.polyRrSent.delete(friendId);
      await this.sendEta(friendId, 'cancelled');
      return true;
    }
    if (this.availability(friendId, 'etaShare', 'eta-share') !== 'ok' || !useApp.getState().nav?.active)
      return false;
    if (cur.length === 0) this.etaSid = `eta-${Date.now().toString(36)}`;
    if (!cur.includes(friendId)) {
      useDriveAlong.setState({ etaOut: [...cur, friendId] });
      this.polyRrSent.delete(friendId);
    }
    this.etaSent.delete(friendId);
    if (dest) void this.updateEtaTargets((m) => rememberEtaTarget(m, dest, friendId, Date.now()));
    await this.shareEtaTick();
    return true;
  }

  private updateEtaTargets(f: (m: EtaTargetMap) => EtaTargetMap): Promise<void> {
    this.etaTargetChain = this.etaTargetChain
      .then(async () => {
        const cur = await db.kvGet<EtaTargetMap>('eta.targets', {}).catch(() => ({}) as EtaTargetMap);
        await db.kvSet('eta.targets', f(cur)).catch(() => undefined);
      })
      .catch(() => undefined);
    return this.etaTargetChain;
  }

  /** People I shared my ETA with on an earlier trip to this place who may still receive it now (D132). */
  async rememberedEtaTargets(dest: { lat: number; lng: number }): Promise<{ id: string; name: string }[]> {
    const st = useApp.getState();
    if (st.settings.ghost) return [];
    await this.etaTargetChain;
    const map = await db.kvGet<EtaTargetMap>('eta.targets', {}).catch(() => ({}) as EtaTargetMap);
    return etaTargetsFor(map, dest, (id) => !!st.allFriends[id] && !isMuted(id) && this.availability(id, 'etaShare', 'eta-share') === 'ok').map((id) => ({
      id,
      name: st.allFriends[id]!.profile.name,
    }));
  }

  /** Start the live ETA share to everyone remembered for the active destination; returns how many were started. */
  async shareToRemembered(): Promise<number> {
    const dest = useApp.getState().nav?.destination;
    if (!dest) return 0;
    let n = 0;
    for (const { id } of await this.rememberedEtaTargets(dest)) if (await this.shareEta(id, true)) n++;
    return n;
  }

  // --- "Let <name> know when I'm close" (D81) -------------------------------------------------------------------

  private onNavToggle(active: boolean): void {
    if (!active) {
      this.near = null;
      this.offeredFor = null;
      return;
    }
    const nav = useApp.getState().nav;
    if (!nav || this.offeredFor === nav.route.id) return;
    this.offeredFor = nav.route.id;
    const friends: Record<string, { lat: number; lng: number } | null> = {};
    for (const [id, f] of Object.entries(useApp.getState().allFriends)) friends[id] = f.presence ? { lat: f.presence.lat, lng: f.presence.lng } : null;
    const id = nearCrewmate(nav.destination, friends);
    if (!id || isMuted(id) || useApp.getState().settings.ghost || this.availability(id, 'etaShare', 'eta-share') !== 'ok') return;
    const name = useApp.getState().allFriends[id]?.profile.name ?? '';
    if (!name) return;
    Alert.alert(t('near.offer', { name }), undefined, [
      { text: t('near.no'), style: 'cancel' },
      { text: t('near.yesCloseOnly'), onPress: () => this.armNear(id, false) },
      { text: t('near.yes'), onPress: () => this.armNear(id, true) },
    ]);
  }

  /** Arm the 10 / 5 min notices to this crewmate for the current trip. */
  armNear(friendId: string, slip = true): void {
    this.near = { friendId, sid: `near-${Date.now().toString(36)}`, watch: new NearWatch(), slip: slip ? new SlipWatch() : null };
    void this.nearTick();
  }

  private async nearTick(): Promise<void> {
    const n = this.near;
    const pr = useApp.getState().nav?.progress;
    if (!n || !pr || useApp.getState().settings.ghost) return;
    const min = n.watch.update(pr.remainingS, Date.now());
    if (min !== null) await this.sendEta(n.friendId, undefined, { sid: n.sid, min });
    const late = n.slip?.update(pr.eta, Date.now()) ?? null;
    if (late) await this.sendEta(n.friendId, undefined, { sid: n.sid, late: late.lateMin });
  }

  /** Cancels active live ETA shares when ghost mode is turned on so no updates leak. */
  async pauseForGhost(): Promise<void> {
    await this.endEtaShares('cancelled');
  }

  private async shareEtaTick(): Promise<void> {
    if (useApp.getState().settings.ghost) return;
    const pr = useApp.getState().nav?.progress;
    if (!pr) return;
    const now = Date.now();
    const rr = this.routeRev();
    for (const id of useDriveAlong.getState().etaOut) {
      // A reroute (D93) goes out with the next tick even when the ETA barely moved, so followers redraw the line.
      const lineDue = this.polyRrSent.has(id) && this.polyRrSent.get(id) !== rr;
      if (!lineDue && !etaShareDue(this.etaSent.get(id) ?? null, pr.eta, now)) continue;
      this.etaSent.set(id, { eta: pr.eta, at: now });
      await this.sendEta(id);
    }
  }

  private async sendEta(friendId: string, end?: EtaShare['end'], near?: { sid: string; min?: number; late?: number }): Promise<void> {
    const nav = useApp.getState().nav;
    const value: EtaShare = {
      v: 1,
      sid: near?.sid ?? this.etaSid,
      dest: nav?.destination.name ?? '',
      eta: nav?.progress?.eta ?? Date.now(),
      remainingM: nav?.progress?.remainingM ?? 0,
      t: Date.now(),
      ...(end ? { end } : {}),
      ...(near?.min ? { near: near.min } : {}),
      ...(near?.late ? { late: near.late } : {}),
      ...(!end && !near ? this.followLine(friendId) : {}),
    };
    await this.crews.companionSend(friendId, 'eta-share', () => value);
  }

  // --- follow a drive (D93) --------------------------------------------------------------------------------------

  private etaRouteId: string | null = null;
  private etaRr = 0;
  /** Route revision whose line each recipient already got. */
  private readonly polyRrSent = new Map<string, number>();
  /** Follower side: when each friend was last still (for "stopped N min"). */
  private readonly stillSince = new Map<string, number | null>();

  /** Current route revision: bumps whenever the navigated route id changes (start, reroute). */
  private routeRev(): number {
    const id = useApp.getState().nav?.active ? (useApp.getState().nav?.route.id ?? null) : null;
    if (id && id !== this.etaRouteId) {
      this.etaRouteId = id;
      this.etaRr += 1;
    }
    return this.etaRr;
  }

  /** The planned line for a recipient whose build can follow, once per route revision. */
  private followLine(friendId: string): Pick<EtaShare, 'poly' | 'rr'> {
    const nav = useApp.getState().nav;
    if (!nav?.active || peerSupports(useApp.getState().allFriends[friendId]?.presence, 'routeCards') === false) return {};
    const rr = this.routeRev();
    if (this.polyRrSent.get(friendId) === rr) return { rr };
    this.polyRrSent.set(friendId, rr);
    return { rr, poly: encodeRouteLine(nav.route.geometry) };
  }

  /**
   * Post my route (or, when not navigating, my position as a pin) in a chat thread as a card, and for 1:1 / every
   * allowed crewmate start the live ETA share so they can follow it. Returns false when policy forbids it.
   */
  async shareRouteInChat(thread: string, chat: { send(thread: string, text: string, att?: ChatAttachment): Promise<boolean> }): Promise<boolean> {
    const st = useApp.getState();
    if (st.settings.ghost) return false;
    const crewId = crewOfThread(thread);
    // Crew chat is readable by the whole crew: a route or pin needs the crew to see location.
    if (crewId && this.crews.policy(crewId).location === 'hidden') return false;
    const targets = crewId ? Object.entries(st.allFriends).filter(([, f]) => f.crews.includes(crewId)).map(([id]) => id) : [thread];
    if (!crewId && !this.crews.companionAllowed('eta-share', thread)) return false;
    // Crew: the crew thread only when every member may see my location (per-friend overrides, D52); otherwise a card
    // sealed 1:1 to each member who may, none to the ones I hide from.
    const plan = crewId ? planCardTargets(targets, (id) => this.crews.effective(crewId, id).location !== 'hidden') : { crew: true, direct: [] };
    const post = async (text: string, att: ChatAttachment): Promise<boolean> => {
      if (plan.crew) return chat.send(thread, text, att);
      const sent = await Promise.all(plan.direct.map((id) => chat.send(id, text, att)));
      return sent.some(Boolean);
    };
    const nav = st.nav;
    if (!nav?.active) {
      const me = st.fix;
      if (!me) return false;
      return post(t('card.locText'), { k: 'loc', name: '', lat: me.lat, lng: me.lng });
    }
    const allowed = plan.crew ? targets : plan.direct;
    const ok = allowed.filter((id) => this.availability(id, 'etaShare', 'eta-share') === 'ok');
    for (const id of ok) await this.shareEta(id, true);
    const eta = nav.progress?.eta ?? null;
    const text = eta ? t('card.routeText', { dest: nav.destination.name, time: formatClock(eta) }) : t('card.routeTextNoEta', { dest: nav.destination.name });
    return post(text, {
      k: 'route',
      dest: nav.destination.name,
      lat: nav.destination.lat,
      lng: nav.destination.lng,
      poly: encodeRouteLine(nav.route.geometry),
      eta,
      ...(ok.length ? { sid: this.etaSid } : {}),
    });
  }

  private lastReroutePush: number | null = null;
  private rerouteTimer: ReturnType<typeof setTimeout> | null = null;

  /** Route id changed while sharing: push the new line to followers now (one message each), debounced. */
  private onRouteChanged(): void {
    if (useDriveAlong.getState().etaOut.length === 0 || this.rerouteTimer) return;
    const now = Date.now();
    const wait = reroutePushDue(this.lastReroutePush, now) ? 0 : REROUTE_PUSH_MS - (now - (this.lastReroutePush ?? now));
    this.rerouteTimer = setTimeout(() => {
      this.rerouteTimer = null;
      this.lastReroutePush = Date.now();
      void this.shareEtaTick();
    }, wait);
  }

  /** Follow (or stop following) a crewmate's live shared drive. */
  follow(friendId: string | null): void {
    useDriveAlong.setState({ following: friendId });
  }

  private onFollowLine(from: string, e: EtaShare): void {
    if (e.end) {
      this.stillSince.delete(from);
      // Keep the line with its end state, so a follower sees "arrived" until they close the banner.
      useDriveAlong.setState((st) => {
        const prev = st.followLines[from];
        return prev && prev.sid === e.sid ? { followLines: { ...st.followLines, [from]: { ...prev, end: e.end } } } : {};
      });
      return;
    }
    const p = useApp.getState().allFriends[from]?.presence;
    if (p) this.stillSince.set(from, nextStillSince(this.stillSince.get(from) ?? null, p.spd ?? null, p.t));
    if (!e.poly) return;
    const line = decodeRouteLine(e.poly);
    if (line.length < 2) return;
    useDriveAlong.setState((st) => {
      const prev = st.followLines[from];
      const rerouted = prev && prev.sid === e.sid && (e.rr ?? 0) !== prev.rr;
      return { followLines: { ...st.followLines, [from]: { sid: e.sid, rr: e.rr ?? 0, line, lenM: lineLengthM(line), reroutedAt: rerouted ? Date.now() : (prev?.sid === e.sid ? prev.reroutedAt : null) } } };
    });
  }

  /** Follower side: when this friend has been still since (null = moving / unknown). */
  stillSinceOf(friendId: string): number | null {
    return this.stillSince.get(friendId) ?? null;
  }

  private async endEtaShares(end: EtaShare['end']): Promise<void> {
    const ids = useDriveAlong.getState().etaOut;
    if (ids.length === 0) return;
    useDriveAlong.setState({ etaOut: [] });
    this.etaSent.clear();
    this.polyRrSent.clear();
    await Promise.all(ids.map((id) => this.sendEta(id, end)));
  }

  private onEta(from: string, raw: unknown): void {
    const e = parseEtaShare(raw);
    if (!e) return;
    const prev = useDriveAlong.getState().etaIn[from];
    if (prev && prev.sid === e.sid && prev.t >= e.t) return;
    const name = useApp.getState().allFriends[from]?.profile.name ?? '';
    if (e.late) {
      if (name && !isMuted(from))
        void notify(t('fa.etaLate', { name, min: e.late, time: formatClock(e.eta) }), '', { channel: 'circle', data: { type: 'friendAlert', friendId: from } });
      return;
    }
    if (e.near) {
      // "I'm close" notice: a notification only, it neither opens nor replaces a live ETA share.
      if (name && !isMuted(from))
        void notify(t('fa.etaNear', { name, min: e.near }), '', { channel: 'circle', data: { type: 'friendAlert', friendId: from } });
      return;
    }
    useDriveAlong.setState((st) => {
      const etaIn = { ...st.etaIn };
      if (e.end) delete etaIn[from];
      else etaIn[from] = e;
      return { etaIn };
    });
    this.onFollowLine(from, e);
    if (!name || isMuted(from)) return;
    const fc = friendContextNow();
    const arrMode = notifyMode('arrival', fc.ctx, fc.next);
    if (arrMode === 'skip') return;
    if (e.end === 'arrived')
      void notify(t('fa.etaArrived', { name, dest: e.dest }), '', {
        channel: 'circle',
        silent: arrMode === 'silent',
        data: { type: 'friendAlert', friendId: from },
      });
    else if (!e.end && (!prev || prev.sid !== e.sid))
      void notify(t('fa.etaShared', { name, time: formatClock(e.eta), dest: e.dest }), '', {
        channel: 'circle',
        silent: arrMode === 'silent',
        data: { type: 'friendAlert', friendId: from },
      });
  }

  // --- receiver-side alerts --------------------------------------------------------------------------------------

  private checkBatteries(): void {
    for (const [id, f] of Object.entries(useApp.getState().allFriends)) {
      const p = f.presence;
      if (!p) continue;
      let w = this.battery.get(id);
      if (!w) this.battery.set(id, (w = new BatteryWatch()));
      const alert = w.updateAlert(p.bat, p.chg, p.lowBatLastKnown);
      if (!alert || isMuted(id)) continue;
      if (alert === 'critical') {
        void notify(t('fa.batteryCritical', { name: f.profile.name, pct: p.bat ?? 0 }), p.lowBatLastKnown ? t('fa.batteryLastKnown') : '', {
          channel: 'alerts',
          data: { type: 'friendAlert', friendId: id },
          identifier: `lowbat-${id}`,
        });
      } else {
        void notify(t('fa.batteryLow', { name: f.profile.name, pct: p.bat ?? 0 }), '', {
          channel: 'alerts',
          data: { type: 'friendAlert', friendId: id },
        });
      }
    }
  }

  /** One-shot arrival subscriptions are removed by the subscriber after they fire. */
  private onArrivalOnce(m: Incoming): void {
    try {
      const a = JSON.parse(fromUtf8(m.payload)) as {
        placeId?: string;
        kind: 'arrive' | 'leave' | 'drivingHome';
      };
      for (const sub of [...this.crews.doc.subscriptions.values()]) {
        if (sub.subscriber !== this.me.deviceId || sub.target !== m.sender || !sub.once) continue;
        if (a.kind !== 'drivingHome' && sub.placeId !== a.placeId) continue;
        const next = consumeOnce(sub, a.kind);
        if (next === sub) continue;
        if (next) this.crews.doc.subscriptions.set(sub.id, next);
        else this.crews.doc.subscriptions.delete(sub.id);
      }
    } catch {
      /* malformed payload: ignore */
    }
  }
}
