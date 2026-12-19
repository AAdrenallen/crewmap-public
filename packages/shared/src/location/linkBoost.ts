import { haversineM, type LatLng } from '../geo';
import { IDLE_CADENCE } from './presenceCadence';

/** D135 tunables: home Wi-Fi boost and group hub proximity. */
export const LINK_BOOST = {
  /** A crewmate this close (fresh, precise fixes) is beside me: same place or same car. */
  nearM: 80,
  nearAccM: 50,
  nearFreshMs: 90_000,
  /** A housemate's fix at my home this recent keeps its link warm. */
  homeFreshMs: 30 * 60_000,
  /** Bulk catch-up (wide replay, doc state exchange, outbox) at most this often per home Wi-Fi stay. */
  bulkGapMs: 6 * 3600_000,
  /** How far back the home Wi-Fi bulk replay reaches. */
  bulkReplayS: 24 * 3600,
} as const;

export interface LinkPeer extends LatLng {
  id: string;
  acc: number;
  /** When the friend was last known to be there (presenceFreshAt). */
  freshAt: number;
}

export interface LinkInput {
  /** Settings: home Wi-Fi boost, group hub. */
  homeBoost: boolean;
  groupHub: boolean;
  /** On Wi-Fi right now (any other network = cellular behaviour, untouched). */
  wifi: boolean;
  /** My fix, null when unknown. */
  me: (LatLng & { acc: number }) | null;
  friends: readonly LinkPeer[];
  /** My saved places (only those flagged home count). */
  places: readonly (LatLng & { type: string; radiusM: number })[];
  now: number;
  /** Last bulk catch-up (ms), 0 = never. */
  lastBulkAt: number;
}

export interface LinkPlan {
  /** At a home place on Wi-Fi (D135 part 1). */
  homeWifi: boolean;
  /** Housemates whose direct links stay warm (empty unless homeWifi). */
  warm: string[];
  /** Crewmates beside me for the group hub (empty unless groupHub). */
  near: string[];
  /** Run the bulk catch-up now (only on home Wi-Fi). */
  bulk: boolean;
}

/** The home place I'm at (own places flagged home), or null. */
export function homeAt(me: LatLng, places: LinkInput['places']): (LatLng & { radiusM: number }) | null {
  return places.find((p) => (p.type === 'home' || p.type === 'home2') && haversineM(p, me) <= p.radiusM + IDLE_CADENCE.homeMarginM) ?? null;
}

/**
 * D135 link plan. Off home Wi-Fi it returns no warm links and no bulk sync, so cellular behaviour is unchanged; the
 * group hub's near list depends only on proximity and the setting (a car is on cellular).
 */
export function linkPlan(i: LinkInput): LinkPlan {
  const c = LINK_BOOST;
  const home = i.homeBoost && i.wifi && i.me ? homeAt(i.me, i.places) : null;
  const homeWifi = home !== null;
  const warm = home
    ? i.friends.filter((f) => i.now - f.freshAt <= c.homeFreshMs && haversineM(home, f) <= home.radiusM + IDLE_CADENCE.homeMarginM).map((f) => f.id)
    : [];
  const me = i.me;
  const near =
    i.groupHub && me && me.acc <= c.nearAccM
      ? i.friends.filter((f) => f.acc <= c.nearAccM && i.now - f.freshAt <= c.nearFreshMs && haversineM(me, f) <= c.nearM).map((f) => f.id)
      : [];
  return { homeWifi, warm: [...new Set(warm)].sort(), near: [...new Set(near)].sort(), bulk: homeWifi && i.now - i.lastBulkAt >= c.bulkGapMs };
}
