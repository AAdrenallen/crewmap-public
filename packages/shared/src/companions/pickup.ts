import { haversineM, type LatLng } from '../geo';

/**
 * D133 Pickup "I'm outside": when driving within ~150 m of a crewmate who asked for a pickup (`needRide`) or who is
 * standing at the active navigation destination, send one sealed "I'm here!" emote automatically and show a calm
 * approach banner (within ~600 m). Pure state machine: zero timers, zero extra network chatter.
 */
export const PICKUP = {
  /** Show the approach pill once within this distance (m) of the pickup crewmate. */
  approachM: 600,
  /** Send one sealed "I'm outside" note once within this distance (m). */
  outsideM: 150,
  /** A `needRide` emote counts as an active pickup request for this long. */
  requestTtlMs: 45 * 60_000,
  /** A friend within this distance (m) of the navigated destination counts as the destination friend. */
  destMatchM: 180,
  /** Must move farther than this (m) after a pickup before the same friend can re-arm. */
  rearmM: 400,
  /** Minimum gap between automatic "I'm outside" notes to the same friend. */
  cooldownMs: 20 * 60_000,
  /** Ignore friend presence older than this (stale pin is not where they are waiting). */
  maxFriendAgeMs: 15 * 60_000,
  /** Ignore own cached fix older than this (prevents firing on a previous trip's fix). */
  maxOwnFixAgeMs: 2 * 60_000,
  /** Ignore coarse own fixes (cell/Wi-Fi jitter must not trigger a premature "I'm outside"). */
  maxFixAccM: 80,
} as const;

export interface PickupFriend {
  id: string;
  lat: number;
  lng: number;
  /** Presence timestamp (ms epoch). */
  t: number;
  paused?: boolean;
}

export interface PickupEvalInput {
  fix: (LatLng & { accuracy: number; t?: number }) | null;
  driving: boolean;
  /** Passengers never send "I'm outside" for the car. */
  passenger: boolean;
  /** Active navigation destination, if navigating. */
  dest: LatLng | null;
  friends: readonly PickupFriend[];
  now: number;
}

export interface PickupCandidate {
  id: string;
  reason: 'needRide' | 'dest';
  distanceM: number;
  sent: boolean;
}

export interface PickupDecision {
  /** Closest pickup crewmate within `approachM` (for the calm approach banner), or null. */
  approach: PickupCandidate | null;
  /** Crewmates who just crossed inside `outsideM` and should receive one sealed `imHere` emote now. */
  notify: PickupCandidate[];
}

const validCoord = (p: LatLng): boolean =>
  Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

export class PickupWatcher {
  private readonly requests = new Map<string, number>();
  private readonly notified = new Map<string, { at: number; left: boolean }>();
  private readonly dismissed = new Set<string>();

  constructor(private readonly cfg: typeof PICKUP = PICKUP) {}

  /** Record a `needRide` pickup ask from `friendId`. */
  noteRequest(friendId: string, at: number): void {
    if (!friendId || !Number.isFinite(at)) return;
    this.requests.set(friendId, at);
    this.dismissed.delete(friendId);
    // A fresh explicit pickup request newer than the last notification re-arms that friend after cooldown or leaving.
    const prev = this.notified.get(friendId);
    if (prev && at > prev.at && (prev.left || at - prev.at >= this.cfg.cooldownMs)) this.notified.delete(friendId);
  }

  /** Clear a pickup request and suppress the approach pill until the driver leaves or gets a new request. */
  clearRequest(friendId: string): void {
    this.requests.delete(friendId);
    this.dismissed.add(friendId);
  }

  /** Whether any active `needRide` pickup requests are currently tracked (fast zero-alloc guard). */
  hasRequests(): boolean {
    return this.requests.size > 0;
  }

  /** Reset all state (sign-out / test reset). */
  reset(): void {
    this.requests.clear();
    this.notified.clear();
    this.dismissed.clear();
  }

  evaluate(input: PickupEvalInput): PickupDecision {
    const { fix, driving, passenger, dest, friends, now } = input;
    if (!Number.isFinite(now)) return { approach: null, notify: [] };
    // Prune expired requests & cooldowns even while parked so memory stays bounded.
    for (const [id, at] of this.requests) {
      if (now - at > this.cfg.requestTtlMs || now < at - 60_000) this.requests.delete(id);
    }
    for (const [id, st] of this.notified) {
      if (now - st.at > this.cfg.cooldownMs && st.left) this.notified.delete(id);
    }

    if (
      !fix ||
      !driving ||
      passenger ||
      !validCoord(fix) ||
      !Number.isFinite(fix.accuracy) ||
      fix.accuracy > this.cfg.maxFixAccM ||
      (fix.t !== undefined && (!Number.isFinite(fix.t) || now - fix.t > this.cfg.maxOwnFixAgeMs || fix.t - now > 60_000))
    ) {
      return { approach: null, notify: [] };
    }

    const validDest = dest && validCoord(dest) ? dest : null;
    const notify: PickupCandidate[] = [];
    let closest: PickupCandidate | null = null;

    for (const f of friends) {
      if (f.paused || !validCoord(f)) continue;
      if (now - f.t > this.cfg.maxFriendAgeMs || f.t - now > 5 * 60_000) continue;

      const distM = haversineM(fix, f);
      const prev = this.notified.get(f.id);
      if (distM >= this.cfg.rearmM) {
        this.dismissed.delete(f.id);
        if (prev) {
          prev.left = true;
          // Only expire a request that predates the notification; preserve a newer request sent after arrival.
          const reqAt = this.requests.get(f.id);
          if (reqAt !== undefined && reqAt <= prev.at) this.requests.delete(f.id);
          if (now - prev.at >= this.cfg.cooldownMs) this.notified.delete(f.id);
        }
      }

      const hasAsk = this.requests.has(f.id);
      const isDestFriend = validDest !== null && haversineM(validDest, f) <= this.cfg.destMatchM;
      if (!hasAsk && !isDestFriend) continue;

      const reason: 'needRide' | 'dest' = hasAsk ? 'needRide' : 'dest';
      const alreadySent = this.notified.has(f.id);

      let sentNow = false;
      if (distM <= this.cfg.outsideM && !alreadySent && !this.dismissed.has(f.id)) {
        this.notified.set(f.id, { at: now, left: false });
        sentNow = true;
        notify.push({ id: f.id, reason, distanceM: distM, sent: true });
      }

      if (distM <= this.cfg.approachM && !this.dismissed.has(f.id)) {
        const cand: PickupCandidate = { id: f.id, reason, distanceM: distM, sent: alreadySent || sentNow };
        if (!closest || cand.distanceM < closest.distanceM) closest = cand;
      }
    }

    return { approach: closest, notify };
  }
}
