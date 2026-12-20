/** F3 emotes: presets, rate limiting, and driver-safe overlay placement. */

export const EMOTE_PRESETS = [
  'getMeFood',
  'areWeThereYet',
  'whereAreYou',
  'hurryUp',
  'callMe',
  'honkHonk',
  'onMyWay',
  'missYou',
  // Friendly pings (D58). On the wire they travel as their legacy fallback + `p2`, so older builds still show something.
  'thinkingOfYou',
  'imHere',
  'needRide',
  'welcomeHome',
  'chargeUp',
  'driveSafe',
  'thanks',
  // Seasonal holiday pack (p2 wire-compatible with older clients).
  'snowball',
  'sleigh',
  'cocoa',
] as const;
export type EmotePreset = (typeof EMOTE_PRESETS)[number];

export const HOLIDAY_PRESETS: readonly EmotePreset[] = ['snowball', 'sleigh', 'cocoa'];

/** The presets every build since F3 understands. */
export const LEGACY_PRESETS = ['getMeFood', 'areWeThereYet', 'whereAreYou', 'hurryUp', 'callMe', 'honkHonk', 'onMyWay', 'missYou'] as const;
export type LegacyPreset = (typeof LEGACY_PRESETS)[number];

/** What an older build shows for a newer preset (it drops unknown presets). */
export const PRESET_FALLBACK: Record<EmotePreset, LegacyPreset> = {
  getMeFood: 'getMeFood',
  areWeThereYet: 'areWeThereYet',
  whereAreYou: 'whereAreYou',
  hurryUp: 'hurryUp',
  callMe: 'callMe',
  honkHonk: 'honkHonk',
  onMyWay: 'onMyWay',
  missYou: 'missYou',
  thinkingOfYou: 'missYou',
  imHere: 'onMyWay',
  needRide: 'callMe',
  welcomeHome: 'missYou',
  chargeUp: 'callMe',
  driveSafe: 'missYou',
  thanks: 'missYou',
  snowball: 'honkHonk',
  sleigh: 'onMyWay',
  cocoa: 'missYou',
};

/** Calm presets that ask nothing of a driver: the only quick set offered while the friend drives. */
export const DRIVING_SAFE: readonly EmotePreset[] = ['driveSafe', 'thinkingOfYou', 'missYou', 'onMyWay', 'thanks', 'cocoa'];

export type WireEmote = EmoteMessage & { p2?: string };

/** Wire form: newer presets go out as their legacy fallback with the real one in `p2` (older readers ignore it). */
export function toWire(m: EmoteMessage): WireEmote {
  if (m.preset === 'custom' || PRESET_FALLBACK[m.preset] === m.preset) return m;
  return { ...m, preset: PRESET_FALLBACK[m.preset], p2: m.preset };
}

/** Reads a wire emote: a known `p2` wins; an unknown one (a newer build's preset) degrades to the fallback. */
export function fromWire(raw: unknown): EmoteMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const { p2, ...rest } = raw as Record<string, unknown>;
  if (typeof rest.preset !== 'string') return null;
  const msg = rest as unknown as EmoteMessage;
  if (typeof p2 === 'string' && (EMOTE_PRESETS as readonly string[]).includes(p2)) msg.preset = p2 as EmotePreset;
  return msg;
}

export const EMOTE_LIMITS = {
  /** Custom clips: ≤ 5 s and ≤ 60 KB (AAC mono ~64 kbps ≈ 40 KB for 5 s). */
  maxClipMs: 5000,
  maxClipBytes: 60_000,
  /** While the recipient drives: 1 emote per sender per recipient per 2 min. */
  drivingIntervalMs: 2 * 60_000,
  /** Driving popup auto-dismiss (≤ 3 s, no tap). */
  drivingDismissMs: 2800,
  idleDismissMs: 6000,
} as const;

export interface EmoteMessage {
  preset: EmotePreset | 'custom';
  /** Custom audio clip, base64 AAC, when preset === 'custom'. */
  clip?: string;
  clipMs?: number;
  /** Sender's label for custom clips. */
  label?: string;
  /** Sender's client key: stable across re-sends so the recipient counts each emote once. */
  k?: string;
  /**
   * D139: sent from a chat, paired with the chat message whose id is `k`: `crew:<circleId>` for a crew thread, `dm`
   * for the 1:1 thread. Older builds ignore it.
   */
  th?: string;
}

export function validateEmote(m: EmoteMessage): string | null {
  if (m.preset !== 'custom' && !EMOTE_PRESETS.includes(m.preset)) return 'unknown preset';
  if (m.preset === 'custom') {
    if (!m.clip) return 'missing clip';
    if ((m.clipMs ?? 0) > EMOTE_LIMITS.maxClipMs + 250) return 'clip too long';
    // base64 → bytes
    if (Math.floor((m.clip.length * 3) / 4) > EMOTE_LIMITS.maxClipBytes) return 'clip too large';
    if (m.label && m.label.length > 24) return 'label too long';
  }
  return null;
}

/**
 * Receiver-side rate limit while driving (the sender also enforces it from the recipient's presence, but the
 * recipient is the authority): drop extra emotes from the same sender within the interval.
 */
export class DrivingEmoteLimiter {
  private readonly last = new Map<string, number>();

  allow(sender: string, t: number, recipientDriving: boolean): boolean {
    if (!recipientDriving) return true;
    const prev = this.last.get(sender);
    if (prev !== undefined && t - prev < EMOTE_LIMITS.drivingIntervalMs) return false;
    this.last.set(sender, t);
    return true;
  }
}

// --- Driver-safe overlay placement ---------------------------------------------------------------------------------

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * Pick a spot for the emote popup that overlaps none of the occupied regions (turn banners, speed/limit, route
 * line, alerts…), preferring areas far from the route line's screen projection. Returns null if nothing fits: the
 * emote then shows as a small chip in the reserved emote slot instead.
 */
export function placeOverlay(
  screen: { w: number; h: number },
  size: { w: number; h: number },
  occupied: Rect[],
  routePoints: { x: number; y: number }[] = [],
  margin = 12,
): Rect | null {
  const step = 16;
  const occN = occupied.length;
  const maxY = screen.h - margin - size.h;
  const maxX = screen.w - margin - size.w;
  if (maxX < margin || maxY < margin) return null;

  // Spatial grid (64 px cells) over routePoints for O(1) hit-rejection and local <=400 px distance lookup.
  const hasRoute = routePoints.length > 0;
  const CELL = 64;
  let rGrid: Map<number, { x: number; y: number }[]> | null = null;
  if (hasRoute) {
    rGrid = new Map();
    for (let i = 0; i < routePoints.length; i++) {
      const p = routePoints[i]!;
      const gx = Math.floor(p.x / CELL);
      const gy = Math.floor(p.y / CELL);
      const key = ((gx + 4096) << 14) | ((gy + 4096) & 0x3fff);
      let b = rGrid.get(key);
      if (!b) {
        b = [];
        rGrid.set(key, b);
      }
      b.push(p);
    }
  }

  let bestX = 0;
  let bestY = 0;
  let bestScore = -Infinity;
  const targetY = screen.h * 0.4;
  const halfW = size.w * 0.5;
  const halfH = size.h * 0.5;
  const CAP2 = 400 * 400;

  for (let y = margin; y <= maxY; y += step) {
    const py0 = y - margin;
    const py1 = y + size.h + margin;
    const cy = y + halfH;
    const bandScore = -Math.abs(cy - targetY) * 0.3;
    const hitGy0 = Math.floor(py0 / CELL);
    const hitGy1 = Math.floor(py1 / CELL);
    const distGy0 = Math.floor((cy - 400) / CELL);
    const distGy1 = Math.floor((cy + 400) / CELL);

    for (let x = margin; x <= maxX; x += step) {
      // If even the maximum possible routeScore (400 or 200) cannot beat bestScore, skip immediately.
      if ((hasRoute ? 400 : 200) + bandScore <= bestScore) continue;
      const px0 = x - margin;
      const px1 = x + size.w + margin;
      let blocked = false;
      for (let i = 0; i < occN; i++) {
        const o = occupied[i]!;
        if (px0 < o.x + o.w && o.x < px1 && py0 < o.y + o.h && o.y < py1) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      let routeScore = 200;
      if (rGrid) {
        const hitGx0 = Math.floor(px0 / CELL);
        const hitGx1 = Math.floor(px1 / CELL);
        let hitsRoute = false;
        for (let gy = hitGy0; gy <= hitGy1 && !hitsRoute; gy++) {
          for (let gx = hitGx0; gx <= hitGx1 && !hitsRoute; gx++) {
            const b = rGrid.get(((gx + 4096) << 14) | ((gy + 4096) & 0x3fff));
            if (!b) continue;
            for (let k = 0; k < b.length; k++) {
              const p = b[k]!;
              if (p.x >= px0 && p.x <= px1 && p.y >= py0 && p.y <= py1) {
                hitsRoute = true;
                break;
              }
            }
          }
        }
        if (hitsRoute) continue;

        const cx = x + halfW;
        let min2 = CAP2;
        const distGx0 = Math.floor((cx - 400) / CELL);
        const distGx1 = Math.floor((cx + 400) / CELL);
        for (let gy = distGy0; gy <= distGy1; gy++) {
          for (let gx = distGx0; gx <= distGx1; gx++) {
            const b = rGrid.get(((gx + 4096) << 14) | ((gy + 4096) & 0x3fff));
            if (!b) continue;
            for (let k = 0; k < b.length; k++) {
              const p = b[k]!;
              const dx = p.x - cx;
              const dy = p.y - cy;
              const d2 = dx * dx + dy * dy;
              if (d2 < min2) min2 = d2;
            }
          }
        }
        routeScore = min2 === CAP2 ? 400 : Math.sqrt(min2);
      }

      const score = routeScore + bandScore;
      if (score > bestScore) {
        bestScore = score;
        bestX = x;
        bestY = y;
      }
    }
  }
  return bestScore === -Infinity ? null : { x: bestX, y: bestY, w: size.w, h: size.h };
}

/** One emoji per emote, used for the edge pop-ins (custom voice clips use the microphone). */
export const EMOTE_EMOJI: Record<EmotePreset | 'custom', string> = {
  getMeFood: '🍔',
  areWeThereYet: '⏳',
  whereAreYou: '📍',
  hurryUp: '⏩',
  callMe: '📞',
  honkHonk: '📯',
  onMyWay: '🚗',
  missYou: '💜',
  thinkingOfYou: '💭',
  imHere: '🏁',
  needRide: '🚕',
  welcomeHome: '🏠',
  chargeUp: '🔋',
  driveSafe: '🛡️',
  thanks: '🙏',
  snowball: '❄️',
  sleigh: '🛷',
  cocoa: '☕',
  custom: '🎙️',
};

/** Reverse lookup from emoji glyph to preset (all 18 presets have unique emoji). */
const EMOJI_TO_PRESET: ReadonlyMap<string, EmotePreset> = new Map(
  EMOTE_PRESETS.map((p) => [EMOTE_EMOJI[p], p]),
);

/** Zero-width sentinel prefix so emote chat messages never collide with normal user text starting with an emoji. */
const EMOTE_CHAT_SENTINEL = '\u200B';

/** Encodes an emote as a backwards-compatible chat message string (older builds render it as plain readable text). */
export function encodeEmoteChat(preset: EmotePreset, label: string): string {
  const clean = label.trim();
  return clean ? `${EMOTE_CHAT_SENTINEL}${EMOTE_EMOJI[preset]} ${clean}` : `${EMOTE_CHAT_SENTINEL}${EMOTE_EMOJI[preset]}`;
}

/** Recognizes an emote chat message encoded by `encodeEmoteChat` (never false-positives on normal user prose). */
export function decodeEmoteChat(text: string): EmotePreset | null {
  if (!text.startsWith(EMOTE_CHAT_SENTINEL)) return null;
  const body = text.slice(EMOTE_CHAT_SENTINEL.length).trim();
  if (!body || body.length > 48 || body.includes('\n')) return null;
  for (const [emoji, preset] of EMOJI_TO_PRESET) {
    if (body === emoji || body.startsWith(`${emoji} `)) return preset;
  }
  return null;
}

export const EMOTE_STACK_WINDOW_MS = 5 * 60_000;

export interface ChatLike {
  id: string;
  from: string;
  mine: boolean;
  text: string;
  t: number;
  att?: unknown;
}

export type StackedChatItem<T extends ChatLike> =
  | { kind: 'message'; key: string; msg: T }
  | { kind: 'emote'; key: string; preset: EmotePreset; count: number; first: T; last: T; items: T[] };

/**
 * Collapses consecutive identical emote messages from the same sender (within `windowMs`) into a single stacked
 * emote item (`×1`, `×2`, `×3`, ..., `×100`) instead of spamming separate bubbles.
 */
export function stackChatMessages<T extends ChatLike>(
  msgs: readonly T[],
  windowMs = EMOTE_STACK_WINDOW_MS,
): StackedChatItem<T>[] {
  const out: StackedChatItem<T>[] = [];
  for (const m of msgs) {
    const preset = !m.att ? decodeEmoteChat(m.text) : null;
    if (!preset) {
      out.push({ kind: 'message', key: m.id, msg: m });
      continue;
    }
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.kind === 'emote' &&
      prev.preset === preset &&
      prev.last.from === m.from &&
      prev.last.mine === m.mine &&
      Math.abs(m.t - prev.last.t) <= windowMs
    ) {
      prev.count += 1;
      prev.last = m;
      prev.items.push(m);
    } else {
      out.push({ kind: 'emote', key: m.id, preset, count: 1, first: m, last: m, items: [m] });
    }
  }
  return out;
}

