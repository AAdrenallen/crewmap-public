import { File, Paths } from 'expo-file-system';
import { create } from 'zustand';
import { platform } from '@crewmap/platform';
import { openJson, peerSupports, type DeviceIdentity } from '@crewmap/p2p';
import { convoyLeader, liveTargets } from '@crewmap/shared/companions';
import { WALKIE, WalkieLimiter, WalkieQueue, audioTargetsForWalkie, parseWalkieOp, resolveDriverFor, walkieStale, type ConvoyTopology, type WalkieOp } from '@crewmap/shared/convoy';
import { EMOTE_PRESETS, type EmotePreset } from '@crewmap/shared/emotes';
import { haversineM } from '@crewmap/shared/geo';
import { t } from '@crewmap/shared/i18n';
import { useDriveAlong } from './companions';
import { driverOf, useConvoyTopo } from './convoyTopo';
import type { Crews } from './crews';
import { recordError } from './errorLog';
import { isBackgroundQuietDriving } from './freeDrive';
import { useApp, type AppState } from './store';

/** A crewmate's last known position counts for "nearby" only this long. */
const NEAR_FRESH_MS = 10 * 60_000;

interface WalkieView {
  recording: boolean;
  /** Short toast: "{name}: 🔊" or a send problem. */
  notice: { text: string; at: number } | null;
}

export const useWalkie = create<WalkieView>(() => ({ recording: false, notice: null }));

/** Crewmates whose last known position is within `WALKIE.nearM` of my fix, outside my own car (a co-pilot shares my position). */
function nearIds(s: AppState, topo: ConvoyTopology, me: string): string[] {
  const fix = s.fix;
  if (!fix) return [];
  const myCar = resolveDriverFor(topo, me);
  return Object.keys(s.allFriends).filter((id) => {
    const p = s.allFriends[id]?.presence;
    return !!p && fix.t - p.t < NEAR_FRESH_MS && haversineM(fix, p) <= WALKIE.nearM && resolveDriverFor(topo, id) !== myCar;
  });
}

/** Store selector (no polling): is a crewmate from another car nearby? */
export const walkieNearby = (s: AppState, topo: ConvoyTopology): boolean => !!s.me && nearIds(s, topo, s.me.deviceId).length > 0;

/**
 * Walkie-horn (D110): hold the pill to send a ≤ 4 s voice clip, tap for a horn emote, to the convoy (or crewmates within
 * 500 m). One speaker per car: the D110 topology picks each car's driver (and solo members) to hear it; passengers of
 * those cars only get a toast. Clips travel on the ephemeral `walkie` kind (direct link, else one non-stored relay
 * event), never stored. Received clips play through the existing clip path, ducked under navigation voice.
 */
export class Walkie {
  private off: (() => void) | null = null;
  private readonly rx = new WalkieLimiter();
  private readonly tx = new WalkieLimiter();
  private readonly queue = new WalkieQueue<WalkieOp>();
  private recordingP: Promise<{ uri: string; durationMs: number; bytes: number }> | null = null;
  private holding = false;

  constructor(
    private readonly crews: Crews,
    private readonly me: DeviceIdentity,
    /** Plays a preset emote sound (the existing emote voice path). */
    private readonly playEmote: (p: EmotePreset) => void,
  ) {}

  start(): void {
    const r = this.crews.router;
    if (!r || this.off) return;
    this.off = r.on('walkie', (m) => this.onMsg(m.sender, openJson(this.me, m.payload)));
  }

  stop(): void {
    this.off?.();
    this.off = null;
    if (this.recordingP) void this.cancel();
  }

  /** Who may get a clip: convoy (drive-along) members, else crewmates nearby; only builds that know the kind. */
  recipients(): string[] {
    const st = useApp.getState();
    const sess = useDriveAlong.getState().session;
    const ids = sess && convoyLeader(sess) ? liveTargets(sess, this.me.deviceId) : nearIds(st, useConvoyTopo.getState().topo, this.me.deviceId);
    return ids.filter((id) => peerSupports(st.allFriends[id]?.presence ?? null, 'walkie') === true && this.crews.companionAllowed('drive-along', id));
  }

  /** Quick tap: the default horn emote. */
  async honk(): Promise<boolean> {
    return this.send({ kind: 'emote', emoteId: WALKIE.defaultEmote });
  }

  /** Hold started: asks for the microphone on the first hold only, then records up to 4 s. */
  async begin(): Promise<void> {
    if (this.recordingP || !useApp.getState().settings.walkieEnabled) return;
    this.holding = true;
    if ((await platform.audio.micPermission()) !== 'granted' && (await platform.audio.requestMic()) !== 'granted') {
      this.notice(t('wk.noMic'));
      return;
    }
    // Released while the permission dialog was up: nothing to record.
    if (!this.holding || this.recordingP) return;
    useWalkie.setState({ recording: true });
    const p = platform.audio.record(WALKIE.maxClipMs).catch(() => ({ uri: '', durationMs: 0, bytes: 0 }));
    this.recordingP = p;
    void p.finally(() => {
      if (this.recordingP === p) useWalkie.setState({ recording: false });
    });
  }

  /** Hold released: send the clip (too short or too big → dropped). */
  async end(): Promise<boolean> {
    this.holding = false;
    const p = this.recordingP;
    if (!p) return false;
    await platform.audio.stopRecording().catch(() => undefined);
    const r = await p.catch(() => null);
    this.recordingP = null;
    useWalkie.setState({ recording: false });
    if (!r?.uri) return false;
    try {
      if (r.durationMs < 400) return false;
      if (r.bytes > WALKIE.maxClipBytes) {
        this.notice(t('wk.tooLong'));
        return false;
      }
      const audioB64 = await new File(r.uri).base64();
      return await this.send({ kind: 'voice', audioB64 });
    } finally {
      try {
        new File(r.uri).delete();
      } catch {
        // already gone
      }
    }
  }

  private async cancel(): Promise<void> {
    await platform.audio.stopRecording().catch(() => undefined);
    const r = await this.recordingP?.catch(() => null);
    this.recordingP = null;
    useWalkie.setState({ recording: false });
    if (r?.uri) {
      try {
        new File(r.uri).delete();
      } catch {
        // already gone
      }
    }
  }

  private async send(body: { kind: 'voice'; audioB64: string } | { kind: 'emote'; emoteId: string }): Promise<boolean> {
    const me = this.me.deviceId;
    const now = Date.now();
    if (!useApp.getState().settings.walkieEnabled) return false;
    const { playIds, visualOnlyIds } = audioTargetsForWalkie(useConvoyTopo.getState().topo, me, [me, ...this.recipients()]);
    if (!playIds.length && !visualOnlyIds.length) {
      this.notice(t('wk.nobody'));
      return false;
    }
    if (!this.tx.allow(me, now)) return false;
    const id = `wk-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const op: WalkieOp = { v: 1, op: 'walkie', id, from: me, carDriverId: driverOf(me), t: now, ...body };
    // Audio only to each car's speaker; passengers of a car with a driver get the op without the clip.
    const { audioB64: _clip, ...lite } = op;
    const sends = [
      ...playIds.map((p) => this.crews.liveSend(p, 'drive-along', 'walkie', op, WALKIE.relayGapMs)),
      ...visualOnlyIds.map((p) => this.crews.liveSend(p, 'drive-along', 'walkie', lite, WALKIE.relayGapMs)),
    ];
    const ok = (await Promise.all(sends.map((s) => s.catch(() => false)))).some(Boolean);
    if (!ok) this.notice(t('wk.notSent'));
    return ok;
  }

  private onMsg(sender: string, raw: unknown): void {
    const st = useApp.getState();
    const op = parseWalkieOp(raw, sender);
    const now = Date.now();
    if (!op || !st.settings.walkieEnabled || walkieStale(op, now) || !this.rx.allow(sender, now)) return;
    const me = this.me.deviceId;
    const myCar = driverOf(me);
    // Same car: they heard it live (also trust op.carDriverId in case copilot-join is in flight).
    if (driverOf(sender) === myCar || op.carDriverId === myCar) return;
    const name = st.allFriends[sender]?.profile.name ?? '';
    this.notice(t('wk.heard', { name }));
    // One speaker per car: the driver (or a solo member) plays it; passengers only see the toast.
    // Never play walkie audio in background quiet-driving mode unless in an active convoy.
    const inConvoy = !!useDriveAlong.getState().session;
    if (myCar !== me || !st.settings.walkieAutoPlay || (!inConvoy && isBackgroundQuietDriving())) return;
    if (op.kind === 'emote') {
      const preset = EMOTE_PRESETS.find((p) => p === op.emoteId);
      if (preset) this.playEmote(preset);
      return;
    }
    if (!op.audioB64 || !this.queue.push(op)) return;
    if (this.queue.size === 1) void this.drain(op);
  }

  /** Plays queued clips one after another (queue of 2; no timers beyond the clip itself). */
  private async drain(first: WalkieOp): Promise<void> {
    let op: WalkieOp | undefined = first;
    while (op) {
      if (op.audioB64 && !walkieStale(op, Date.now())) {
        const f = new File(Paths.cache, `walkie-${op.id.replace(/[^\w-]/g, '')}.m4a`);
        try {
          await f.write(op.audioB64, { encoding: 'base64' });
          await platform.audio.playClip(f.uri, { duckUnderVoice: true, once: true });
        } catch (e) {
          recordError('js', e);
        } finally {
          try {
            f.delete();
          } catch {
            // already gone
          }
        }
      }
      op = this.queue.shift();
    }
  }

  private notice(text: string): void {
    useWalkie.setState({ notice: { text, at: Date.now() } });
  }
}
