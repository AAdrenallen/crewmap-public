import { AppState } from 'react-native';
import { create } from 'zustand';
import { platform } from '@crewmap/platform';
import { CrewPingSender, openJson, unb64, type CrewPingRun, type DeviceIdentity, type Incoming } from '@crewmap/p2p';
import { crewPingAccepted, parseCrewPingOp } from '@crewmap/shared/companions';
import { t } from '@crewmap/shared/i18n';
import type { Crews } from './crews';
import { friendContextNow } from './friendContext';
import { isAskMuted, isMuted } from './friendPrefs';
import { notify } from './notify';
import { rideMuted } from './rideMutes';
import { useApp } from './store';
import { notifyMode } from '../ui/drive/driveUx';

/** Latest ping per crew, as the sender sees it (crew screen feedback). */
export const useCrewPing = create<{ runs: Record<string, CrewPingRun> }>(() => ({ runs: {} }));

/**
 * Ping crew (D139). Sender: the data refresh as before, plus one sealed 'where-ask' op 'ping' per crewmate through the
 * chosen crew (acked, urgent wake for a dozing phone), with live per-crewmate outcome. Receiver: a short high-priority
 * notification ("On my way" / "I'm here" reply buttons), never the 20 s ring, under mutes, the "Allow crew pings"
 * setting, Do Not Disturb (no bypass) and the driving notice rules.
 */
export class CrewPings {
  private readonly sender: CrewPingSender;
  private readonly heard = new Map<string, number>();
  private offs: (() => void)[] = [];
  private deliveryHooked = false;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
  ) {
    this.sender = new CrewPingSender({
      sendTo: async (crewId, peer, payload) => (await this.crews.router?.sendTo(peer, 'where-ask', payload, [crewId])) ?? '',
      boxPkOf: (peer) => {
        const pk = this.crews.boxPkOf(peer);
        return pk ? unb64(pk) : null;
      },
      protocolOf: (peer) => useApp.getState().allFriends[peer]?.presence ?? null,
      now: () => Date.now(),
      newId: () => `ping-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    });
    this.sender.onChange((run) => useCrewPing.setState((s) => ({ runs: { ...s.runs, [run.crewId]: run } })));
  }

  start(): void {
    const r = this.crews.router;
    if (!r || this.offs.length) return;
    this.offs.push(r.on('where-ask', (m, crewId) => this.onMessage(m, crewId)));
    // The facade keeps delivery handlers for the app's lifetime: hook once.
    if (!this.deliveryHooked) {
      this.deliveryHooked = true;
      r.onDelivery((d) => this.sender.onDelivery(d));
    }
  }

  stop(): void {
    for (const o of this.offs) o();
    this.offs = [];
  }

  /** ms until this crew may be pinged again. */
  waitMs(crewId: string): number {
    return this.sender.waitMs(crewId);
  }

  /** Refresh everyone's data and alert every crewmate of `crewId`. */
  async ping(crewId: string): Promise<'ok' | 'wait' | 'offline'> {
    // The data refresh (wake, membership resync, catch-up) runs on every tap and for every build; only the alert waits.
    const refresh = this.crews.pingCrew().catch(() => undefined);
    if (this.sender.waitMs(crewId) > 0) {
      await refresh;
      return 'wait';
    }
    if (!this.crews.router) {
      await refresh;
      return 'offline';
    }
    const members = useApp.getState().crews.find((c) => c.id === crewId)?.memberIds ?? [];
    const r = await this.sender.ping(crewId, members, this.me.deviceId);
    await refresh;
    return r === 'wait' ? 'wait' : 'ok';
  }

  private onMessage(m: Incoming, crewId: string): void {
    let raw: unknown;
    try {
      raw = openJson(this.me, m.payload);
    } catch {
      return;
    }
    const op = parseCrewPingOp(raw);
    // The envelope opened under this crew's key, so the sender is its member; the op must name the same crew.
    if (!op || op.c !== crewId) return;
    const s = useApp.getState();
    const now = Date.now();
    const muted = isMuted(m.sender) || isAskMuted(m.sender) || rideMuted(m.sender);
    if (crewPingAccepted(op, this.heard.get(m.sender) ?? null, now, { muted, allowed: s.settings.allowCrewPing !== false }) !== 'alert') return;
    this.heard.set(m.sender, now);
    const name = s.allFriends[m.sender]?.profile.name ?? this.crews.doc.profile(m.sender)?.name ?? '';
    const crewName = s.crews.find((c) => c.id === crewId)?.name ?? '';
    // Driving: the emote rules (silent, or nothing near a turn); never a sound popup at the wheel.
    const { ctx, next } = friendContextNow();
    const mode = notifyMode('emote', ctx, next);
    if (mode === 'skip') return;
    if (mode === 'normal' && AppState.currentState === 'active') platform.haptics.play('success');
    // HIGH channel (short vibration + system sound) that Do Not Disturb still silences; one per sender, replaced.
    void notify(t('ping.title', { name }), crewName, {
      channel: mode === 'silent' ? 'circle' : 'alerts',
      silent: mode === 'silent',
      identifier: `crewping:${m.sender}`,
      data: { type: 'crewPing', friendId: m.sender },
    }).catch(() => undefined);
  }
}
