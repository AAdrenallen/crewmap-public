/**
 * Notifications held while the user drives with the app in the background (D142), and friend-alert quiet hours.
 * Pure: no platform imports. Tunables in `NOTIF_QUEUE`.
 */

export const NOTIF_QUEUE = {
  /** At most this many held notifications; the oldest go first. */
  max: 24,
  /** A held notification older than this is dropped (stale news). */
  ttlMs: 3 * 60 * 60_000,
  /** Titles listed in a summary before "+n". */
  summaryLines: 4,
} as const;

export interface HeldNotif<D = unknown> {
  /** De-duplication key: the notification identifier, else title + body. */
  key: string;
  title: string;
  body: string;
  data: D;
  identifier?: string;
  silent?: boolean;
  channel?: 'circle' | 'alerts';
  /** For a held scheduled notification: when it was due. */
  at?: number;
  /** When it was held. */
  heldAt: number;
}

export function heldKey(identifier: string | undefined, title: string, body: string): string {
  return identifier ? `id:${identifier}` : `tb:${title}\u0000${body}`;
}

/** Adds (or replaces, same key: the newer one wins and moves to the end), drops expired, keeps the newest `max`. */
export function holdNotif<D>(queue: readonly HeldNotif<D>[], n: HeldNotif<D>, now: number): HeldNotif<D>[] {
  const out = queue.filter((q) => q.key !== n.key && now - q.heldAt < NOTIF_QUEUE.ttlMs);
  out.push(n);
  return out.length > NOTIF_QUEUE.max ? out.slice(out.length - NOTIF_QUEUE.max) : out;
}

/** Removes one key (a cancelled notification is not delivered later). */
export function dropHeld<D>(queue: readonly HeldNotif<D>[], identifier: string): HeldNotif<D>[] {
  const key = heldKey(identifier, '', '');
  return queue.filter((q) => q.key !== key);
}

export type HeldDelivery<D> =
  | { kind: 'none'; reschedule: HeldNotif<D>[] }
  | { kind: 'one'; item: HeldNotif<D>; reschedule: HeldNotif<D>[] }
  | { kind: 'summary'; count: number; lines: string[]; more: number; reschedule: HeldNotif<D>[] };

/**
 * What to post when the drive ends or the app opens: nothing, the single held notification as it was, or one summary.
 * Held scheduled notifications whose time is still ahead are returned in `reschedule`, not summarised.
 */
export function deliverHeld<D>(queue: readonly HeldNotif<D>[], now: number): HeldDelivery<D> {
  const live = queue.filter((q) => now - q.heldAt < NOTIF_QUEUE.ttlMs);
  const reschedule = live.filter((q) => q.at !== undefined && q.at > now);
  const due = live.filter((q) => !(q.at !== undefined && q.at > now));
  if (!due.length) return { kind: 'none', reschedule };
  if (due.length === 1) return { kind: 'one', item: due[0]!, reschedule };
  const newest = [...due].reverse();
  const lines = newest.slice(0, NOTIF_QUEUE.summaryLines).map((q) => q.title || q.body);
  return { kind: 'summary', count: due.length, lines, more: due.length - lines.length, reschedule };
}

/** Minutes since local midnight. */
export function minuteOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** Inside a [start, end) window of minutes since midnight; wraps past midnight when start > end; start === end = off. */
export function inQuietHours(nowMin: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return false;
  return startMin < endMin ? nowMin >= startMin && nowMin < endMin : nowMin >= startMin || nowMin < endMin;
}

/** Notification types that quiet hours make silent. Never safety (SOS, crash, check-in), ring, chat or crew pings. */
export const QUIET_HOURS_TYPES: readonly string[] = ['arrival', 'departure', 'moment', 'emote', 'friendAlert', 'driveAlong', 'music'];

/** HH:MM (24 h) for minutes since midnight. */
export function formatMinuteOfDay(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
