import { SimplePool } from 'nostr-tools/pool';
import { normalizeURL } from 'nostr-tools/utils';
import { acceptEvent, type RelayPool } from '@crewmap/p2p';

/** nostr-tools pings every relay each 29 s; on React Native each ping is a full REQ round trip. */
export const PING_EVERY_MS = 120_000;
/**
 * Sentinel socket keep-alive: 4.5 min, under the ~5 min idle timeout common on carrier NATs and relay proxies, so the
 * one idle socket costs ~13 radio wake-ups an hour instead of 30 per relay. Unmeasured on real NATs (docs/PROGRESS.md).
 */
export const SENTINEL_PING_MS = 270_000;

/**
 * Idle-radio counters for the dev state dump (`crewmapdev://dev/state?action=dump` → CMSTATE `radio`), to check the
 * battery budget on a phone next to tools/device/battery-window.sh. Plain counters: no timers, no I/O.
 */
export const radioStats = {
  since: Date.now(),
  mode: 'full' as 'full' | 'sentinel' | 'closed',
  /** Narrowed to the sentinel socket / closed everything (no live process). */
  sentinelEnters: 0,
  closedFallbacks: 0,
  /** Widened from sentinel: a wake-worthy arrival or an acked send. */
  sentinelWakes: 0,
  widens: 0,
};

type InnerRelay = { pingFrequency: number; pingIntervalHandle?: ReturnType<typeof setInterval>; pingpong?: () => void };
const relaysOf = (pool: RelayPool) => (pool as unknown as { relays: Map<string, InnerRelay> }).relays;
/** Pool keys are nostr-tools-normalized; compare URLs loosely (case, trailing slash). */
export const sameRelay = (a: string, b: string): boolean => {
  try {
    return normalizeURL(a) === normalizeURL(b);
  } catch {
    return a.toLowerCase().replace(/\/+$/, '') === b.toLowerCase().replace(/\/+$/, '');
  }
};

/**
 * The single relay pool shared by every crew, the mailbox and invites: one WebSocket per relay however many crews
 * exist. Keep-alives are stretched from 29 s to 2 min (4x fewer radio wake-ups per relay); a dead socket is still
 * detected and reconnected, just up to ~2 min later, which the next catch-up covers.
 */
/** Keep-alive chosen per relay by setRelayPing, so a relay object re-created after a drop keeps it. */
const pingChoice = new Map<string, number>();
const dropListeners = new Set<(url: string) => void>();

/** Local EWMA relay health scores (latency + ACK success) to demote sluggish/blocking public relays on writes. */
const relayHealth = new Map<string, { ewmaMs: number; failStreak: number }>();

export function noteRelayPublish(url: string, ok: boolean, ms: number): void {
  const k = pingKey(url);
  const prev = relayHealth.get(k);
  const sample = ok ? Math.max(20, Math.min(4000, ms)) : 4000;
  const ewmaMs = prev ? prev.ewmaMs * 0.7 + sample * 0.3 : sample;
  const failStreak = ok ? 0 : Math.min(10, (prev?.failStreak ?? 0) + 1);
  relayHealth.set(k, { ewmaMs, failStreak });
}

export function rankRelays(urls: string[]): string[] {
  if (urls.length <= 1 || relayHealth.size === 0) return urls;
  return [...urls].sort((a, b) => {
    const ha = relayHealth.get(pingKey(a));
    const hb = relayHealth.get(pingKey(b));
    const sa = ha ? ha.ewmaMs + ha.failStreak * 1500 : 500;
    const sb = hb ? hb.ewmaMs + hb.failStreak * 1500 : 500;
    return sa - sb;
  });
}

/** Called when the pool forgets a relay (its socket closed for good or failed): the sentinel uses it to fail over. */
export function onRelayDropped(cb: (url: string) => void): () => void {
  dropListeners.add(cb);
  return () => dropListeners.delete(cb);
}

/** A relay found dead by a status check: same path as a dropped socket, so every crew's sentinel moves once, together. */
export function reportRelayDown(url: string): void {
  for (const cb of dropListeners) cb(url);
}

const pingKey = (url: string): string => {
  try {
    return normalizeURL(url);
  } catch {
    return url;
  }
};

export function createRelayPool(): RelayPool {
  // `verifyEvent` is an option of the class under SimplePool, passed through (its type does not list it).
  const opts = { enablePing: true, enableReconnect: true, verifyEvent: acceptEvent };
  const pool = new SimplePool(opts as unknown as ConstructorParameters<typeof SimplePool>[0]);
  const relays = relaysOf(pool as unknown as RelayPool);
  const set = relays.set.bind(relays);
  relays.set = (url, relay) => {
    relay.pingFrequency = pingChoice.get(pingKey(url)) ?? PING_EVERY_MS;
    const r = relay as unknown as { onclose?: (() => void) | null };
    const prevOnClose = r.onclose;
    r.onclose = () => {
      prevOnClose?.();
      for (const cb of dropListeners) cb(url);
    };
    return set(url, relay);
  };
  const del = relays.delete.bind(relays);
  relays.delete = (url) => {
    const had = del(url);
    if (had) for (const cb of dropListeners) cb(url);
    return had;
  };
  const origPublish = pool.publish.bind(pool);
  pool.publish = (urls: string[], ev: Parameters<typeof origPublish>[1]) => {
    const start = Date.now();
    const ranked = rankRelays(urls);
    const ps = origPublish(ranked, ev);
    return ps.map((p, i) =>
      p.then(
        (v) => {
          noteRelayPublish(ranked[i]!, true, Date.now() - start);
          return v;
        },
        (err) => {
          noteRelayPublish(ranked[i]!, false, Date.now() - start);
          throw err;
        },
      ),
    );
  };
  return pool as unknown as RelayPool;
}

/** Re-time the keep-alive of already-open relays (nostr-tools fixes the interval at connect time). */
export function setRelayPing(pool: RelayPool, urls: string[], ms: number): void {
  for (const u of urls) pingChoice.set(pingKey(u), ms);
  const relays = relaysOf(pool);
  for (const [key, r] of relays) {
    if (!urls.some((u) => sameRelay(u, key)) || r.pingFrequency === ms) continue;
    r.pingFrequency = ms;
    if (r.pingIntervalHandle !== undefined && typeof r.pingpong === 'function') {
      clearInterval(r.pingIntervalHandle);
      r.pingIntervalHandle = setInterval(() => r.pingpong?.(), ms);
    }
  }
}
