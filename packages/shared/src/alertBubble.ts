/**
 * Alert bubble queue (D85): which transient alert the floating bubble over other apps shows next. Pure and clock-free
 * (every call takes `now`); the app controller turns the returned actions into native show/hide calls and drives it
 * only from events (a new alert, the bubble's own "done" event), never by polling.
 *
 * Rules: one bubble at a time. Priority SOS > hazard > approaching crewmate > message / emote, then oldest first.
 * The same key coalesces: on screen it is updated in place (timer restarts), queued it keeps its place and takes the
 * newest text; emotes and messages count up ("×3"). A full queue drops the lowest priority, oldest item first, never
 * an SOS. An SOS preempts any other bubble on screen. Items that waited past their kind's freshness window are dropped
 * instead of shown late.
 */
export type BubbleKind = 'sos' | 'hazard' | 'approach' | 'message' | 'emote';

export const ALERT_BUBBLE = {
  /** On-screen time per alert (the native side clamps to 2–15 s). */
  showMs: { sos: 10_000, hazard: 6_000, approach: 5_000, message: 5_000, emote: 4_000 },
  /** A queued alert older than this (since its last update) is dropped rather than shown late. */
  staleMs: { sos: 15 * 60_000, hazard: 30_000, approach: 60_000, message: 120_000, emote: 60_000 },
  priority: { sos: 4, hazard: 3, approach: 2, message: 1, emote: 1 },
  /** Kinds whose repeats count up on the bubble; others just replace the text. */
  counted: { sos: false, hazard: false, approach: false, message: true, emote: true },
  /** Waiting alerts kept besides the one on screen. */
  maxQueued: 4,
} as const satisfies {
  showMs: Record<BubbleKind, number>;
  staleMs: Record<BubbleKind, number>;
  priority: Record<BubbleKind, number>;
  counted: Record<BubbleKind, boolean>;
  maxQueued: number;
};

export interface BubbleInput {
  kind: BubbleKind;
  /** Coalescing key, e.g. `emote:<deviceId>`, `hazard:<id>`, `sos:<deviceId>`. */
  key: string;
  title: string;
  body?: string;
  /** Accent colour (#RRGGBB). */
  color: string;
  /** App deep link opened on tap. */
  url?: string;
}

export interface BubbleItem extends BubbleInput {
  count: number;
  /** First seen (orders equal priorities). */
  at: number;
  /** Last coalesced update (drives staleness). */
  updatedAt: number;
}

export type BubbleAction = { do: 'show'; item: BubbleItem; durationMs: number } | { do: 'hide' } | { do: 'none' };

const NONE: BubbleAction = { do: 'none' };
const HIDE: BubbleAction = { do: 'hide' };

function merge(old: BubbleItem, input: BubbleInput, now: number): BubbleItem {
  const count = ALERT_BUBBLE.counted[input.kind] ? old.count + 1 : 1;
  return { ...input, count, at: old.at, updatedAt: now };
}

export class AlertBubbleQueue {
  private shown: BubbleItem | null = null;
  private queue: BubbleItem[] = [];

  /** The alert on screen, if any. */
  get current(): BubbleItem | null {
    return this.shown;
  }

  /** Alerts waiting (not counting the one on screen). */
  get waiting(): readonly BubbleItem[] {
    return this.queue;
  }

  push(input: BubbleInput, now: number): BubbleAction {
    const cur = this.shown;
    if (cur && cur.key === input.key) {
      this.shown = merge(cur, input, now);
      return this.showAction(this.shown);
    }
    const i = this.queue.findIndex((q) => q.key === input.key);
    if (i >= 0) this.queue[i] = merge(this.queue[i]!, input, now);
    else this.queue.push({ ...input, count: 1, at: now, updatedAt: now });
    this.trim();
    if (!cur) return this.advance(now);
    if (input.kind === 'sos' && cur.kind !== 'sos') {
      // Preempted: the transient alert is dropped, not re-queued (it was already seen for a moment).
      this.shown = null;
      return this.advance(now);
    }
    return NONE;
  }

  /** The bubble for `key` left the screen (timed out, tapped, or could not be drawn): show the next one. */
  done(key: string, now: number): BubbleAction {
    if (!this.shown || this.shown.key !== key) return NONE;
    this.shown = null;
    return this.advance(now);
  }

  /** Withdraw an alert (e.g. the crewmate's SOS ended). */
  remove(key: string, now: number): BubbleAction {
    this.queue = this.queue.filter((q) => q.key !== key);
    if (!this.shown || this.shown.key !== key) return NONE;
    this.shown = null;
    return this.advance(now);
  }

  /** Drop everything (app foregrounded, trip ended, setting off, permission gone). */
  clear(): BubbleAction {
    const had = this.shown !== null;
    this.shown = null;
    this.queue = [];
    return had ? HIDE : NONE;
  }

  private showAction(item: BubbleItem): BubbleAction {
    return { do: 'show', item, durationMs: ALERT_BUBBLE.showMs[item.kind] };
  }

  /** Pick the next fresh alert; hide when none is left. Only called with nothing on screen. */
  private advance(now: number): BubbleAction {
    this.queue = this.queue.filter((q) => now - q.updatedAt <= ALERT_BUBBLE.staleMs[q.kind]);
    let best = -1;
    for (let i = 0; i < this.queue.length; i++) {
      const q = this.queue[i]!;
      const b = best < 0 ? null : this.queue[best]!;
      if (!b || ALERT_BUBBLE.priority[q.kind] > ALERT_BUBBLE.priority[b.kind] || (ALERT_BUBBLE.priority[q.kind] === ALERT_BUBBLE.priority[b.kind] && q.at < b.at)) best = i;
    }
    if (best < 0) return HIDE;
    const [next] = this.queue.splice(best, 1);
    this.shown = next!;
    return this.showAction(next!);
  }

  /** Keep at most `maxQueued` waiting: drop the lowest priority, oldest non-SOS first. */
  private trim(): void {
    while (this.queue.length > ALERT_BUBBLE.maxQueued) {
      let worst = -1;
      for (let i = 0; i < this.queue.length; i++) {
        const q = this.queue[i]!;
        if (q.kind === 'sos') continue;
        const w = worst < 0 ? null : this.queue[worst]!;
        if (!w || ALERT_BUBBLE.priority[q.kind] < ALERT_BUBBLE.priority[w.kind] || (ALERT_BUBBLE.priority[q.kind] === ALERT_BUBBLE.priority[w.kind] && q.at < w.at)) worst = i;
      }
      if (worst < 0) return;
      this.queue.splice(worst, 1);
    }
  }
}
