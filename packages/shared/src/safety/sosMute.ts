/**
 * Per-sender SOS mute (D80): a receiver can silence one crewmate's SOS alarm for a while. A muted SOS is still
 * delivered, logged and shown in the app; only the alarm and the full-screen alert are skipped. Pure logic; tunables
 * are covered by test/sosMute.test.ts.
 */
export const SOS_MUTE = {
  /** Timed mute choices, hours. The third choice is "until I turn it back on". */
  durationsH: [1, 24],
  /** Suggest a mute once a sender starts this many SOS inside the window. */
  suggestAfter: 3,
  suggestWindowS: 3600,
} as const;

export type SosMuteChoice = '1h' | '24h' | 'manual';

/** One sender's mute: `until` ms, or null for "until I turn it back on" (JSON-safe, unlike Infinity). */
export interface SosMute {
  until: number | null;
}

export type SosMutes = Record<string, SosMute>;

export function sosMuteFor(choice: SosMuteChoice, now: number): SosMute {
  if (choice === 'manual') return { until: null };
  const h = choice === '1h' ? SOS_MUTE.durationsH[0] : SOS_MUTE.durationsH[1];
  return { until: now + h * 3600_000 };
}

export function sosMuted(mutes: SosMutes | undefined, sender: string, now: number): boolean {
  const m = mutes?.[sender];
  if (!m) return false;
  return m.until === null || now < m.until;
}

/** Drops expired mutes (keeps "until I turn it back on"). */
export function pruneSosMutes(mutes: SosMutes | undefined, now: number): SosMutes {
  const out: SosMutes = {};
  for (const [k, m] of Object.entries(mutes ?? {})) if (m.until === null || now < m.until) out[k] = m;
  return out;
}

/** How a new SOS from `sender` reaches me: alarm (sound, DND bypass, full screen) or silent (banner + quiet notice). */
export function sosDelivery(mutes: SosMutes | undefined, sender: string, now: number): 'alarm' | 'silent' {
  return sosMuted(mutes, sender, now) ? 'silent' : 'alarm';
}

/**
 * Counts SOS starts per sender (feed it the inbox 'new' events, not repeats: one honest SOS sends an update every
 * minute). Suggests a mute once per window when a sender reaches `suggestAfter` starts, unless already muted.
 */
export class SosSpamWatch {
  private readonly starts = new Map<string, number[]>();
  private readonly suggestedAt = new Map<string, number>();

  /** Records a new SOS start; true when the receiver should be offered "Mute SOS from <name>". */
  started(sender: string, now: number, mutes?: SosMutes): boolean {
    const win = SOS_MUTE.suggestWindowS * 1000;
    const list = (this.starts.get(sender) ?? []).filter((t) => now - t < win);
    list.push(now);
    this.starts.set(sender, list);
    if (sosMuted(mutes, sender, now)) return false;
    if (list.length < SOS_MUTE.suggestAfter) return false;
    const last = this.suggestedAt.get(sender);
    if (last !== undefined && now - last < win) return false;
    this.suggestedAt.set(sender, now);
    return true;
  }
}
