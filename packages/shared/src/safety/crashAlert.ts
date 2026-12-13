/**
 * Crash crew alert (D77): opt-in, off by default. With it off a crash-like spike only notifies the phone's owner (F1).
 * With it on, the spike opens a full-screen countdown; "I'm OK" cancels, expiry starts the D73 SOS to the crew.
 * Never calls emergency services. Pure logic: the phone feeds spikes and the clock. Covered by test/crashAlert.test.ts.
 */
export const CRASH_ALERT = {
  /** Countdown before the crew is alerted. */
  countdownS: 30,
  /** Spikes this soon after a countdown began (or was answered) are the same crash: no second countdown. */
  cooldownS: 300,
} as const;

export type CrashAlertPhase = 'idle' | 'counting';

export class CrashAlert {
  private startedAt: number | null = null;
  private lastAt = -Infinity;

  constructor(private readonly th: typeof CRASH_ALERT = CRASH_ALERT) {}

  get phase(): CrashAlertPhase {
    return this.startedAt === null ? 'idle' : 'counting';
  }

  /** When the countdown ends (null when idle). */
  get endsAt(): number | null {
    return this.startedAt === null ? null : this.startedAt + this.th.countdownS * 1000;
  }

  /**
   * A crash-like spike. True when a countdown starts. Not when opted out, a passenger, an SOS is already on, a
   * countdown is running, or inside the cooldown of the last one.
   */
  spike(now: number, o: { optedIn: boolean; passenger?: boolean; sosActive?: boolean }): boolean {
    if (!Number.isFinite(now) || !o.optedIn || o.passenger || o.sosActive) return false;
    if (this.startedAt !== null || now - this.lastAt < this.th.cooldownS * 1000) return false;
    this.startedAt = now;
    this.lastAt = now;
    return true;
  }

  /** "I'm OK". */
  cancel(now: number): void {
    if (this.startedAt === null || !Number.isFinite(now)) return;
    this.startedAt = null;
    this.lastAt = now;
  }

  /** True exactly once, when the countdown runs out: send the SOS. */
  tick(now: number): boolean {
    if (this.startedAt === null || !Number.isFinite(now) || now < this.startedAt + this.th.countdownS * 1000) return false;
    this.startedAt = null;
    this.lastAt = now;
    return true;
  }
}
