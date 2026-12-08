import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import {
  deriveJoinCodeCandidatesAsync,
  deriveJoinCodeForTtl,
  JOIN_CODE_TTL_MS,
  JOIN_CODE_WEEK_BUCKET_MS,
  openJoinCode,
  sealJoinCode,
  type PwhashCost,
} from '../crypto/joinCode';
import { b64, unb64 } from '../crypto/sodium';
import { KIND_DURABLE, type NostrEvent, type RelayPool } from './types';

/** What the admin keeps to retract a published code (NIP-09 deletion needs the event's own key). */
export interface PublishedCode {
  code: string;
  inviteId: string;
  eventId: string;
  sk: string;
  expiresAt: number;
}

/** Admin: seal `link` under the code and publish it, expiring (NIP-40) with the chosen `ttlMs`. */
export async function publishJoinCode(
  pool: RelayPool,
  relays: string[],
  code: string,
  inviteId: string,
  link: string,
  now = Date.now(),
  cost?: PwhashCost,
  ttlMs = JOIN_CODE_TTL_MS,
): Promise<PublishedCode> {
  const safeTtl = Math.max(60_000, Math.min(ttlMs, JOIN_CODE_WEEK_BUCKET_MS));
  const expiresAt = now + safeTtl;
  const { topic, key } = deriveJoinCodeForTtl(code, now, safeTtl, cost);
  const sk = generateSecretKey();
  const ev = finalizeEvent(
    {
      kind: KIND_DURABLE,
      created_at: Math.floor(now / 1000),
      tags: [
        ['t', topic],
        ['expiration', String(Math.ceil(expiresAt / 1000))],
      ],
      content: b64(sealJoinCode(key, link, expiresAt)),
    },
    sk,
  ) as NostrEvent;
  await Promise.allSettled(pool.publish(relays, ev));
  return { code, inviteId, eventId: ev.id, sk: b64(sk), expiresAt };
}

/** Admin: best-effort NIP-09 deletion once the code is used or force-expired (the one-time invite inside is the real guard). */
export async function retractJoinCode(pool: RelayPool, relays: string[], pub: PublishedCode, now = Date.now()): Promise<void> {
  const ev = finalizeEvent(
    { kind: 5, created_at: Math.floor(now / 1000), tags: [['e', pub.eventId], ['k', String(KIND_DURABLE)]], content: '' },
    unb64(pub.sk),
  ) as NostrEvent;
  await Promise.allSettled(pool.publish(relays, ev));
}

/** Joiner: derive candidate buckets (10m, 24h, 7d), look for a sealed link and open it; null if nothing opens within `waitMs`. */
export async function resolveJoinCode(
  pool: RelayPool,
  relays: string[],
  code: string,
  now = Date.now(),
  waitMs = 8_000,
  cost?: PwhashCost,
): Promise<string | null> {
  const keys = await deriveJoinCodeCandidatesAsync(code, now, cost);
  return new Promise((resolve) => {
    let done = false;
    const finish = (link: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sub?.close();
      resolve(link);
    };
    const timer = setTimeout(() => finish(null), waitMs);
    let sub: { close(): void } | null = null;
    sub = pool.subscribe(
      relays,
      { kinds: [KIND_DURABLE], '#t': keys.map((k) => k.topic), since: Math.floor((now - JOIN_CODE_WEEK_BUCKET_MS - 86_400_000) / 1000) },
      {
        onevent: (e) => {
          const topic = e.tags.find((t) => t[0] === 't')?.[1];
          const k = keys.find((x) => x.topic === topic);
          if (!k) return;
          let sealed: Uint8Array;
          try {
            sealed = unb64(e.content);
          } catch {
            return;
          }
          const link = openJoinCode(k.key, sealed, now);
          if (link) finish(link);
        },
      },
    );
    if (done) sub.close();
  });
}
