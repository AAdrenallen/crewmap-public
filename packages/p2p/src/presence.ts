import type { Activity } from '@crewmap/shared/driving';
import { haversineM } from '@crewmap/shared/geo';
import type { Router, Incoming } from './router';
import type { DeviceIdentity } from './crypto/identity';
import { b64, concat, fromUtf8, sodium, unb64, utf8 } from './crypto/sodium';
import { openJson, sealJson } from './companions';
import { applyTripOnly, DEFAULT_SHARING, mergePresence, resolveShareChain, planPresence, presenceForView, type PresenceTier, type SharingPolicy, type UserOverride } from './sharing';
import { protocolStamp, type PeerProtocol } from './protocol';

/** What a phone shares about itself. Compact keys keep relay events small. */
export interface Presence extends PeerProtocol {
  lat: number;
  lng: number;
  /** accuracy, m */
  acc: number;
  /** speed m/s */
  spd: number | null;
  /** heading deg */
  hdg: number | null;
  act: Activity;
  /** battery %, charging */
  bat: number | null;
  chg: boolean;
  /** fix time */
  t: number;
  /**
   * Still phones (D128): when the phone last confirmed it is still at this fix (its location request or exit fence
   * would have reported a move). Optional: older builds ignore it and show the fix age.
   */
  seen?: number;
  /** 'p' precise, 'a' approximate (≈ 1–2 km grid), 'c' city-level (≈ 20 km grid). */
  prec: 'p' | 'a' | 'c';
  /** Navigating: destination ETA (epoch ms). */
  eta?: number;
  /** `eta` comes from the Waze / Google Maps navigation notification (traffic-aware). */
  etaSrc?: 'waze' | 'gmaps';
  /** Ghost mode marker: friends show "paused" and drop the last position. */
  ghost?: true;
  /** With `ghost`: hidden only because I'm not on a trip (trip-only sharing). Older builds just show paused. */
  off?: 'trip';
  /**
   * Points driven while offline: [lat, lng, t]. Sent by builds up to 2026-12-20, read by none; no longer sent (it
   * carried points recorded in ghost mode or before a trip to people who may not see those).
   */
  trail?: [number, number, number][];
  /** D134: final precise last-known fix broadcast when battery drops below 5% unplugged. */
  lowBatLastKnown?: true;
}

export interface SharingSettings {
  ghost: boolean;
  /** This crew's policy (absent = everything allowed). Applied before anything is sealed. */
  policy?: SharingPolicy;
  /** Per-friend overrides (D52), by deviceId. */
  overrides?: Readonly<Record<string, UserOverride>>;
  /** All-Friends-wide sharing override (beats crew policy, beaten by individual overrides). */
  allFriendsOverride?: UserOverride | null;
  /** A member's box key (tier keys are box-sealed to it). Members without one stay on the broadcast. */
  boxPkOf?: (deviceId: string) => Uint8Array | null;
  /** Whether a member reads tiers (capability `userShare`; unknown = yes). */
  canTier?: (deviceId: string) => boolean;
  /** On a drive or in a convoy (trip-only sharing). Absent = yes. */
  onTrip?: boolean;
  /** When true (no GPS fix yet), only transmit hidden/"paused" markers — never publish a dummy coordinate. */
  onlyHidden?: boolean;
}

/**
 * Publishes presence respecting ghost mode, the crew policy and per-friend overrides (D52). With no overrides: one
 * broadcast. Otherwise the broadcast carries the least any member may see, plus one 'presence-tier' event per richer
 * view, secretbox-sealed with a key only that tier's members have. The tier key is box-sealed to each member's own
 * key (not only the crew epoch key, which every member holds) and rotated when a tier's members change.
 */
export class PresencePublisher {
  private readonly tierKeys = new Map<string, { sig: string; key: Uint8Array }>();
  /** The hidden marker last sent, so a change of reason is announced again. Set before sending, dropped if nothing took it. */
  private ghostAnnounced: { why: 'ghost' | 'trip' } | null = null;
  /** Members told "paused" one by one and the reason they were told, so one is re-told only when their own reason
   *  changes: a re-send when someone else's view changes would time my trips to a crewmate who never sees them. */
  private readonly ghostTold = new Map<string, { why: 'ghost' | 'trip' }>();

  constructor(
    private readonly router: Router,
    private readonly members: () => string[],
  ) {}

  /**
   * Everything one call sends is sealed and handed to the router before the first `await`: settings changed while a
   * slow relay is still answering (ghost on, a friend restricted) can never be followed by a position planned under
   * the old ones.
   */
  async publish(raw: Presence, s: SharingSettings): Promise<void> {
    const friends = this.members();
    // Alone in this crew: nobody can read it, so the radio stays off.
    if (friends.length === 0) return;
    if (s.ghost) {
      this.ghostTold.clear();
      return this.announceGhost(raw.t, 'ghost');
    }
    const boxPkOf = s.boxPkOf ?? (() => null);
    const stamp = protocolStamp();
    const afOv = s.allFriendsOverride ?? null;
    const plan = planPresence(friends, s.policy ?? DEFAULT_SHARING, s.overrides ?? {}, (id) => (s.canTier?.(id) ?? true) && !!boxPkOf(id), s.onTrip ?? true, afOv);
    const base = presenceForView(raw, plan.base);
    const out: Promise<unknown>[] = [];
    if (base) {
      if (s.onlyHidden) return;
      this.ghostAnnounced = null;
      this.ghostTold.clear();
      out.push(this.router.broadcast('presence', utf8(JSON.stringify({ ...base, ...stamp }))));
    } else {
      // Hidden by their own override: always plain "paused" (never trip timing), and the rest of the crew is told
      // one by one so a per-crewmate setting never hides me from everyone else.
      const pol = s.policy ?? DEFAULT_SHARING;
      const always = new Set(friends.filter((f) => resolveShareChain(pol, afOv, s.overrides?.[f]).location === 'hidden'));
      if (plan.tiers.length === 0 && always.size === 0) return this.announceGhost(raw.t, plan.offTrip ? 'trip' : 'ghost');
      this.ghostAnnounced = null;
      const tiered = new Set(plan.tiers.flatMap((t) => t.members));
      const told = new Map<string, 'ghost' | 'trip'>();
      for (const f of friends) {
        if (tiered.has(f)) continue;
        // A member capped out of a tier (older build, no box key) is hidden only by someone else's override: no "paused".
        if (!always.has(f) && applyTripOnly(resolveShareChain(pol, afOv, s.overrides?.[f]), s.onTrip ?? true).location !== 'hidden') continue;
        told.set(f, !always.has(f) && plan.offTrip ? 'trip' : 'ghost');
      }
      for (const f of [...this.ghostTold.keys()]) if (!told.has(f)) this.ghostTold.delete(f);
      for (const [f, why] of told) {
        if (this.ghostTold.get(f)?.why === why) continue;
        const mark = { why };
        this.ghostTold.set(f, mark);
        const pk = boxPkOf(f);
        const msg = { ghost: true, t: raw.t, ...(why === 'trip' ? { off: 'trip' } : {}), ...stamp };
        // Sealed to them when they can open it; an older build or keyless member gets it plain (it says only "paused").
        const sealed = pk && (s.canTier?.(f) ?? true);
        out.push(
          this.router.sendToReach(f, 'presence', sealed ? sealJson(pk, msg) : utf8(JSON.stringify(msg))).then(({ reached }) => {
            if (!reached && this.ghostTold.get(f) === mark) this.ghostTold.delete(f);
          }),
        );
      }
    }
    if (!s.onlyHidden) {
      for (const tier of plan.tiers) {
        const p = presenceForView(raw, tier.view);
        if (!p) continue;
        const key = this.ensureTierKey(tier, boxPkOf, out);
        const sd = sodium();
        const nonce = sd.randombytes_buf(24);
        const box = sd.crypto_secretbox_easy(utf8(JSON.stringify({ ...p, ...stamp })), nonce, key);
        out.push(this.router.broadcast('presence-tier', concat(nonce, box)));
      }
    }
    for (const k of [...this.tierKeys.keys()]) if (!plan.tiers.some((t) => t.key === k)) this.tierKeys.delete(k);
    await Promise.all(out);
  }

  private async announceGhost(t: number, why: 'ghost' | 'trip'): Promise<void> {
    if (this.ghostAnnounced?.why === why) return;
    const mark = { why };
    this.ghostAnnounced = mark;
    const { reached } = await this.router.broadcastReach('presence', utf8(JSON.stringify({ ghost: true, t, ...(why === 'trip' ? { off: 'trip' } : {}), ...protocolStamp() })));
    if (!reached && this.ghostAnnounced === mark) this.ghostAnnounced = null;
  }

  private ensureTierKey(tier: PresenceTier, boxPkOf: (id: string) => Uint8Array | null, out: Promise<unknown>[]): Uint8Array {
    const sig = tier.members.join(',');
    const cur = this.tierKeys.get(tier.key);
    if (cur && cur.sig === sig) return cur.key;
    const key = sodium().randombytes_buf(32);
    this.tierKeys.set(tier.key, { sig, key });
    for (const f of tier.members) {
      const pk = boxPkOf(f);
      if (pk) out.push(this.router.sendTo(f, 'tier-key', sealJson(pk, { k: b64(key) })));
    }
    return key;
  }
}

export interface FriendPresence extends Presence {
  deviceId: string;
  receivedAt: number;
  /** Sender's clock when it was sent (absent in caches written before 2026-12-21). */
  sentAt?: number;
  via: Incoming['via'];
  /** Receiver-side, never sent: since when this friend has been reported at about this spot (fix time)... */
  stayFrom?: number;
  /** ...and the stay's anchor: its most precise position so far. */
  stayAt?: { lat: number; lng: number; prec: Presence['prec'] };
}

/**
 * Same-stay tolerance per precision of the coarser of anchor and update: precise fixes within 100 m (or their accuracy,
 * capped at 500 m); approximate cells (~2 km grid) only the same cell; city cells the same ~20 km cell.
 */
export { presenceFreshAt } from '@crewmap/shared/location';

export const STAY_TOL_M = { p: 100, a: 1500, c: 15_000 } as const;
const PREC_RANK = { p: 3, a: 2, c: 1 } as const;

/**
 * Start and anchor of the friend's current stay. Distances are measured from the anchor, not the previous update, so
 * slow movement (speed hidden by their sharing policy) cannot chain a stay along a drive. The approximate broadcast
 * and the precise tier of one fix never reset each other: the anchor keeps the more precise of the two.
 */
export function nextStay(
  prev: Pick<FriendPresence, 't' | 'stayFrom' | 'stayAt'> & { lat: number; lng: number; prec: Presence['prec'] } | undefined,
  p: Pick<Presence, 'lat' | 'lng' | 'acc' | 'spd' | 't' | 'prec'>,
): { stayFrom: number; stayAt: NonNullable<FriendPresence['stayAt']> } {
  const fresh = { stayFrom: p.t, stayAt: { lat: p.lat, lng: p.lng, prec: p.prec } };
  if (!prev) return fresh;
  const anchor = prev.stayAt ?? { lat: prev.lat, lng: prev.lng, prec: prev.prec };
  const from = prev.stayFrom ?? prev.t;
  if (p.spd !== null && p.spd >= 1) return fresh;
  const coarser = PREC_RANK[p.prec] < PREC_RANK[anchor.prec] ? p.prec : anchor.prec;
  const tol = coarser === 'p' ? Math.min(Math.max(STAY_TOL_M.p, p.acc), 500) : STAY_TOL_M[coarser];
  if (haversineM(anchor, p) > tol) return fresh;
  const finer = PREC_RANK[p.prec] > PREC_RANK[anchor.prec];
  return { stayFrom: Math.min(from, p.t), stayAt: finer ? fresh.stayAt : anchor };
}

/** A position with an older fix time than the pause, sent within this long after it, may be such a late tier; later it is news. */
const LATE_TIER_MS = 30_000;

interface Stamp {
  t: number;
  sentAt: number;
}
const stampOf = (t: number, m: Incoming): Stamp => ({ t: Math.min(t, m.receivedAt), sentAt: Math.min(m.sentAt, m.receivedAt) });

/**
 * Receives friends' presence. Precise updates win over approximate ones of the same time; two of the same time and
 * precision (the broadcast and a tier of one fix) are merged. Still reads the pre-D52 'sender-key' /
 * 'presence-precise' pair from older senders. `me` is needed to open tier keys (box-sealed to this device).
 */
export class PresenceBook {
  private readonly keys = new Map<string, Uint8Array>();
  /** Current and previous tier key per sender: a late durable copy of an old key must not lock out the new one. */
  private readonly tierKeys = new Map<string, Uint8Array[]>();
  private readonly latest = new Map<string, FriendPresence>();
  private readonly paused = new Set<string>();
  private readonly offTrip = new Set<string>();
  private readonly tierAt = new Map<string, number>();
  /**
   * Shown or paused, whatever order things arrive in. Two times count: the fix time `t` and the send time. A pause wins
   * unless it is the older one by both (a still phone pauses with an old fix time); a position wins when it was sent
   * later, except right after a pause with an older fix (builds before 2026-12-21 could seal a late tier after it). Both are capped at our receive
   * time, so a sender whose clock ran ahead and was corrected is not judged by the wrong clock.
   */
  private readonly ghostAt = new Map<string, Stamp>();
  /** Newest of each time over all positions accepted. */
  private readonly shownAt = new Map<string, Stamp>();
  private readonly tierSentAt = new Map<string, number>();
  private readonly listeners = new Set<(p: FriendPresence | { deviceId: string; ghost: true }) => void>();
  /** The newest tier update we could not open yet (its key arrives separately, possibly later on catch-up). */
  private readonly pendingTier = new Map<string, Incoming>();

  constructor(router: Router, me?: DeviceIdentity) {
    if (me) {
      router.on('tier-key', (m) => {
        const v = openJson(me, m.payload) as { k?: unknown } | null;
        if (!v || typeof v.k !== 'string') return;
        const k = unb64(v.k);
        const have = (this.tierKeys.get(m.sender) ?? []).filter((x) => b64(x) !== v.k);
        this.tierKeys.set(m.sender, [k, ...have].slice(0, 2));
        const waiting = this.pendingTier.get(m.sender);
        this.pendingTier.delete(m.sender);
        if (waiting) this.openSecret(waiting, this.tierKeys.get(m.sender), true);
      });
      router.on('presence-tier', (m) => this.openSecret(m, this.tierKeys.get(m.sender), true));
    }
    router.on('sender-key', (m) => {
      const { k } = JSON.parse(fromUtf8(m.payload)) as { k: string };
      this.keys.set(m.sender, unb64(k));
    });
    router.on('presence', (m) => {
      let p: Presence;
      try {
        p = JSON.parse(fromUtf8(m.payload)) as Presence;
      } catch {
        // A "paused" sealed to me alone (hidden by my crewmate's per-friend setting); others can't open it.
        const v = me ? (openJson(me, m.payload) as Presence | null) : null;
        if (!v?.ghost || typeof v.t !== 'number') return;
        p = v;
      }
      if (p.ghost) {
        // When a crew is tripOnly (off === 'trip') but this peer has a direct presence-tier override, ignore stale/same-fix broadcast ghost.
        // Their one publish sends the broadcast first, then the tier: a tier sent before this marker does not outlive it.
        if (p.off === 'trip' && (this.tierAt.get(m.sender) ?? -1) >= p.t && (this.tierSentAt.get(m.sender) ?? -1) >= m.sentAt) return;
        // Out-of-order durable replay: ignore a stale ghost older than a newer visible fix or newer ghost.
        const at = stampOf(p.t, m);
        const shown = this.shownAt.get(m.sender);
        if (shown ? at.sentAt < shown.sentAt && at.t <= shown.t : (this.latest.get(m.sender)?.t ?? -1) > p.t) return;
        const g = this.ghostAt.get(m.sender);
        if (g && at.sentAt < g.sentAt) return;
        this.ghostAt.set(m.sender, at);
        this.paused.add(m.sender);
        if (p.off === 'trip') this.offTrip.add(m.sender);
        else this.offTrip.delete(m.sender);
        this.latest.delete(m.sender);
        for (const l of this.listeners) l({ deviceId: m.sender, ghost: true });
        return;
      }
      this.accept(m, p);
    });
    router.on('presence-precise', (m) => this.openSecret(m, this.keys.get(m.sender), false));
  }

  private openSecret(m: Incoming, key: Uint8Array | Uint8Array[] | undefined, isTier: boolean): void {
    if (m.payload.length < 24 + 16) return;
    const keys = key === undefined ? [] : Array.isArray(key) ? key : [key];
    for (const k of keys) {
      let p: Presence;
      try {
        p = JSON.parse(fromUtf8(sodium().crypto_secretbox_open_easy(m.payload.subarray(24), m.payload.subarray(0, 24), k))) as Presence;
      } catch {
        continue;
      }
      if (isTier && p.t >= (this.tierAt.get(m.sender) ?? -1)) {
        this.tierAt.set(m.sender, p.t);
        this.tierSentAt.set(m.sender, m.sentAt);
      }
      this.accept(m, p);
      return;
    }
    // No key yet, or rotated away from us (moved down a tier) / its new key still on the way: keep the newest.
    if (isTier) this.keepPending(m);
  }

  private keepPending(m: Incoming): void {
    const cur = this.pendingTier.get(m.sender);
    if (!cur || cur.sentAt <= m.sentAt) this.pendingTier.set(m.sender, m);
  }

  private accept(m: Incoming, p: Presence): void {
    // Out-of-order durable replay: never resurrect a stale visible fix older than a newer ghost marker.
    const at = stampOf(p.t, m);
    const g = this.ghostAt.get(m.sender);
    if (g && (at.sentAt < g.sentAt || (at.t < g.t && at.sentAt < g.sentAt + LATE_TIER_MS))) return;
    const shown = this.shownAt.get(m.sender);
    this.shownAt.set(m.sender, shown ? { t: Math.max(shown.t, at.t), sentAt: Math.max(shown.sentAt, at.sentAt) } : at);
    this.paused.delete(m.sender);
    this.offTrip.delete(m.sender);
    const prev = this.latest.get(m.sender);
    const rank = { p: 3, a: 2, c: 1 } as const;
    if (prev && (prev.t > p.t || (prev.t === p.t && rank[prev.prec] > rank[p.prec]))) return;
    let fp: FriendPresence = { ...p, deviceId: m.sender, receivedAt: m.receivedAt, sentAt: m.sentAt, via: m.via };
    // Same fix through the broadcast and a tier: keep the fields either one carried.
    if (prev && prev.t === p.t && prev.prec === p.prec) fp = mergePresence<FriendPresence>(fp, prev)!;
    // Same fix re-sent by a still phone: keep the latest check-in, whatever order the copies arrive in.
    if (prev && prev.t === p.t && (prev.seen ?? 0) > (fp.seen ?? 0)) fp.seen = prev.seen;
    // The precise channel's payload has no protocol stamp: keep what the approximate one told us.
    if (fp.cp === undefined && prev?.cp !== undefined) {
      fp.cp = prev.cp;
      if (prev.pv !== undefined) fp.pv = prev.pv;
    }
    Object.assign(fp, nextStay(prev, fp));
    this.latest.set(m.sender, fp);
    for (const l of this.listeners) l(fp);
  }

  get(deviceId: string): FriendPresence | null {
    return this.latest.get(deviceId) ?? null;
  }

  isPaused(deviceId: string): boolean {
    return this.paused.has(deviceId);
  }

  /** Paused only because they're not on a trip (their trip-only sharing). */
  isOffTrip(deviceId: string): boolean {
    return this.offTrip.has(deviceId);
  }

  all(): FriendPresence[] {
    return [...this.latest.values()];
  }

  /** Pre-load last-known presences from local cache so the map never flashes empty before relays reply. */
  hydrate(entries: readonly FriendPresence[], now = Date.now(), maxAgeMs = 24 * 3600_000): void {
    for (const fp of entries) {
      if (!fp || typeof fp.deviceId !== 'string' || typeof fp.t !== 'number' || now - fp.t > maxAgeMs) continue;
      const prev = this.latest.get(fp.deviceId);
      if (prev && fp.t <= prev.t) continue;
      this.latest.set(fp.deviceId, fp);
      if (!this.shownAt.has(fp.deviceId)) this.shownAt.set(fp.deviceId, { t: fp.t, sentAt: Math.min(fp.sentAt ?? fp.receivedAt, fp.receivedAt) });
    }
  }

  /** Persistable snapshot of non-ghost presences (capped to recent 24 h). */
  snapshot(now = Date.now(), maxAgeMs = 24 * 3600_000): FriendPresence[] {
    return [...this.latest.values()].filter((p) => now - p.t <= maxAgeMs);
  }

  on(cb: (p: FriendPresence | { deviceId: string; ghost: true }) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

/**
 * Battery rides every presence; it publishes on its own only when friends would act on it: the charger was plugged
 * or unplugged, or the level fell through a low-battery line. Ordinary drain rides the normal cadence (a 2 % step
 * used to republish ~50 times per discharge, and on every climb while charging). At most once per this gap.
 */
export const BATTERY_PUBLISH_GAP_MS = 60_000;
export const BATTERY_ALERT_PCT = [20, 10, 5] as const;

export function batteryChanged(
  prev: { level: number | null; charging: boolean } | null,
  cur: { level: number | null; charging: boolean },
): boolean {
  if (!prev) return false;
  if (prev.charging !== cur.charging) return true;
  if (cur.charging || cur.level === null) return false;
  if (prev.level === null) return true;
  const was = prev.level;
  const now = cur.level;
  return BATTERY_ALERT_PCT.some((line) => was > line && now <= line);
}

/**
 * D134: Low-battery last-known broadcast latch (< 5% unplugged). Fires once per discharge so the phone sends one
 * final precise fix before dying; re-arms only when charging resumes or battery climbs to >= 10%.
 */
export const LOW_BAT_LAST_KNOWN = {
  triggerPct: 5,
  rearmPct: 10,
} as const;

export class LowBatLastKnownLatch {
  private armed = true;

  update(b: { level: number | null; charging: boolean }): boolean {
    if (b.charging) {
      this.armed = true;
      return false;
    }
    if (b.level === null || !Number.isFinite(b.level)) return false;
    if (b.level >= LOW_BAT_LAST_KNOWN.rearmPct) {
      this.armed = true;
      return false;
    }
    if (this.armed && b.level < LOW_BAT_LAST_KNOWN.triggerPct) {
      this.armed = false;
      return true;
    }
    return false;
  }

  reset(): void {
    this.armed = true;
  }
}
