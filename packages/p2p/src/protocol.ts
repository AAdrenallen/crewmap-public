/**
 * Wire-level protocol version and capability flags, so builds of different ages (preview, dev, production) can share
 * a crew and degrade gracefully.
 *
 * Rules that keep this safe:
 * - The envelope byte (`ENVELOPE_VERSION`) only changes for incompatible crypto framing. Everything else is additive.
 * - Message kinds a build does not know are ignored (never acked, never an error). New fields in JSON payloads are
 *   ignored by older readers.
 * - Presence carries `pv` (protocol version) and `cp` (capability bitmask). Absent means a pre-capability build
 *   (protocol 1) that supports the baseline kinds only.
 */
export const PROTOCOL_VERSION = 17;

export const CAPS = {
  /** 'presence-precise' + 'sender-key' (per-friend precision). */
  precisePresence: 1,
  /** Text chat ('chat' kind). */
  chat: 2,
  /** Shared hazards ('hazards' kind). */
  hazards: 4,
  /** Place arrival / departure notifications ('arrival' kind). */
  arrivals: 8,
  /** Per-crew sharing policies (coarse presence, stripped fields). */
  sharingPolicy: 16,
  /** Drive-along sessions ('drive-along', 'presence-live', 'route-share'; protocol 3). */
  driveAlong: 32,
  /** "Ask for location" ('loc-request'; protocol 3). */
  locate: 64,
  /** Live, auto-updating ETA share ('eta-share'; protocol 3). */
  etaShare: 128,
  /** Viewer demand ('watch'; protocol 4): peers slow background presence while nobody has the app open. */
  viewerDemand: 256,
  /** Group drive ('drive-along' invites with a destination, 'dest' and 'arrive' ops; protocol 5). Builds with only driveAlong read a group invite as a plain one. */
  groupDrive: 512,
  /** Location asks ('where-ask': "where do you want me?" and one-time share requests; protocol 6, D47). */
  askWhere: 1024,
  /** Custom quips ('quip' + 'quip-blob'; protocol 7, D49). Older builds get the voice clip as a plain custom emote. */
  quips: 2048,
  /** Per-friend sharing overrides ('tier-key' + 'presence-tier'; protocol 8, D52). Older builds see the crew broadcast only. */
  userShare: 4096,
  /** Leaderboard aggregates ('stats-agg'; protocol 9, D56): counts and totals per period, no places. */
  statsAgg: 8192,
  /** Trip memories ('memory', 'memory-photo', 'memory-blob', 'memory-react'; protocol 10, D68). Older builds ignore them. */
  memories: 16384,
  /** SOS alerts ('sos'; protocol 11, D73). Older builds ignore the kind. */
  sos: 32768,
  /** Fair meeting point ('meetup': invite / join / decline / cancel / place; protocol 12, D86). Older builds ignore the kind. */
  meetup: 65536,
  /** Regroup gate ('regroup': start / here / onway / close; D90). Older builds ignore the kind. */
  regroup: 131072,
  /** Route / location chat cards ('chat' `att`) and followable drives ('eta-share' `poly`; D93). Older builds see the chat text and a plain ETA share. */
  routeCards: 262144,
  /** Crew music queue ('music': open / state / end / join / leave / add / remove; protocol 13, D92). Older builds ignore the kind. */
  musicQueue: 524288,
  /** Same-car co-pilot ('drive-along' ops copilot-on / off / sync / flag / stop; D107). Older builds drop the ops. */
  copilot: 1048576,
  /** Dead-zone micro-beacon ('beacon': SOS / check-in in 40 bytes sealed to one peer; protocol 15, D106). Only sent to peers that advertise it. */
  beacon: 2097152,
  /** Walkie-horn ('walkie': ephemeral voice clip / horn emote to the convoy; D110). Only sent to peers that advertise it. */
  walkie: 4194304,
  /** Ring my phone ('where-ask' op 'ring'). Only sent to peers that advertise it; older builds would drop it silently. */
  ring: 8388608,
  /** Presence on its own topic (protocol 16): used only once every member advertises it; older builds keep the circle topic. */
  presenceTopic: 16777216,
  /** Group relay hub (protocol 17, D135): 'hub-beat' / 'hub-ev' over direct links. Unknown = never in a group; keeps its own relays. */
  groupHub: 33554432,
  /** Ping crew (D139, 'where-ask' op 'ping'): a short alert to every crewmate. Peers without it get the data refresh only. */
  crewPing: 134217728,
} as const;

export type Capability = keyof typeof CAPS;

/** What a protocol-1 build (no `pv` / `cp` on the wire) is known to do. */
export const BASELINE_CAPS: Capability[] = ['precisePresence', 'hazards', 'arrivals'];

export const LOCAL_CAPS: Capability[] = ['precisePresence', 'chat', 'hazards', 'arrivals', 'sharingPolicy', 'driveAlong', 'locate', 'etaShare', 'viewerDemand', 'groupDrive', 'askWhere', 'quips', 'userShare', 'statsAgg', 'memories', 'sos', 'meetup', 'regroup', 'routeCards', 'musicQueue', 'copilot', 'beacon', 'walkie', 'ring', 'presenceTopic', 'groupHub', 'crewPing'];

export function capMask(caps: Capability[]): number {
  return caps.reduce((m, c) => m | CAPS[c], 0);
}

export const LOCAL_CAP_MASK = capMask(LOCAL_CAPS);

export const HIGH_CAPS: Record<string, number> = {};
export type HighCapability = keyof typeof HIGH_CAPS;

/** Fields every presence message carries. `cp2` is reserved for future capability bits past 2^30 (avoids 32-bit overflow). */
export const protocolStamp = (highMask = 0): { pv: number; cp: number; cp2?: number } =>
  highMask !== 0 ? { pv: PROTOCOL_VERSION, cp: LOCAL_CAP_MASK, cp2: highMask } : { pv: PROTOCOL_VERSION, cp: LOCAL_CAP_MASK };

export interface PeerProtocol {
  pv?: number;
  cp?: number;
  cp2?: number;
}

export function protocolOf(p: PeerProtocol | null | undefined): { version: number; known: boolean; caps: Set<Capability>; cp2: number } {
  if (!p) return { version: 0, known: false, caps: new Set(), cp2: 0 };
  if (typeof p.cp !== 'number') return { version: 1, known: true, caps: new Set(BASELINE_CAPS), cp2: 0 };
  const caps = new Set<Capability>();
  for (const [name, bit] of Object.entries(CAPS) as [Capability, number][]) if ((p.cp & bit) !== 0) caps.add(name);
  const cp2 = typeof p.cp2 === 'number' && Number.isFinite(p.cp2) ? p.cp2 >>> 0 : 0;
  return { version: typeof p.pv === 'number' ? p.pv : 2, known: true, caps, cp2 };
}

/**
 * Whether a peer supports a capability. `null` = not known yet (we have heard no presence from it): callers that
 * must not fail should treat that as "try", callers that want to hide a feature as "unavailable".
 */
export function peerSupports(p: PeerProtocol | null | undefined, cap: Capability): boolean | null {
  const info = protocolOf(p);
  return info.known ? info.caps.has(cap) : null;
}
