import { minVis, type RideCardVis } from '@crewmap/shared/driving';
import { resolveShareChain, SHARE_CELL_M, type SharingPolicy, type UserOverride } from './sharing';
import { statsAllowed } from './shareSummary';

/**
 * What one recipient may see on a ride card: the D56 stats gate per field group; the route follows their location
 * precision (exact = full route, approx/city = snapped to that grid, hidden = none).
 */
export function rideCardVis(eff: SharingPolicy): RideCardVis {
  return {
    distance: statsAllowed(eff, 'distance'),
    topSpeed: statsAllowed(eff, 'topSpeed'),
    score: statsAllowed(eff, 'score'),
    events: statsAllowed(eff, 'events'),
    route: statsAllowed(eff, 'trips') && eff.location !== 'hidden',
    cellM: eff.location === 'approx' || eff.location === 'city' ? SHARE_CELL_M[eff.location] : 0,
  };
}

export type RideCardTarget = { kind: 'crew'; crewId: string; vis: RideCardVis } | { kind: 'friend'; friendId: string; vis: RideCardVis };

/**
 * Where a finished drive's card goes (D88). A member gets it when their effective setting (override ?? crew) is on
 * and stats allow at least distance; a member my location is hidden from gets no card. If every other member of the
 * crew qualifies at the same location precision, one crew-thread card carries the fields all of them may see;
 * otherwise each qualifying member gets their own 1:1 card (sealed to them) at their own precision.
 */
export function planRideCards(
  crews: readonly { id: string; members: readonly string[]; policy: SharingPolicy }[],
  me: string,
  overrides: Readonly<Record<string, UserOverride>>,
  allFriendsOv: UserOverride | null = null,
): RideCardTarget[] {
  const out: RideCardTarget[] = [];
  const done = new Set<string>();
  for (const c of crews) {
    const others = c.members.filter((m) => m !== me);
    const ok = others
      .map((m) => ({ m, eff: resolveShareChain(c.policy, allFriendsOv, overrides[m]) }))
      .filter((x) => x.eff.rideCard === true && x.eff.location !== 'hidden' && rideCardVis(x.eff).distance);
    if (!ok.length) continue;
    if (ok.length === others.length && new Set(ok.map((x) => x.eff.location)).size === 1) {
      out.push({ kind: 'crew', crewId: c.id, vis: minVis(ok.map((x) => rideCardVis(x.eff))) });
      for (const x of ok) done.add(x.m);
    } else {
      for (const x of ok) {
        if (done.has(x.m)) continue;
        done.add(x.m);
        out.push({ kind: 'friend', friendId: x.m, vis: rideCardVis(x.eff) });
      }
    }
  }
  return out;
}

