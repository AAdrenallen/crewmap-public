import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import type { CircleState } from './crypto/circle';
import type { DeviceIdentity } from './crypto/identity';
import { buildJoinRequest, completeJoin, InviteError, inviteTopics, type InviteToken } from './crypto/invite';
import { b64, unb64 } from './crypto/sodium';
import { subscribeSealed } from './transport/inviteChannel';
import { KIND_DURABLE, type NostrEvent, type RelayPool } from './transport/types';

/**
 * D137 join handshake, joiner side, with truthful progress. The wire is exactly the pre-D137 one (a durable kind-1420
 * event under a throwaway key, `t` = the invite's request topic, NIP-40 expiration), so old inviters answer it; only
 * the bookkeeping is new: per-relay accept counts, a bounded wait per publish, a refusal reply, and adoption through
 * the device mailbox (the inviter also mails the log) ending the wait.
 */
export const JOIN_FLOW = {
  /** Re-send the request this often while waiting (an inviter's phone may open the app later). */
  retryMs: 15_000,
  /** Give up after this long without an answer. */
  timeoutMs: 10 * 60_000,
  /** A relay that has not said OK by then counts as not accepted (some never answer, e.g. NIP-42 AUTH-only relays). */
  publishTimeoutMs: 8_000,
  /** Request and reply live this long on relays. */
  ttlS: 86_400,
};

export type JoinPhase =
  | { phase: 'sending' }
  | { phase: 'waiting'; ok: number; total: number; tries: number }
  | { phase: 'reply' }
  | { phase: 'joined' }
  | { phase: 'refused'; why: string }
  | { phase: 'timeout' };

/** Publish a sealed handshake payload; resolves with how many relays accepted it within the timeout (never hangs). */
export async function publishSealedCounted(
  pool: RelayPool,
  relays: string[],
  topic: string,
  sealed: Uint8Array,
  ttlS: number,
  now = Date.now(),
  timeoutMs = JOIN_FLOW.publishTimeoutMs,
): Promise<{ ok: number; total: number }> {
  const ev = finalizeEvent(
    {
      kind: KIND_DURABLE,
      created_at: Math.floor(now / 1000),
      tags: [
        ['t', topic],
        ['expiration', String(Math.floor(now / 1000) + ttlS)],
      ],
      content: b64(sealed),
    },
    generateSecretKey(),
  ) as NostrEvent;
  let ps: Promise<string>[];
  try {
    ps = pool.publish(relays, ev);
  } catch {
    return { ok: 0, total: relays.length };
  }
  const bounded = ps.map((p) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    return Promise.race([
      p.then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((r) => {
        timer = setTimeout(() => r(false), timeoutMs);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  });
  const res = await Promise.all(bounded);
  return { ok: res.filter(Boolean).length, total: relays.length };
}

export interface RunJoinOptions {
  pool: RelayPool;
  relays: string[];
  token: InviteToken;
  me: DeviceIdentity;
  name: string;
  onPhase?: (p: JoinPhase) => void;
  /** Polled each retry: the crew's state if the device mailbox already adopted it (the inviter mails the log too). */
  adopted?: () => CircleState | null;
  now?: () => number;
}

/** Send the join request (re-sent every `retryMs`) and resolve with the replayed crew once an inviter answers. */
export function runJoin(o: RunJoinOptions): Promise<CircleState> {
  const now = o.now ?? Date.now;
  const topics = inviteTopics(unb64(o.token.k));
  const req = buildJoinRequest(o.token, o.me, o.name);
  const phase = (p: JoinPhase) => {
    try {
      o.onPhase?.(p);
    } catch {
      // progress display must never break the join
    }
  };
  return new Promise<CircleState>((resolve, reject) => {
    let done = false;
    let tries = 0;
    let sub: { close(): void } | null = null;
    let retry: ReturnType<typeof setInterval> | null = null;
    const finish = (err: Error | null, st?: CircleState) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (retry) clearInterval(retry);
      sub?.close();
      if (err) reject(err);
      else {
        phase({ phase: 'joined' });
        resolve(st!);
      }
    };
    const timer = setTimeout(() => {
      phase({ phase: 'timeout' });
      finish(new Error('no answer from the inviter'));
    }, JOIN_FLOW.timeoutMs);
    sub = subscribeSealed(o.pool, o.relays, topics.reply, Math.floor(now() / 1000) - JOIN_FLOW.ttlS, (sealed) => {
      if (done) return;
      try {
        const st = completeJoin(o.me, o.token, sealed);
        phase({ phase: 'reply' });
        finish(null, st);
      } catch (e) {
        if (e instanceof InviteError && e.message.startsWith('refused: ')) {
          const why = e.message.slice('refused: '.length);
          phase({ phase: 'refused', why });
          finish(e);
        }
        // otherwise a reply for another joiner on the same topic: ignore
      }
    });
    if (done) {
      // A stored reply arrived synchronously during subscribe (before `sub` was assigned).
      sub.close();
      return;
    }
    const send = async () => {
      if (done) return;
      const st = o.adopted?.();
      if (st) {
        finish(null, st);
        return;
      }
      tries++;
      const r = await publishSealedCounted(o.pool, o.relays, topics.request, req, JOIN_FLOW.ttlS, now());
      if (!done) phase({ phase: 'waiting', ok: r.ok, total: r.total, tries });
    };
    phase({ phase: 'sending' });
    void send();
    retry = setInterval(() => void send(), JOIN_FLOW.retryMs);
  });
}
