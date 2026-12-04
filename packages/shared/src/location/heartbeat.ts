// D105 ghost heartbeat: with the battery low (or the OS in power-save) the phone never goes fully silent, but it also
// stops the continuous location request. It sends one coarse ping every HEARTBEAT_MIN_MS, plus one on a motion
// transition or a local Wi-Fi place match (no GPS at all for the latter). Pure state machine; the app drives the I/O.

export type HeartbeatMode = 'normal' | 'minimal';
export type HeartbeatTrigger = 'motion' | 'wifi';
export type HeartbeatAction = 'none' | 'fix' | 'place';

export const HEARTBEAT = {
  /** A ping is due at least this often while minimal. */
  minMs: 12 * 60_000,
  /** Enter minimal at or below this battery %, leave above `exitPct` (hysteresis) or when charging. */
  enterPct: 18,
  exitPct: 25,
  /** One-shot coarse fix budget. */
  fixTimeoutMs: 15_000,
  /** Transition triggers closer than this to the previous ping are absorbed (classifier flaps). */
  minGapMs: 60_000,
} as const;
export const HEARTBEAT_MIN_MS = HEARTBEAT.minMs;

export interface HeartbeatInputs {
  enabled: boolean;
  /** Null = unknown. */
  batteryPct: number | null;
  charging: boolean;
  powerSave: boolean;
}

export class HeartbeatPlan {
  private mode_: HeartbeatMode = 'normal';
  private lastPingAt = 0;
  private lastMotion: boolean | null = null;
  private lastWifiPlace: string | null = null;

  get mode(): HeartbeatMode {
    return this.mode_;
  }

  /** Feed the latest inputs; returns the (hysteresis-filtered) mode. Entering restarts the cadence at `now`. */
  update(i: HeartbeatInputs, now: number): HeartbeatMode {
    const low = i.batteryPct !== null && i.batteryPct <= HEARTBEAT.enterPct;
    const recovered = i.batteryPct === null || i.batteryPct > HEARTBEAT.exitPct;
    let next = this.mode_;
    if (!i.enabled || i.charging) next = 'normal';
    else if (this.mode_ === 'normal') next = low || i.powerSave ? 'minimal' : 'normal';
    else if (recovered && !i.powerSave) next = 'normal';
    if (next !== this.mode_) {
      this.mode_ = next;
      this.lastMotion = null;
      this.lastWifiPlace = null;
      if (next === 'minimal') this.lastPingAt = now;
    }
    return this.mode_;
  }

  /** A one-shot coarse fix is due (cadence only; transitions go through `trigger`). */
  due(now: number): boolean {
    return this.mode_ === 'minimal' && now - this.lastPingAt >= HEARTBEAT.minMs;
  }

  /** Call after any presence went out in minimal mode. */
  sent(now: number): void {
    this.lastPingAt = now;
  }

  /**
   * motion: `value` is moving (true) or still (false); only a flip pings. wifi: `value` is the matched place id
   * (null = no match); only a new match pings, and it needs no GPS ('place'). All rate-limited by minGapMs.
   */
  trigger(kind: HeartbeatTrigger, value: boolean | string | null, now: number): HeartbeatAction {
    if (this.mode_ !== 'minimal') return 'none';
    let flip: boolean;
    if (kind === 'motion') {
      const moving = value === true;
      flip = this.lastMotion !== null && this.lastMotion !== moving;
      this.lastMotion = moving;
    } else {
      const id = typeof value === 'string' ? value : null;
      flip = id !== null && id !== this.lastWifiPlace;
      this.lastWifiPlace = id;
    }
    if (!flip || now - this.lastPingAt < HEARTBEAT.minGapMs) return 'none';
    return kind === 'wifi' ? 'place' : 'fix';
  }
}

/** Receiver side: a friend this low and not charging is on the low-battery heartbeat. */
export function isLowBattery(bat: number | null, charging: boolean): boolean {
  return bat !== null && !charging && bat <= HEARTBEAT.enterPct;
}
