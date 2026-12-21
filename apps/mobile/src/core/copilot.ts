import * as Linking from 'expo-linking';
import { AppState } from 'react-native';
import { platform, type ExternalNavApp, type Fix } from '@crewmap/platform';
import { openJson, peerSupports, type DeviceIdentity } from '@crewmap/p2p';
import {
  COPILOT,
  copilotDiverged,
  copilotDriverOf,
  copilotPeerSilent,
  copilotSyncOp,
  detectSameCar,
  emptySameCar,
  lineAhead,
  parseCopilotOp,
  syncFix,
  type CopilotFix,
  type CopilotOp,
  type CopilotPeer,
  type SpotHazardKind,
  convoyLeader,
  liveTargets,
} from '@crewmap/shared/companions';
import { applyTopologyOp, attachPassenger, detachPassenger, parseTopologyOp, type TopologyOp } from '@crewmap/shared/convoy';
import { t, tIn } from '@crewmap/shared/i18n';
import { driverOf, resetConvoyTopo, useConvoyTopo } from './convoyTopo';
import { pickBestRouteStop } from '@crewmap/shared/navigation';
import { DRIVE_UX } from '../ui/drive/driveUx';
import { useCompanionLive, useDriveAlong, type Companions } from './companions';
import { isPiggyback, piggybackFix, useCopilot } from './copilotGate';
import type { Crews } from './crews';
import type { Hazards } from './hazards';
import { markExternalNavLaunched } from './overlay';
import { setStickyBubble } from './alertBubble';
import { clearOngoing, postOngoing } from './notify';
import { say, voiceLang } from './nav';
import { useApp } from './store';

const toCopilot = (f: Fix): CopilotFix => ({ t: f.t, lat: f.lat, lng: f.lng, spd: f.speed, hdg: f.heading, acc: f.accuracy });

/**
 * Same-car co-pilot (D107). Every phone watches for a crewmate whose precise fix moves with mine for a minute and offers
 * "Riding with <name>?". The passenger then borrows the driver's position (`copilot-sync`), drops its own GPS to the
 * walking profile, mutes its voice and skips billable / hazard fetches; the driver announces what the passenger flags or
 * suggests. All messages are extra ops on the sealed 'drive-along' kind, sent through `Crews.companionSend`.
 */
export class Copilot {
  private offs: (() => void)[] = [];
  private trail: CopilotFix[] = [];
  private driverTrail: CopilotFix[] = [];
  private same = emptySameCar();
  private readonly dismissed = new Set<string>();
  private divergeSince: number | null = null;
  private lastSentAt = 0;
  private lastFlagAt = 0;
  /** Driver: last op heard from my passenger (ping every heartbeat). */
  private lastPeerAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
    private readonly companions: () => Companions,
    private readonly hazards: () => Hazards,
    /** Back to my own GPS rate at once (Tracking.setNavigating with the current nav state). */
    private readonly resumeGps: () => void,
  ) {}

  start(): void {
    const r = this.crews.router;
    if (!r || this.offs.length) return;
    this.offs.push(
      r.on('drive-along', (m) => this.onOp(m.sender, openJson(this.me, m.payload))),
      r.on('copilot-sync', (m) => this.onOp(m.sender, openJson(this.me, m.payload))),
      useApp.subscribe((s, prev) => {
        if (s.fix !== prev.fix && s.fix && !isPiggyback(s.fix)) this.onFix(s.fix);
        if (s.driving !== prev.driving && !s.driving) this.onTripEnd();
        if (s.settings.ghost && !prev.settings.ghost && useCopilot.getState().role) void this.leave();
      }),
      useCopilot.subscribe((s, prev) => {
        if (s.role !== prev.role || s.peer !== prev.peer) this.onPairing(s, prev);
      }),
      useDriveAlong.subscribe((s, prev) => {
        if (s.session !== prev.session) this.onSession(s.session, prev.session);
      }),
    );
  }

  // --- convoy topology (D110) ------------------------------------------------------------------------------------

  /** Local pairing changed: update my topology; as the driver, tell every drive-along member. */
  private onPairing(s: { role: string | null; peer: string | null }, prev: { role: string | null; peer: string | null }): void {
    const me = this.me.deviceId;
    const now = Date.now();
    if (prev.role && prev.peer) {
      const passenger = prev.role === 'driver' ? prev.peer : me;
      useConvoyTopo.setState((x) => ({ topo: detachPassenger(x.topo, passenger, now), lastAt: { ...x.lastAt, [passenger]: now } }));
      if (prev.role === 'driver') this.broadcastTopo('copilot-leave', prev.peer, now);
    }
    if (s.role && s.peer) {
      const [driver, passenger] = s.role === 'driver' ? [me, s.peer] : [s.peer, me];
      useConvoyTopo.setState((x) => ({ topo: attachPassenger(x.topo, driver, passenger, now), lastAt: { ...x.lastAt, [passenger]: now } }));
      if (s.role === 'driver') this.broadcastTopo('copilot-join', s.peer, now);
    }
  }

  private topoOp(op: TopologyOp['op'], passenger: string, t: number): TopologyOp | null {
    const sess = useDriveAlong.getState().session;
    return sess ? { v: 1, op, sid: sess.sid, t, driver: this.me.deviceId, passenger } : null;
  }

  private broadcastTopo(kind: TopologyOp['op'], passenger: string, now: number, only?: string[]): void {
    const sess = useDriveAlong.getState().session;
    const op = this.topoOp(kind, passenger, now);
    if (!sess || !op) return;
    for (const id of only ?? liveTargets(sess, this.me.deviceId)) if (id !== passenger) void this.send(id, op);
  }

  /** Session ended: only my own pairing is left. New joined members: send them my car (driver only). */
  private onSession(next: ReturnType<typeof useDriveAlong.getState>['session'], prev: ReturnType<typeof useDriveAlong.getState>['session']): void {
    const c = useCopilot.getState();
    if (!next || (prev && next.sid !== prev.sid)) {
      resetConvoyTopo();
      if (c.role && c.peer) this.onPairing(c, { role: null, peer: null });
      return;
    }
    if (c.role !== 'driver' || !c.peer) return;
    const before = new Set(prev ? liveTargets(prev, this.me.deviceId) : []);
    const fresh = liveTargets(next, this.me.deviceId).filter((id) => !before.has(id));
    if (fresh.length) this.broadcastTopo('copilot-join', c.peer, Date.now(), fresh);
  }

  private onTopoOp(from: string, op: TopologyOp): void {
    const sess = useDriveAlong.getState().session;
    if (!sess || sess.sid !== op.sid || sess.members[from]?.state !== 'joined') return;
    const x = useConvoyTopo.getState();
    const r = applyTopologyOp(x.topo, x.lastAt, from, op);
    if (r.topo !== x.topo || r.lastAt !== x.lastAt) useConvoyTopo.setState(r);
  }

  /** Where my car's ops go: the driver of the car I ride in (topology), else my paired driver. */
  private carDriver(peer: string): string {
    const d = driverOf(this.me.deviceId);
    return d !== this.me.deviceId ? d : peer;
  }

  stop(): void {
    for (const o of this.offs) o();
    this.offs = [];
    this.arm(false);
  }

  /** Accept the offer: I am the passenger. */
  async accept(): Promise<void> {
    const p = useCopilot.getState().prompt;
    if (!p || useCopilot.getState().role) return;
    const now = Date.now();
    const sid = `cp-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.driverTrail = [];
    this.divergeSince = null;
    useCopilot.setState({ role: 'passenger', peer: p.id, peerName: p.name, sid, sync: null, syncAt: now, prompt: null, notice: null });
    this.arm(true);
    const ok = await this.send(p.id, { v: 1, op: 'copilot-on', sid, t: now });
    if (!ok) this.end(false);
  }

  /** Dismiss the offer: not offered again for this crewmate until my trip ends. */
  dismiss(): void {
    const p = useCopilot.getState().prompt;
    if (p) this.dismissed.add(p.id);
    useCopilot.setState({ prompt: null });
  }

  /** Leave (either side). */
  async leave(): Promise<void> {
    // Not offered again for the rest of this trip.
    const peer = useCopilot.getState().peer;
    if (peer) this.dismissed.add(peer);
    this.end(true);
  }

  // --- passenger actions ---------------------------------------------------------------------------------------

  /** Flag a spot hazard: to the convoy when one is active (D100), else to my driver, who announces it. */
  async flag(kind: SpotHazardKind = 'brake'): Promise<boolean> {
    const s = useDriveAlong.getState().session;
    if (s && convoyLeader(s)) return this.companions().sendSpotHazard(kind);
    const c = useCopilot.getState();
    const pos = piggybackFix(Date.now());
    const now = Date.now();
    if (c.role !== 'passenger' || !c.peer || !c.sid || !pos || now - this.lastFlagAt < 8000) return false;
    this.lastFlagAt = now;
    return this.send(this.carDriver(c.peer), { v: 1, op: 'copilot-flag', sid: c.sid, t: now, kind, lat: pos.lat, lng: pos.lng });
  }

  /** Suggest the best same-side fuel stop on a straight line ahead of the driver (cached points only, D104). */
  async suggestStop(): Promise<boolean> {
    const c = useCopilot.getState();
    const line = c.sync ? lineAhead(c.sync) : null;
    if (c.role !== 'passenger' || !c.peer || !c.sid || !c.sync || !line) return false;
    const pois = this.hazards().pois.near(c.sync, COPILOT.stopAheadM + 500, Date.now());
    const best = pickBestRouteStop(line, 0, pois, useApp.getState().settings.fuelGrade, { kind: 'fuel', maxAheadM: COPILOT.stopAheadM });
    if (!best) {
      useCopilot.setState({ notice: { text: t('cp.noStop'), at: Date.now() } });
      return false;
    }
    const name = best.poi.brand ?? best.poi.name ?? t('poi.fuel');
    const ok = await this.send(this.carDriver(c.peer), { v: 1, op: 'copilot-stop', sid: c.sid, t: Date.now(), lat: best.poi.lat, lng: best.poi.lng, name });
    useCopilot.setState({ notice: { text: t(ok ? 'cp.stopSent' : 'cp.noStop', { name }), at: Date.now() } });
    return ok;
  }

  /** Passenger: send a searched destination to the driver (works in both Free-Drive and active navigation). */
  async suggestDestination(dest: { name: string; lat: number; lng: number }): Promise<boolean> {
    const c = useCopilot.getState();
    if (c.role !== 'passenger' || !c.peer || !c.sid) return false;
    const ok = await this.send(this.carDriver(c.peer), {
      v: 1,
      op: 'copilot-stop',
      sid: c.sid,
      t: Date.now(),
      lat: dest.lat,
      lng: dest.lng,
      name: dest.name,
    });
    useCopilot.setState({ notice: { text: t(ok ? 'cp.stopSent' : 'cp.noStop', { name: dest.name }), at: Date.now() } });
    return ok;
  }

  // --- driver actions --------------------------------------------------------------------------------------------

  /** Driver: hand the suggested stop to Google Maps (else Waze), like the D104 Go button. */
  async goToStop(): Promise<boolean> {
    const stop = useCopilot.getState().stop;
    if (!stop) return false;
    const apps: ExternalNavApp[] = await platform.externalNav.available().catch(() => []);
    const app = apps.includes('gmaps') ? 'gmaps' : apps[0];
    const ok = !!app && (await platform.externalNav.launch(app, stop));
    if (ok) markExternalNavLaunched();
    useCopilot.setState({ stop: null });
    return ok;
  }

  dismissStop(): void {
    useCopilot.setState({ stop: null });
  }

  // --- internals -------------------------------------------------------------------------------------------------

  private send(to: string, op: CopilotOp | TopologyOp): Promise<boolean> {
    return this.crews.companionSend(to, 'drive-along', () => op).catch(() => false);
  }

  /** Sync and ping: ephemeral (direct link, else ≤ 1 non-stored relay event per 10 s), never acked or outboxed. */
  private sendLive(to: string, op: CopilotOp): Promise<boolean> {
    return this.crews.liveSend(to, 'drive-along', 'copilot-sync', op).catch(() => false);
  }

  private lastPingAt = 0;
  private appSub: { remove(): void } | null = null;
  private bubbleShown = false;
  private bubbleGen = 0;
  private bubbleChain: Promise<void> = Promise.resolve();

  private timerPeriod = 0;

  /** Runs only while paired: driver 5 s heartbeat, passenger 25 s ping (5× fewer wakeups on the battery-saving passenger). */
  private arm(on: boolean): void {
    if (on) {
      const period = useCopilot.getState().role === 'passenger' ? COPILOT.pingMs : COPILOT.heartbeatMs;
      if (this.timer && this.timerPeriod !== period) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (!this.timer) {
        this.timerPeriod = period;
        this.timer = setInterval(() => this.tick(), period);
      }
      if (!this.appSub) this.appSub = AppState.addEventListener('change', () => this.syncBubble());
      this.syncBubble();
    }
    if (!on) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.timerPeriod = 0;
      this.appSub?.remove();
      this.appSub = null;
      this.hideBubble();
    }
  }

  private syncBubble(): void {
    const c = useCopilot.getState();
    const bgPassenger = c.role === 'passenger' && AppState.currentState !== 'active';
    if (platform.os === 'ios') {
      if (!bgPassenger) {
        this.hideBubble();
        return;
      }
      if (this.bubbleShown) return;
      this.bubbleShown = true;
      const gen = ++this.bubbleGen;
      const peerName = c.peerName;
      this.bubbleChain = this.bubbleChain
        .then(async () => {
          if (gen !== this.bubbleGen) return;
          await postOngoing('copilot:bar', t('cp.bubbleTitle', { name: peerName }), t('cp.bubbleBody'), { type: 'copilot' });
          if (gen !== this.bubbleGen || useCopilot.getState().role !== 'passenger' || AppState.currentState === 'active') {
            await clearOngoing('copilot:bar');
          }
        })
        .catch(() => {
          if (gen === this.bubbleGen) this.bubbleShown = false;
        });
      return;
    }
    const want =
      bgPassenger &&
      platform.os === 'android' &&
      platform.alertBubble.available() &&
      platform.alertBubble.canDraw();
    if (!want) {
      this.hideBubble();
      return;
    }
    if (this.bubbleShown) return;
    this.bubbleShown = setStickyBubble({
      key: 'copilot:bar',
      kind: 'approach',
      title: t('cp.bubbleTitle', { name: c.peerName }),
      body: t('cp.bubbleBody'),
      color: '#4F5BFF',
      count: 1,
      durationMs: 3_600_000,
      url: Linking.createURL('/copilot'),
    });
  }

  /** Re-post the iOS Co-Pilot quick-action notification after an inline hazard tap dismisses it from Notification Center. */
  refreshBubble(): void {
    if (platform.os !== 'ios' || AppState.currentState === 'active') return;
    if (useCopilot.getState().role !== 'passenger') return;
    this.bubbleShown = false;
    this.syncBubble();
  }

  private hideBubble(): void {
    if (platform.os === 'ios') {
      const wasShown = this.bubbleShown;
      this.bubbleShown = false;
      this.bubbleGen++;
      if (!wasShown) return;
      this.bubbleChain = this.bubbleChain.then(() => clearOngoing('copilot:bar')).catch(() => undefined);
      return;
    }
    this.bubbleShown = false;
    setStickyBubble(null);
  }

  private tick(): void {
    const c = useCopilot.getState();
    const now = Date.now();
    if (c.role === 'passenger' && now - c.syncAt > COPILOT.silenceMs) return this.end(true);
    // Passenger battery thrift: ping every 25 s (well inside driver's 60 s silence window; 5x fewer radio wakeups).
    if (c.role === 'passenger' && c.peer && c.sid && now - this.lastPingAt >= COPILOT.pingMs - 1000) {
      this.lastPingAt = now;
      void this.sendLive(c.peer, { v: 1, op: 'copilot-ping', sid: c.sid, t: now });
    }
    // Driver: the passenger went quiet (app killed, out of range): stop streaming.
    if (c.role === 'driver' && copilotPeerSilent(this.lastPeerAt, now)) return this.end(true);
    const fix = useApp.getState().fix;
    if (c.role === 'driver' && fix && now - this.lastSentAt >= COPILOT.heartbeatMs) this.sendSync(fix, now);
  }

  private sendSync(fix: Fix, now: number): void {
    const c = useCopilot.getState();
    if (c.role !== 'driver' || !c.peer || !c.sid) return;
    this.lastSentAt = now;
    const nav = useApp.getState().nav;
    const next = nav?.active ? nav.progress?.next : null;
    const nx = next ? { m: next.distanceM, i: next.banner?.primary.text ?? next.step.maneuver.instruction } : null;
    // A heartbeat re-stamps the last fix: the passenger's silence check is on arrival, its display on this time.
    void this.sendLive(c.peer, copilotSyncOp(c.sid, { ...toCopilot(fix), t: Math.max(fix.t, now - COPILOT.heartbeatMs) }, nav?.active ? nav.route.id : null, nx));
  }

  private onFix(f: Fix): void {
    const now = Date.now();
    const me = toCopilot(f);
    this.trail.push(me);
    while (this.trail.length && (this.trail[0]!.t < me.t - COPILOT.trailMs || this.trail.length > 60)) this.trail.shift();
    const c = useCopilot.getState();
    if (c.role === 'driver') {
      if (now - this.lastSentAt >= COPILOT.syncEveryMs) this.sendSync(f, now);
      return;
    }
    if (c.role === 'passenger') {
      const d = copilotDiverged(me, this.driverTrail, this.divergeSince);
      this.divergeSince = d.since;
      if (d.unpair) this.end(true);
      return;
    }
    this.detect(now);
  }

  private lastDetectAt = 0;

  /** Offer "Riding with <name>?" once a crewmate has moved with me for a minute (never while I navigate or stand still). */
  private detect(now: number): void {
    if (this.trail.length < 2 || now - this.lastDetectAt < 5_000) return;
    this.lastDetectAt = now;
    const st = useApp.getState();
    const me = this.trail[this.trail.length - 1];
    if (!st.driving || st.nav?.active || st.freeDrive || st.settings.ghost || !me || (me.spd ?? 0) < COPILOT.minKph / 3.6) {
      if (Object.keys(this.same.matchSince).length) this.same = emptySameCar();
      return;
    }
    const live = useCompanionLive.getState().live;
    const peers: CopilotPeer[] = [];
    for (const [id, f] of Object.entries(st.allFriends)) {
      const p = f.presence;
      if (this.dismissed.has(id) || peerSupports(p, 'copilot') !== true || !this.crews.companionAllowed('drive-along', id)) continue;
      const l = live[id];
      // The drive-along live stream (1.5 s) when fresher than crew presence.
      if (l && (!p || l.t > p.t)) peers.push({ id, t: l.t, lat: l.lat, lng: l.lng, spd: l.spd, hdg: l.hdg, prec: 'p' });
      else if (p) peers.push({ id, t: p.t, lat: p.lat, lng: p.lng, spd: p.spd ?? null, hdg: p.hdg ?? null, prec: p.prec });
    }
    if (!peers.length) return;
    const r = detectSameCar(this.trail, peers, now, this.same);
    this.same = r.state;
    if (r.id && !useCopilot.getState().prompt) {
      useCopilot.setState({ prompt: { id: r.id, name: st.allFriends[r.id]?.profile.name ?? '', at: now } });
    }
  }

  private onTripEnd(): void {
    this.dismissed.clear();
    this.same = emptySameCar();
    this.trail = [];
    if (useCopilot.getState().prompt) useCopilot.setState({ prompt: null });
    if (useCopilot.getState().role === 'driver') this.end(true);
    // Trip over: other cars are forgotten; a passenger keeps its own pairing.
    resetConvoyTopo();
    const c = useCopilot.getState();
    if (c.role && c.peer) this.onPairing(c, { role: null, peer: null });
  }

  private end(notify: boolean): void {
    const c = useCopilot.getState();
    if (!c.role) return;
    if (notify && c.peer && c.sid) void this.send(c.peer, { v: 1, op: 'copilot-off', sid: c.sid, t: Date.now() });
    this.arm(false);
    this.driverTrail = [];
    this.divergeSince = null;
    useCopilot.setState({ role: null, peer: null, peerName: '', sid: null, sync: null, syncAt: 0, stop: null, notice: { text: t('cp.ended'), at: Date.now() } });
    if (c.role === 'passenger') this.resumeGps();
  }

  private onOp(from: string, raw: unknown): void {
    if (!raw || typeof raw !== 'object' || typeof (raw as { op?: unknown }).op !== 'string' || !(raw as { op: string }).op.startsWith('copilot-')) return;
    // Convoy topology deltas come from any drive-along member, not only my pairing peer (D110).
    const topo = parseTopologyOp(raw);
    if (topo) return this.onTopoOp(from, topo);
    const op = parseCopilotOp(raw);
    if (!op) return;
    const c = useCopilot.getState();
    const now = Date.now();
    if (op.op === 'copilot-on') {
      if (c.role === 'passenger' && c.peer === from) {
        // Both accepted: the smaller device id stays driver; the other side reaches the same answer.
        if (copilotDriverOf(this.me.deviceId, from) !== this.me.deviceId) return;
        this.resumeGps();
      } else if (c.role && c.peer !== from) {
        // One pairing at a time, and never a chain (a passenger is nobody's driver).
        void this.send(from, { v: 1, op: 'copilot-off', sid: op.sid, t: now });
        return;
      }
      const name = useApp.getState().allFriends[from]?.profile.name ?? '';
      this.lastPeerAt = now;
      useCopilot.setState({ role: 'driver', peer: from, peerName: name, sid: op.sid, sync: null, syncAt: 0, prompt: null, notice: { text: t('cp.paired', { name }), at: now } });
      this.dismissed.add(from);
      this.arm(true);
      const fix = useApp.getState().fix;
      if (fix) this.sendSync(fix, now);
      return;
    }
    if (c.peer !== from || c.sid !== op.sid) return;
    this.lastPeerAt = now;
    if (op.op === 'copilot-off') return this.end(false);
    if (op.op === 'copilot-sync' && c.role === 'passenger') {
      // A late-delivered older sync never moves the dot backwards.
      if (c.sync && op.t <= c.sync.t) return;
      this.driverTrail.push(syncFix(op));
      while (this.driverTrail.length && this.driverTrail[0]!.t < op.t - COPILOT.trailMs) this.driverTrail.shift();
      useCopilot.setState({ sync: op, syncAt: now });
      const fix = piggybackFix(now);
      if (fix) useApp.getState().set({ fix });
      return;
    }
    if (op.op === 'copilot-flag' && c.role === 'driver') {
      const what = t(`cv.spot.${op.kind}`);
      useCopilot.setState({ notice: { text: t('cp.flagged', { name: c.peerName, what }), at: now } });
      const vl = voiceLang();
      const line = tIn(vl, 'cp.flagged', { name: c.peerName, what: tIn(vl, `cv.spot.${op.kind}`) });
      // Braking is urgent; the others wait for a quiet moment away from a turn.
      const next = useApp.getState().nav?.progress?.next?.distanceM ?? null;
      if (op.kind === 'brake' || next === null || next >= DRIVE_UX.maneuverQuietM) say(line, 'alert', [c.peerName]);
      return;
    }
    if (op.op === 'copilot-stop' && c.role === 'driver') {
      useCopilot.setState({ stop: { lat: op.lat, lng: op.lng, name: op.name, from, at: now } });
      say(tIn(voiceLang(), 'cp.stopFrom', { name: c.peerName, place: op.name }), 'alert', [c.peerName]);
    }
  }
}
