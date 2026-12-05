import { create } from 'zustand';
import { platform, type Fix } from '@crewmap/platform';
import { meetupJoin, openMeetup, peerSupports, type DeviceIdentity, type Incoming, type SharingPolicy } from '@crewmap/p2p';
import { lang, t } from '@crewmap/shared/i18n';
import {
  MEETUP,
  answerInvite,
  choose,
  defaultArrival,
  dismissInvite,
  expireInvites,
  fairCentre,
  inviteOp,
  inviteeReceive,
  joinedMembers,
  markFailed,
  matrixCandidates,
  meetCandidates,
  organizerReceive,
  poiSearchRadiusM,
  rankMeetPoints,
  startOrganizing,
  type MeetInvite,
  type MeetOp,
  type MeetOrganizing,
  type MeetPerson,
  type MeetPoi,
  type MeetSuggestion,
} from '@crewmap/shared/meetup';
import { budgetLeft, budgetLevel } from './apiBudget';
import { Converge } from './converge';
import type { Crews } from './crews';
import { kvGet, kvSet } from './db';
import { recordError } from './errorLog';
import { friendContextNow } from './friendContext';
import { isAskMuted } from './friendPrefs';
import { hasMapboxToken, meetMatrix, meetPlaces } from './mapbox';
import { notify } from './notify';
import { useApp } from './store';
import { notifyMode } from '../ui/drive/driveUx';

/**
 * Fair meeting point on the phone (D86). Organizer: invite (sealed 'meetup' per crewmate), live answer list for up to
 * 2 min, then one Matrix call (budget D60) scores candidates; top 3 shown, the pick goes to whoever joined.
 * Invitee: prompt → Join (fresh fix at the precision my policy gives the organizer; hidden or ghost = cannot join) or
 * Decline; the chosen spot arrives as a card with Navigate. Received positions are kept in memory only and wiped when
 * the meetup is decided, cancelled or replaced. Invitations (no positions) are persisted so a place card survives.
 */

const KEY = 'meetups.v1';
const TICK_MS = 15_000;
/** A fresh fix for a join or the organizer's own position; the last known one is used past this. */
const FIX_TIMEOUT_MS = 8_000;
/** The last known fix is still "fresh" for this purpose within this age. */
const FIX_MAX_AGE_MS = 2 * 60_000;

export interface MeetResult {
  /** People in ETA order: me first, then joined members. */
  people: { id: string; approx: boolean }[];
  suggestions: MeetSuggestion[];
  /** No Matrix call (offline, no token, budget out, or the call failed): straight-line estimates. */
  estimated: boolean;
}

interface MeetView {
  org: MeetOrganizing | null;
  result: MeetResult | null;
  computing: boolean;
  invites: MeetInvite[];
}

export const useMeetup = create<MeetView>(() => ({ org: null, result: null, computing: false, invites: [] }));

export type MeetAvailability = 'ok' | 'old' | 'offline' | 'hidden';
export type JoinResult = 'ok' | 'hidden' | 'noFix' | 'offline' | 'late';
export type ComputeResult = 'ok' | 'noFix' | 'none';

const newId = () => `meet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

async function freshFix(): Promise<Fix | null> {
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), FIX_TIMEOUT_MS));
  const cur = await Promise.race([platform.location.current().catch(() => null), timeout]);
  if (cur) return cur;
  const last = useApp.getState().fix;
  return last && Date.now() - last.t <= FIX_MAX_AGE_MS ? last : null;
}

export class Meetups {
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Arrive together (D115): leave times, reminders and statuses for picked meet-ups with an arrival time. */
  readonly converge = new Converge(
    (to, op) => this.send(to, op),
    () => useMeetup.getState().invites,
  );

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
    /** Cached named places (fuel stations) inside a box around a point; free, offline. */
    private readonly cachedPlaces: (centre: { lat: number; lng: number }, radiusM: number) => MeetPoi[],
  ) {}

  start(): void {
    const r = this.crews.router;
    if (!r || this.offs.length) return;
    this.offs.push(r.on('meetup', (m) => void this.onMessage(m)));
    void this.converge.start();
    void kvGet<MeetInvite[]>(KEY, []).then((saved) => {
      if (saved.length === 0) return;
      const have = new Set(useMeetup.getState().invites.map((e) => e.id));
      this.setInvites([...expireInvites(saved, Date.now()).filter((e) => !have.has(e.id)), ...useMeetup.getState().invites]);
    });
  }

  stop(): void {
    this.converge.stop();
    for (const o of this.offs) o();
    this.offs = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Delete account / wipe. */
  reset(): void {
    this.converge.reset();
    useMeetup.setState({ org: null, result: null, computing: false, invites: [] });
  }

  private syncTimer(): void {
    const any = useMeetup.getState().invites.length > 0;
    if (any && !this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    else if (!any && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const cur = useMeetup.getState().invites;
    const next = expireInvites(cur, Date.now());
    if (next.length !== cur.length || next.some((e, i) => e !== cur[i])) this.setInvites(next);
  }

  private setInvites(invites: MeetInvite[]): void {
    useMeetup.setState({ invites });
    this.syncTimer();
    this.converge.sync();
    void kvSet(KEY, invites).catch(() => undefined);
  }

  // --- organizer ---------------------------------------------------------------------------------------------------

  /**
   * Can I invite this crewmate? A crewmate whose build is unknown (no presence) is tried. 'hidden': my location is
   * hidden from them (policy or ghost): the chosen spot and their own ETA would reveal roughly where I am, so they are
   * not invited.
   */
  availability(friendId: string): MeetAvailability {
    const pol = this.crews.router ? this.crews.companionPolicy('meetup', friendId) : null;
    if (!pol) return 'offline';
    if (useApp.getState().settings.ghost || pol.location === 'hidden') return 'hidden';
    return peerSupports(useApp.getState().allFriends[friendId]?.presence, 'meetup') === false ? 'old' : 'ok';
  }

  /** Start a meetup with these crewmates (replaces one in progress). False when nobody could be invited. */
  async begin(friendIds: readonly string[]): Promise<boolean> {
    await this.cancel();
    const ids = [...new Set(friendIds)]
      .filter((id) => id !== this.me.deviceId && this.availability(id) !== 'hidden')
      .slice(0, MEETUP.maxPeople - 1);
    const old = ids.filter((id) => this.availability(id) === 'old');
    let s = startOrganizing(newId(), ids.filter((id) => !old.includes(id)), old, Date.now());
    useMeetup.setState({ org: s, result: null, computing: false });
    const op = inviteOp(s);
    const sent = await Promise.all(s.members.filter((m) => m.status === 'waiting').map(async (m) => [m.id, await this.send(m.id, op)] as const));
    // Answers may have arrived while sending: patch the current state.
    s = useMeetup.getState().org ?? s;
    for (const [id, ok] of sent) if (!ok) s = markFailed(s, id);
    useMeetup.setState({ org: s });
    return sent.some(([, ok]) => ok);
  }

  /** Stop the meetup: invitees who are waiting or joined are told; positions are wiped. */
  async cancel(): Promise<void> {
    const s = useMeetup.getState().org;
    if (!s) return;
    useMeetup.setState({ org: null, result: null, computing: false });
    if (s.phase !== 'gathering') return;
    const op: MeetOp = { v: 1, op: 'cancel', id: s.id, t: Date.now() };
    await Promise.all(s.members.filter((m) => m.status === 'waiting' || m.status === 'joined').map((m) => this.send(m.id, op)));
  }

  /** Close the finished meetup screen state (after a pick). */
  close(): void {
    const s = useMeetup.getState().org;
    if (s?.phase === 'gathering') {
      void this.cancel();
      return;
    }
    useMeetup.setState({ org: null, result: null, computing: false });
  }

  /** Score the spots for me + everyone who joined. */
  async compute(): Promise<ComputeResult> {
    const s = useMeetup.getState().org;
    if (!s || s.phase !== 'gathering' || joinedMembers(s).length === 0 || useMeetup.getState().computing) return 'none';
    useMeetup.setState({ computing: true });
    try {
      const fix = await freshFix();
      if (!fix) return 'noFix';
      const cur = useMeetup.getState().org;
      if (!cur || cur.id !== s.id) return 'none';
      const people: MeetPerson[] = [
        { id: this.me.deviceId, lat: fix.lat, lng: fix.lng, approx: false },
        ...joinedMembers(cur).map((m) => ({ id: m.id, lat: m.pos!.lat, lng: m.pos!.lng, approx: m.pos!.prec !== 'p' })),
      ];
      const online = useApp.getState().online && hasMapboxToken();
      const { centre, radiusM } = fairCentre(people);
      const searchR = poiSearchRadiusM(radiusM);
      const pois: MeetPoi[] = [...this.cachedPlaces(centre, searchR)];
      if (online && budgetLevel('search') === 'ok') pois.push(...(await meetPlaces(centre, searchR, lang()).catch(() => [])));
      const k = online ? matrixCandidates(people.length, budgetLevel('matrix'), budgetLeft('matrix')) : 0;
      const cands = meetCandidates(people, pois, k || MEETUP.offlineCandidates);
      const m = k
        ? await meetMatrix(people, cands).catch((e: unknown) => {
            recordError('js', e);
            return null;
          })
        : null;
      const suggestions = rankMeetPoints(people, cands, m?.durations ?? null, m?.snaps ?? []);
      // Cancelled or replaced while computing: drop the answer.
      if (useMeetup.getState().org?.id !== s.id) return 'none';
      if (suggestions.length === 0) return 'none';
      useMeetup.setState({ result: { people: people.map((p) => ({ id: p.id, approx: p.approx })), suggestions, estimated: !m } });
      return 'ok';
    } finally {
      useMeetup.setState({ computing: false });
    }
  }

  /** The organizer picks suggestion `i`: each joined member gets the spot and their own ETA; positions are wiped. */
  async pick(i: number): Promise<MeetSuggestion | null> {
    const { org: s, result } = useMeetup.getState();
    const sug = result?.suggestions[i];
    if (!s || s.phase !== 'gathering' || !sug) return null;
    const name = sug.name || t('meet.spot');
    const mine = sug.etas.find((e) => e.id === this.me.deviceId);
    const now = Date.now();
    const members = joinedMembers(s);
    // Arrive together (D115): everyone can make it; the organizer can move it afterwards.
    const at = defaultArrival(sug.etas.map((e) => e.s), now);
    useMeetup.setState({ org: choose(s, { name, lat: sug.lat, lng: sug.lng, eta: mine?.s ?? null, approx: mine?.approx ?? true }), result: null });
    await Promise.all(
      members.map((m) => {
        const e = sug.etas.find((x) => x.id === m.id);
        return this.send(m.id, { v: 1, op: 'place', id: s.id, t: now, place: { name, lat: sug.lat, lng: sug.lng, eta: e?.s ?? null, approx: e?.approx ?? true }, at });
      }),
    );
    this.converge.host(s.id, { name, lat: sug.lat, lng: sug.lng }, at, now, members.map((m) => m.id), Math.max(0, ...sug.etas.map((e) => e.s)));
    return { ...sug, name };
  }

  // --- invitee -----------------------------------------------------------------------------------------------------

  /** What a Join would share with the organizer: 'p' / 'a' / 'c', 'hidden' (policy or ghost), or 'offline'. */
  joinPrecision(id: string): 'p' | 'a' | 'c' | 'hidden' | 'offline' {
    const inv = useMeetup.getState().invites.find((e) => e.id === id);
    if (!inv) return 'offline';
    if (useApp.getState().settings.ghost) return 'hidden';
    const pol = this.crews.companionPolicy('meetup', inv.from);
    if (!pol) return 'offline';
    return pol.location === 'hidden' ? 'hidden' : pol.location === 'exact' ? 'p' : pol.location === 'approx' ? 'a' : 'c';
  }

  async join(id: string): Promise<JoinResult> {
    const inv = useMeetup.getState().invites.find((e) => e.id === id && e.state === 'pending');
    if (!inv) return 'late';
    const prec = this.joinPrecision(id);
    if (prec === 'hidden' || prec === 'offline') return prec;
    const fix = await freshFix();
    if (!fix) return 'noFix';
    const next = answerInvite(useMeetup.getState().invites, id, 'joined', Date.now());
    if (!next) return 'late';
    // Policy applied with the carrying crew's own policy at send time (it may differ from the preview only if it changed).
    const ok = await this.send(inv.from, (pol) => (useApp.getState().settings.ghost ? null : meetupJoin(id, { lat: fix.lat, lng: fix.lng, acc: fix.accuracy, t: fix.t }, pol)));
    if (!ok) return 'offline';
    this.setInvites(answerInvite(useMeetup.getState().invites, id, 'joined', Date.now()) ?? next);
    return 'ok';
  }

  async decline(id: string): Promise<void> {
    const inv = useMeetup.getState().invites.find((e) => e.id === id && e.state === 'pending');
    if (!inv) return;
    this.setInvites(answerInvite(useMeetup.getState().invites, id, 'declined', Date.now()) ?? useMeetup.getState().invites);
    await this.send(inv.from, { v: 1, op: 'decline', id, t: Date.now() });
  }

  dismiss(id: string): void {
    const inv = useMeetup.getState().invites.find((e) => e.id === id);
    this.setInvites(dismissInvite(useMeetup.getState().invites, id));
    // Leaving an arrive-together plan: the organizer drops me from the list (D115).
    if (inv?.state === 'placed' && inv.at !== undefined) void this.send(inv.from, { v: 1, op: 'decline', id, t: Date.now() });
  }

  // --- wire --------------------------------------------------------------------------------------------------------

  private send(to: string, op: MeetOp | ((pol: SharingPolicy) => MeetOp | null)): Promise<boolean> {
    return this.crews.companionSend(to, 'meetup', typeof op === 'function' ? op : () => op).catch((e: unknown) => {
      recordError('js', e);
      return false;
    });
  }

  private onMessage(m: Incoming): void {
    const op = openMeetup(this.me, m.payload);
    if (!op) return;
    const now = Date.now();
    // Arrive together (D115): a member's status or leave for the plan I host.
    if ((op.op === 'status' || op.op === 'decline') && this.converge.onMemberOp(m.sender, op)) return;
    if (op.op === 'status') return;
    if (op.op === 'join' || op.op === 'decline') {
      const s = useMeetup.getState().org;
      if (!s) return;
      const r = organizerReceive(s, m.sender, op, now);
      // A late join or decline changes who is in: the shown spots are stale, so "Find a spot" comes back.
      const wasIn = s.members.some((x) => x.id === m.sender && x.status === 'joined');
      if (r.changed) useMeetup.setState(op.op === 'join' || wasIn ? { org: r.s, result: null } : { org: r.s });
      return;
    }
    const res = inviteeReceive(useMeetup.getState().invites, m.sender, op, now, isAskMuted(m.sender));
    if (res.effect === 'ignored') return;
    this.setInvites(res.list);
    const name = useApp.getState().allFriends[m.sender]?.profile.name ?? '';
    // Time moves and roster updates refresh the card silently; cancel closes it.
    if (!name || res.effect === 'cancelled' || res.effect === 'time' || res.effect === 'roster') return;
    const place = res.list.find((e) => e.id === op.id)?.place;
    const title = res.effect === 'prompt' ? t('meet.invited', { name }) : t('meet.placeNotice', { name, place: place?.name ?? '' });
    const { ctx, next } = friendContextNow();
    const mode = notifyMode('ask', ctx, next);
    if (mode === 'skip') return;
    void notify(title, '', { channel: 'circle', silent: mode === 'silent', data: { type: 'friendAlert', friendId: m.sender } });
  }
}
