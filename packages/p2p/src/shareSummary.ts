import { DEFAULT_VISIBILITY, type StatsVisibility } from '@crewmap/shared/stats';
import { checkInAllowed, cleanOverride, driveAlongAllowed, resolveShareChain, type LocationShare, type SharingPolicy, type UserOverride } from './sharing';

/** Per-friend sharing mode (D56): any override field set = custom, else the friend follows the crew policies. */
export type ShareUserMode = 'crew' | 'custom';

export const shareUserMode = (ov: UserOverride | null | undefined): ShareUserMode => (ov && cleanOverride(ov) ? 'custom' : 'crew');

/** A stats group (a StatsVisibility field). */
export type StatsGroup = keyof StatsVisibility;

/**
 * May this (resolved: override ?? crew) policy reveal one stats group (D56)? Stats off hides every group; `trips`
 * follows the policy's Trips switch. Call it before sealing anything stats-derived.
 */
export function statsAllowed(pol: SharingPolicy, group: StatsGroup): boolean {
  if (!pol.stats) return false;
  if (group === 'trips') return pol.trips;
  return pol.statsVis[group] ?? DEFAULT_VISIBILITY[group];
}

/** What one friend actually receives, every override-able field resolved. */
export interface ShareSummary {
  location: LocationShare;
  speed: boolean;
  battery: boolean;
  driveAlong: boolean;
  stats: boolean;
  trips: boolean;
  statsVis: StatsVisibility;
  /** Gets my safety check-in alerts (D66). */
  checkIn: boolean;
  /** Gets my ride summary card after a drive (D88). */
  rideCard: boolean;
  /** The shown location only during my trips or convoys (that crew's trip-only setting). */
  tripOnly: boolean;
  /** Crew that grants the shown location (the most permissive one); null without a shared crew. */
  fromCrew: string | null;
  /** True when the shown location comes from the All Friends policy override rather than a crew default. */
  fromAllFriends?: boolean;
}

const RANK: Record<LocationShare, number> = { exact: 3, approx: 2, city: 1, hidden: 0 };
const VIS_KEYS = Object.keys(DEFAULT_VISIBILITY) as StatsGroup[];

/**
 * Each crew sends its own (individual override > All Friends > crew policy) data, so a friend in several crews sees
 * the most permissive of them. No shared crew = nothing is sent.
 */
export function shareSummary(
  crews: readonly { id: string; pol: SharingPolicy }[],
  ov: UserOverride | null | undefined,
  allFriendsOv?: UserOverride | null,
): ShareSummary {
  const off = Object.fromEntries(VIS_KEYS.map((k) => [k, false])) as unknown as StatsVisibility;
  const fromAll = allFriendsOv?.location !== undefined && ov?.location === undefined;
  const out: ShareSummary = {
    location: 'hidden',
    speed: false,
    battery: false,
    driveAlong: false,
    stats: false,
    trips: false,
    statsVis: off,
    checkIn: false,
    rideCard: false,
    tripOnly: false,
    fromCrew: null,
    ...(fromAll && crews.length > 0 ? { fromAllFriends: true } : {}),
  };
  for (const c of crews) {
    const p = resolveShareChain(c.pol, allFriendsOv, ov);
    if (out.fromCrew === null || RANK[p.location] > RANK[out.location]) {
      out.location = p.location;
      out.fromCrew = c.id;
      out.tripOnly = p.tripOnly === true;
    }
    out.speed ||= p.speed;
    out.battery ||= p.battery;
    out.driveAlong ||= driveAlongAllowed(p);
    out.stats ||= p.stats;
    out.trips ||= p.trips;
    out.checkIn ||= checkInAllowed(p, ov, allFriendsOv);
    out.rideCard ||= p.rideCard === true;
    for (const k of VIS_KEYS) out.statsVis[k] ||= p.statsVis[k] ?? DEFAULT_VISIBILITY[k];
  }
  return out;
}

/** Safest (most restrictive) policy override across crews, used when initializing an All Friends override without widening. */
export function floorOverrideFromCrews(crews: readonly SharingPolicy[]): UserOverride {
  if (crews.length === 0) return {};
  const location = crews.reduce<LocationShare>((acc, p) => (RANK[p.location] < RANK[acc] ? p.location : acc), crews[0]!.location);
  const statsVis = Object.fromEntries(
    VIS_KEYS.map((k) => [k, crews.every((p) => p.statsVis[k] ?? DEFAULT_VISIBILITY[k])]),
  ) as unknown as Partial<StatsVisibility>;
  return {
    location,
    speed: crews.every((p) => p.speed),
    battery: crews.every((p) => p.battery),
    driveAlong: crews.every((p) => driveAlongAllowed(p)),
    stats: crews.every((p) => p.stats),
    trips: crews.every((p) => p.trips),
    statsVis,
    checkIn: crews.every((p) => p.checkIn === true),
    rideCard: crews.every((p) => p.rideCard === true),
    tripOnly: crews.every((p) => p.tripOnly === true),
  };
}

/** Override that pins every field to what the friend sees now, so switching to Custom changes nothing by itself. */
export function customFromSummary(s: ShareSummary): UserOverride {
  return {
    location: s.location,
    speed: s.speed,
    battery: s.battery,
    driveAlong: s.driveAlong,
    stats: s.stats,
    trips: s.trips,
    statsVis: { ...s.statsVis },
    checkIn: s.checkIn,
    rideCard: s.rideCard,
    tripOnly: s.tripOnly,
  };
}
