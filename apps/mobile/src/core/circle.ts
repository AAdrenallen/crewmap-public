import { platform } from '@crewmap/platform';
import {
  absorbLog,
  acceptJoinRequest,
  CircleAdmin,
  needsRekey,
  keepsBoxKeys,
  noteJoinAsk,
  pinBoxKeys,
  type BoxPins,
  opHash,
  outranks,
  type JoinAsks,
  reissueLost,
  createInvite,
  decodeInvite,
  DEFAULT_PUBLIC_RELAYS,
  encodeInvite,
  exportIdentity,
  generateIdentity,
  importIdentity,
  initSodium,
  inviteTopics,
  b64,
  unb64,
  publishSealedCounted,
  publishJoinCode,
  retractJoinCode,
  generateJoinCode,
  JOIN_CODE_MAX_LIVE,
  JOIN_CODE_TTL_MS,
  JOIN_FLOW,
  openInviteShare,
  type PublishedCode,
  replay,
  runJoin,
  signInviteShare,
  subscribeSealed,
  type CircleOp,
  type CircleState,
  type DeviceIdentity,
  type InviteShare,
  type InviteToken,
  type JoinPhase,
  type PendingInvite,
  type RelayPool,
  type StoredInviteV1,
} from '@crewmap/p2p';
import { deleteCircleData, kvGet, kvSet, loadCircleOps, saveCircleOps } from './db';
import { keepStoredIdentity } from './identityBinding';

const IDENTITY_KEY = 'crewmap.identity.v1';
/** D137: written to app storage (wiped on uninstall) once the Keychain identity is bound to this install. */
const IDENTITY_BOUND_KEY = 'identityBound';

export async function loadOrCreateIdentity(): Promise<DeviceIdentity> {
  await initSodium(platform.sodium);
  const stored = await platform.keys.get(IDENTITY_KEY);
  const bound = (await kvGet<boolean>(IDENTITY_BOUND_KEY, false)) === true;
  const hasAppData = (await kvGet<unknown>('profile', null)) !== null || (await kvGet<unknown>('crews.v2', null)) !== null;
  if (stored && keepStoredIdentity(bound, hasAppData)) {
    if (!bound) await kvSet(IDENTITY_BOUND_KEY, true);
    return importIdentity(stored);
  }
  const id = generateIdentity();
  await platform.keys.set(IDENTITY_KEY, exportIdentity(id));
  await kvSet(IDENTITY_BOUND_KEY, true);
  return id;
}

export async function deleteIdentity(): Promise<void> {
  await platform.keys.remove(IDENTITY_KEY);
}

/** Stored pending invite. D137 adds the per-invite box key pair (crew-level invites any inviter can answer). */
type StoredInvite = StoredInviteV1 & { boxPk?: string; boxSk?: string };
export const invitesKey = (circleId: string) => `invites:${circleId}`;
const codesKey = (circleId: string) => `joinCodes:${circleId}`;
const pinsKey = (circleId: string) => `boxPins:${circleId}`;

/** Crews this phone asked to join (packages/p2p JoinAsks): only those may arrive through the mailbox. */
const JOIN_ASKS = 'joinAsks.v1';
export const joinAsks = (): Promise<JoinAsks> => kvGet<JoinAsks>(JOIN_ASKS, {});
export async function rememberJoinAsk(circleId: string, g?: string): Promise<void> {
  await kvSet(JOIN_ASKS, noteJoinAsk(await joinAsks(), circleId, Date.now(), g));
}
async function forgetJoinAsk(circleId: string): Promise<void> {
  const { [circleId]: _, ...rest } = await joinAsks();
  await kvSet(JOIN_ASKS, rest);
}

/** Relays a short code is published on and looked up from: the joiner has no hints yet, so always include the public set. */
export const codeRelays = (relays: string[]): string[] => [...new Set([...relays, ...DEFAULT_PUBLIC_RELAYS])];

/** The device mailbox (shared by all crews, see Crews) as one crew uses it to propagate its membership log. */
export interface CrewMail {
  sendLog(to: { boxPk: string }, circleId: string, ops: CircleOp[], now: number): Promise<boolean>;
  requestLog(admin: { boxPk: string }, circleId: string, fromSeq: number, now: number): Promise<boolean>;
  shareInvite?(to: { boxPk: string }, share: InviteShare, now: number): Promise<boolean>;
}

const toPending = (inv: StoredInvite): PendingInvite => ({
  inviteId: inv.inviteId,
  secret: unb64(inv.secret),
  expiresAt: inv.expiresAt,
  used: inv.used,
  ...(inv.boxPk && inv.boxSk ? { boxPk: unb64(inv.boxPk), boxSk: unb64(inv.boxSk) } : {}),
});

/** Owner or admin (incl. D137 invite-only admins): may create invites and answer joins. */
export const canInvite = (st: CircleState | null, deviceId: string): boolean => {
  const r = st?.members.get(deviceId)?.role;
  return r === 'owner' || r === 'admin';
};

/**
 * One crew: membership log (persisted), derived state with epoch keys, invites (QR / one-time link), membership
 * propagation through the device mailbox, and weekly key rotation.
 */
export class CircleManager {
  ops: CircleOp[] = [];
  state: CircleState | null = null;
  private inviteSubs = new Map<string, { close(): void }>();
  /** Listened invites by id: one object per invite, so "spent" seen in the log reaches the listener (D137). */
  private readonly pendings = new Map<string, PendingInvite>();
  private readonly revokedInvites = new Set<string>();
  /** Box keys seen in this crew (p2p BoxPins): a log that changes one is refused. */
  private pins: BoxPins = {};
  private readonly listeners = new Set<(st: CircleState | null) => void>();
  /** D137 progress of a running join, for the Diagnostics log and the join screen. */
  onJoinPhase: ((p: JoinPhase) => void) | null = null;

  constructor(
    readonly me: DeviceIdentity,
    private readonly pool: RelayPool,
    private readonly mail: () => CrewMail | null,
    private readonly relays: () => string[] = () => DEFAULT_PUBLIC_RELAYS,
  ) {}

  onChange(cb: (st: CircleState | null) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }

  /** Owner or admin: full admin rights (remove, rename) unless promoted only to invite (D137). */
  get isAdmin(): boolean {
    const m = this.state?.members.get(this.me.deviceId);
    return m?.role === 'owner' || (m?.role === 'admin' && m.scope !== 'invite');
  }

  /** May create invites and answer join requests (owner, admin, D137 inviter). */
  get canInvite(): boolean {
    return canInvite(this.state, this.me.deviceId);
  }

  get isOwner(): boolean {
    return !!this.state && this.state.ownerId === this.me.deviceId;
  }

  async load(circleId: string): Promise<void> {
    this.ops = await loadCircleOps(circleId);
    this.state = this.ops.length ? replay(this.ops, this.me) : null;
    this.pins = await kvGet<BoxPins>(pinsKey(circleId), {});
    if (this.state) this.pins = pinBoxKeys(this.pins, this.state);
    this.emit();
  }

  /** Listen for this crew's pending invites (our own and those other inviters shared with us). */
  async startNetwork(): Promise<void> {
    if (!this.state || !this.canInvite) return;
    for (const inv of await kvGet<StoredInvite[]>(invitesKey(this.state.circleId), [])) if (!inv.used && inv.expiresAt > Date.now()) this.listenInvite(inv);
  }

  stop(): void {
    for (const s of this.inviteSubs.values()) s.close();
    this.inviteSubs.clear();
    this.pendings.clear();
    this.revokedInvites.clear();
  }

  async create(name: string, myName: string): Promise<void> {
    this.ops = new CircleAdmin(this.me).create(name.trim() || 'Crew', myName, Date.now());
    await this.commit();
  }

  /** New one-time invite: returns the `crewmap://join#…` link (also shown as a QR code). Any inviter can answer it (D137). */
  async invite(ttlMs?: number): Promise<{ link: string; token: InviteToken }> {
    if (!this.state || !this.canInvite) throw new Error('not an inviter');
    const key = invitesKey(this.state.circleId);
    const { token, pending } = createInvite(this.state, this.me, Date.now(), this.relays().slice(0, 3), ttlMs);
    const stored: StoredInvite = {
      inviteId: pending.inviteId,
      secret: b64(pending.secret),
      expiresAt: pending.expiresAt,
      used: false,
      boxPk: b64(pending.boxPk!),
      boxSk: b64(pending.boxSk!),
    };
    await kvSet(key, [...(await kvGet<StoredInvite[]>(key, [])).filter((i) => i.expiresAt > Date.now()), stored]);
    this.listenInvite(stored);
    void this.shareInvites([pending]).catch(() => undefined);
    return { link: encodeInvite(token), token };
  }

  /** D137: seal pending invites to every other inviter (or only `only`), so any of them can answer a join. */
  private async shareInvites(pendings: PendingInvite[], only?: string): Promise<void> {
    const mail = this.mail();
    const st = this.state;
    if (!mail?.shareInvite || !st) return;
    const to = [...st.members.values()].filter((m) => m.deviceId !== this.me.deviceId && (m.role === 'owner' || m.role === 'admin') && (!only || m.deviceId === only));
    for (const p of pendings) {
      const share = signInviteShare(st, this.me, p);
      if (!share) continue;
      await Promise.all(to.map((m) => mail.shareInvite!(m, share, Date.now())));
    }
  }

  /** D137: a pending invite another inviter shared with us (checked: signed by a current owner/admin, unexpired). */
  async receiveShare(share: InviteShare): Promise<void> {
    if (!this.state) return;
    const p = openInviteShare(this.state, this.me.deviceId, share, Date.now());
    if (!p || this.revokedInvites.has(p.inviteId)) return;
    if (this.ops.some((o) => o.body.type === 'add' && o.body.inviteId === p.inviteId)) return;
    const key = invitesKey(this.state.circleId);
    const all = await kvGet<StoredInvite[]>(key, []);
    if (all.some((i) => i.inviteId === p.inviteId)) return;
    const stored: StoredInvite = { inviteId: p.inviteId, secret: share.secret, expiresAt: p.expiresAt, used: false, boxPk: share.boxPk, boxSk: share.boxSk };
    await kvSet(key, [...all.filter((i) => i.expiresAt > Date.now()), stored]);
    this.listenInvite(stored);
  }

  /**
   * Short code (D34): a one-time invite with selectable expiry (`ttlMs`, default 10 min), sealed under the code
   * and published on the relays. At most JOIN_CODE_MAX_LIVE live codes per crew.
   */
  async codeInvite(ttlMs = JOIN_CODE_TTL_MS): Promise<{ code: string; expiresAt: number }> {
    if (!this.state) throw new Error('no circle');
    const key = codesKey(this.state.circleId);
    const live = (await kvGet<PublishedCode[]>(key, [])).filter((c) => c.expiresAt > Date.now());
    if (live.length >= JOIN_CODE_MAX_LIVE) throw new Error('too many codes');
    const { link, token } = await this.invite(ttlMs);
    const pub = await publishJoinCode(this.pool, codeRelays(this.relays()), generateJoinCode(), token.i, link, Date.now(), undefined, ttlMs);
    // Re-read after network publish so concurrent revokeCode / handleJoin changes are never overwritten.
    const freshLive = (await kvGet<PublishedCode[]>(key, [])).filter((c) => c.expiresAt > Date.now() && c.code !== pub.code);
    await kvSet(key, [...freshLive, pub]);
    return { code: pub.code, expiresAt: pub.expiresAt };
  }

  /** Currently active (unexpired) join codes for this crew. */
  async activeCodes(): Promise<{ code: string; expiresAt: number }[]> {
    if (!this.state) return [];
    const key = codesKey(this.state.circleId);
    const live = (await kvGet<PublishedCode[]>(key, [])).filter((c) => c.expiresAt > Date.now());
    return live.map((c) => ({ code: c.code, expiresAt: c.expiresAt }));
  }

  /** Force-expire a live join code immediately: invalidates its one-time invite locally and retracts it from relays (NIP-09). */
  async revokeCode(code: string): Promise<void> {
    if (!this.state) return;
    const circleId = this.state.circleId;
    const cKey = codesKey(circleId);
    const all = await kvGet<PublishedCode[]>(cKey, []);
    const hit = all.find((c) => c.code === code);
    if (!hit) return;
    // Immediately revoke in memory and close subscription BEFORE any KV writes so no in-flight join can slip through.
    this.revokedInvites.add(hit.inviteId);
    this.inviteSubs.get(hit.inviteId)?.close();
    this.inviteSubs.delete(hit.inviteId);
    this.pendings.delete(hit.inviteId);
    await kvSet(cKey, all.filter((c) => c.code !== code && c.expiresAt > Date.now()));
    await this.markUsed(circleId, [hit.inviteId]);
    await retractJoinCode(this.pool, codeRelays(this.relays()), hit).catch(() => undefined);
  }

  /** Once its invite is used, pull the code's sealed link off the relays (best effort; the invite is already spent). */
  private async retractCode(circleId: string, inviteId: string): Promise<void> {
    const key = codesKey(circleId);
    const all = await kvGet<PublishedCode[]>(key, []);
    const hit = all.find((c) => c.inviteId === inviteId);
    if (!hit) return;
    await kvSet(key, all.filter((c) => c !== hit && c.expiresAt > Date.now()));
    await retractJoinCode(this.pool, codeRelays(this.relays()), hit);
  }

  private async markUsed(circleId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    for (const id of ids) {
      const p = this.pendings.get(id);
      if (p) p.used = true;
    }
    const key = invitesKey(circleId);
    await kvSet(key, (await kvGet<StoredInvite[]>(key, [])).map((i) => (ids.includes(i.inviteId) ? { ...i, used: true } : i)));
  }

  private listenInvite(inv: StoredInvite): void {
    if (this.inviteSubs.has(inv.inviteId)) return;
    const pending = toPending(inv);
    this.pendings.set(inv.inviteId, pending);
    const topics = inviteTopics(pending.secret);
    const sub = subscribeSealed(this.pool, this.relays(), topics.request, Math.floor(Date.now() / 1000) - 86_400, (sealed) => {
      void this.handleJoin(pending, sealed);
    });
    // Close at expiry (+1 min for late retries): one subscription per live invite, never more.
    const timer = setTimeout(() => this.unlisten(inv.inviteId), Math.max(0, inv.expiresAt - Date.now()) + 60_000);
    this.inviteSubs.set(inv.inviteId, { close: () => { clearTimeout(timer); sub.close(); } });
  }

  private unlisten(id: string): void {
    this.inviteSubs.get(id)?.close();
    this.inviteSubs.delete(id);
    this.pendings.delete(id);
  }

  /**
   * Answer one join request. Every authentic request gets a reply (D137): admit, re-send the log to someone already a
   * member (a retry, a second inviter, a reinstall that kept its id), or a sealed refusal (removed device, spent or
   * expired invite) so the joiner stops waiting. The listener stays open until the invite expires (or the app stops)
   * so late retries of the admitted joiner are answered too; anyone else gets 'used'.
   */
  private opChain: Promise<unknown> = Promise.resolve();
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.catch(() => undefined);
    return next;
  }

  private handleJoin(pending: PendingInvite, sealed: Uint8Array): Promise<void> {
    return this.serialize(async () => {
      const st = this.state;
      if (!st || !this.canInvite || this.revokedInvites.has(pending.inviteId)) return;
      let res: ReturnType<typeof acceptJoinRequest>;
      try {
        res = acceptJoinRequest(st, this.me, pending, sealed, Date.now());
      } catch {
        return;
      }
      if (res.status === 'admit') {
        this.ops = [...this.ops, ...res.ops];
        await this.commit();
        await this.markUsed(st.circleId, [pending.inviteId]);
        void this.retractCode(st.circleId, pending.inviteId).catch(() => undefined);
      }
      await publishSealedCounted(this.pool, this.relays(), inviteTopics(pending.secret).reply, res.reply, JOIN_FLOW.ttlS);
      // Send the full signed log to the new member's device mailbox too so they auto-adopt the crew even if they missed topics.reply.
      if (res.status === 'admit') await this.propagate(true);
    });
  }

  /** Joiner side: send the request (retried every 15 s) and wait up to 10 min for any inviter's reply (D137 progress). */
  async join(link: string, myName: string, adopted?: () => CircleState | null, have: () => CircleOp[] = () => []): Promise<void> {
    const token = decodeInvite(link);
    if (token.e < Date.now()) throw new Error('invite expired');
    const relays = [...new Set([...(token.r.length ? token.r : []), ...this.relays()])];
    const st = await runJoin({ pool: this.pool, relays, token, me: this.me, name: myName, onPhase: (p) => this.onJoinPhase?.(p), adopted });
    // Already in this crew: the reply merges into our log instead of replacing it.
    const mine = have();
    const merged = mine.length ? absorbLog(mine, st.ops, this.me) : st.ops;
    this.ops = Array.isArray(merged) ? merged : mine;
    await this.commit();
  }

  async remove(deviceId: string): Promise<void> {
    if (!this.state || !this.isAdmin) throw new Error('not an admin');
    this.ops = [...this.ops, ...new CircleAdmin(this.me).remove(this.state, deviceId, Date.now())];
    await this.commit();
    // The whole log: a phone on a forked branch cannot use a tail.
    await this.propagate(true);
  }

  /** Leaving admin or inviter removes itself (every build accepts an admin removing itself), so keys rotate for the rest. */
  async leaveAsAdmin(): Promise<void> {
    if (!this.state || !this.canInvite || this.isOwner) return;
    // Only the remove: the rotation op CircleAdmin appends would be signed by a device no longer in the crew, which
    // replay rejects. The owner's weekly rotation (or the next membership change) re-keys.
    this.ops = [...this.ops, new CircleAdmin(this.me).remove(this.state, this.me.deviceId, Date.now())[0]!];
    await this.propagate();
  }

  /** D137: the owner lets a member invite (and answer joins) or takes it back. */
  async setInviter(deviceId: string, on: boolean): Promise<void> {
    const st = this.state;
    if (!st || !this.isOwner) throw new Error('not the owner');
    const m = st.members.get(deviceId);
    if (!m || m.role === 'owner') return;
    if (on === (m.role === 'admin')) return;
    // Full admins keep their rights: the inviter toggle only demotes invite-only admins.
    if (!on && m.scope !== 'invite') return;
    this.ops = [...this.ops, ...new CircleAdmin(this.me).setRole(st, deviceId, on ? 'admin' : 'member', Date.now(), on ? 'invite' : undefined)];
    await this.commit();
    await this.propagate(!on);
    if (on) {
      const live = (await kvGet<StoredInvite[]>(invitesKey(st.circleId), [])).filter((i) => !i.used && i.expiresAt > Date.now() && i.boxSk);
      await this.shareInvites(live.map(toPending), deviceId);
    }
  }

  /** Admins rename the crew for everyone (a signed log op). */
  async rename(name: string): Promise<void> {
    if (!this.state || !this.isAdmin || !name.trim()) return;
    this.ops = [...this.ops, ...new CircleAdmin(this.me).rename(this.state, name.trim(), Date.now())];
    await this.commit();
    await this.propagate();
  }

  /** Key rotation by the owner: weekly (limits how long a stolen epoch key is useful), and at once when someone left. */
  async rotateIfStale(): Promise<void> {
    if (!this.state || this.state.ownerId !== this.me.deviceId) return;
    const lastEpoch = [...this.ops].reverse().find((o) => o.body.type === 'epoch');
    const ageMs = lastEpoch ? Date.now() - lastEpoch.at : Infinity;
    const futureDated = lastEpoch ? lastEpoch.at > Date.now() + 86_400_000 : false;
    if (lastEpoch && !futureDated && ageMs < 7 * 86_400_000 && !needsRekey(this.ops) && !this.state.lockedOut) return;
    this.ops = [...this.ops, ...new CircleAdmin(this.me).rotate(this.state, Date.now())];
    await this.commit();
    await this.propagate();
  }

  /** Forget the crew on this phone: its log, doc and invites (an admin removal rotates keys for everyone else). */
  async forget(): Promise<void> {
    const id = this.state?.circleId;
    this.stop();
    this.state = null;
    this.ops = [];
    if (id) {
      await deleteCircleData(id);
      await kvSet(invitesKey(id), []);
      await kvSet(codesKey(id), []);
      await kvSet(pinsKey(id), {});
    }
    this.pins = {};
    this.emit();
  }

  /** Adopt a crew directly from a full signed membership log delivered via device mailbox. */
  async loadFromOps(received: CircleOp[]): Promise<boolean> {
    if (received.length === 0) return false;
    try {
      const st = replay(received, this.me);
      if (!st.members.has(this.me.deviceId)) return false;
      this.ops = received;
      await this.commit();
      return this.state !== null;
    } catch {
      return false;
    }
  }

  /** Inviters re-send the full signed membership log to every member's mailbox so any peer who missed a join reply recovers automatically. */
  async resyncMembers(): Promise<void> {
    if (!this.state || !this.canInvite) return;
    await this.propagate(true);
  }

  /** Send the log tail (or full log on join/resync) to every current member's mailbox. */
  private async propagate(full = false): Promise<void> {
    const mail = this.mail();
    const st = this.state;
    if (!st || !mail) return;
    const payload = full ? this.ops : this.ops.slice(-12);
    await Promise.all(
      [...st.members.values()].filter((m) => m.deviceId !== this.me.deviceId).map((m) => mail.sendLog(m, st.circleId, payload, Date.now())),
    );
  }

  private readonly logReqAt = new Map<string, number>();
  private lastOutrankPushAt = 0;

  async answerLogRequest(from: string, fromSeq: number): Promise<void> {
    if (!this.state || !this.canInvite) return;
    const m = this.state.members.get(from);
    if (!m) return;
    const now = Date.now();
    if (now - (this.logReqAt.get(from) ?? 0) < 60_000) return;
    this.logReqAt.set(from, now);
    if (this.logReqAt.size > 64) {
      const oldest = this.logReqAt.keys().next().value;
      if (oldest !== undefined) this.logReqAt.delete(oldest);
    }
    await this.mail()?.sendLog(m, this.state.circleId, this.ops.slice(Math.max(0, fromSeq)), now);
  }

  absorb(received: CircleOp[]): Promise<void> {
    return this.serialize(async () => {
      const r = absorbLog(this.ops, received, this.me);
      if (r === 'gap') {
        const st = this.state;
        const owner = st?.members.get(st.ownerId);
        const admins = st
          ? [...st.members.values()].filter((m) => m.deviceId !== this.me.deviceId && (m.role === 'owner' || m.role === 'admin'))
          : [];
        const targets = owner && owner.deviceId !== this.me.deviceId ? [owner, ...admins.filter((a) => a.deviceId !== owner.deviceId)] : admins;
        if (st && targets.length) {
          await Promise.all(targets.map((m) => this.mail()?.requestLog(m, st.circleId, this.ops.length, Date.now())));
        }
        return;
      }
      if (Array.isArray(r) && this.state) {
        const next = replay(r);
        if (next.sanctions! <= this.state.sanctions! && !keepsBoxKeys(this.pins, next)) return;
      }
      if (!r) {
        // A losing branch came in: send ours back, so a phone that took it (say, a removed admin's fork) returns.
        if (this.canInvite && outranks(this.ops, received) && Date.now() - this.lastOutrankPushAt >= 60_000) {
          this.lastOutrankPushAt = Date.now();
          await this.propagate(true);
        }
        return;
      }
      const again = reissueLost(this.ops, r, this.me, Date.now());
      this.ops = [...r, ...again];
      await this.commit();
      if (again.length) await this.propagate(true);
      if (needsRekey(this.ops) || this.state?.lockedOut) await this.rotateIfStale();
    });
  }

  /** An admin who was removed or demoted knows the invites they made or were given: void every one this phone holds. */
  private async voidInvites(circleId: string): Promise<void> {
    // Stop answering at once, before the reads below.
    for (const id of [...this.inviteSubs.keys()]) {
      this.revokedInvites.add(id);
      this.unlisten(id);
    }
    const codes = await kvGet<PublishedCode[]>(codesKey(circleId), []);
    const invites = await kvGet<StoredInvite[]>(invitesKey(circleId), []);
    for (const i of invites) {
      this.revokedInvites.add(i.inviteId);
      this.unlisten(i.inviteId);
    }
    await kvSet(invitesKey(circleId), []);
    await kvSet(codesKey(circleId), []);
    for (const c of codes) void retractJoinCode(this.pool, codeRelays(this.relays()), c).catch(() => undefined);
  }

  private async commit(): Promise<void> {
    const st = replay(this.ops, this.me);
    if (!st.members.has(this.me.deviceId)) {
      // Removed: a stale log that still lists us must not bring the crew back. Only missing from the branch that won a
      // fork: the admin who re-admits us mails the log, so keep accepting it.
      if (st.removed.has(this.me.deviceId)) await forgetJoinAsk(st.circleId);
      else await rememberJoinAsk(st.circleId, opHash(st.ops[0]!));
      await this.forget();
      return;
    }
    // Sanctions are compared with the log this phone held, so the first removal after an update counts too. Before the save: a crash
    // in between voids again next time.
    const sanctioned = this.state?.circleId === st.circleId && st.sanctions! > this.state.sanctions!;
    // Set before any await: a second admin action signed against the old state would corrupt the log.
    this.state = st;
    const opsSnap = this.ops;
    const pinsSnap = pinBoxKeys(this.pins, st, sanctioned);
    this.pins = pinsSnap;
    if (sanctioned) await this.voidInvites(st.circleId);
    if (this.state !== st) return;
    await kvSet(pinsKey(st.circleId), pinsSnap);
    if (this.state !== st) return;
    await saveCircleOps(st.circleId, opsSnap);
    // D137: an invite another inviter already answered is spent here too; a demoted inviter stops listening.
    const answered = st.ops.flatMap((o) => (o.body.type === 'add' && o.body.inviteId && this.pendings.get(o.body.inviteId)?.used === false ? [o.body.inviteId] : []));
    if (answered.length) await this.markUsed(st.circleId, answered);
    if (!this.canInvite) this.stop();
    this.emit();
  }
}
