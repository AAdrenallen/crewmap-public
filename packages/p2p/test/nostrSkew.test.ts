import { describe, expect, it } from 'vitest';
import { CircleAdmin, replay } from '../src/crypto/circle';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { b64, utf8 } from '../src/crypto/sodium';
import { circleTopic, dayIndex, NostrCarrier } from '../src/transport/nostr';
import { KIND_DURABLE, KIND_EPHEMERAL, type NostrEvent } from '../src/transport/types';
import { TestNet } from './net';

/** D136 follow-up: a sender whose clock is far behind must not lose live events right after start. */
describe('nostr live subscription vs sender clock skew', () => {
  const a = generateIdentity();
  const admin = new CircleAdmin(a);
  const log0 = admin.create('Crew', 'A', Date.now());
  const st = replay([...log0, ...admin.add(replay(log0, a), publicIdentity(generateIdentity()), 'B', Date.now())], a);
  let n = 0;
  const ev = (createdS: number, kind = KIND_EPHEMERAL): NostrEvent => ({
    id: (++n).toString(16).padStart(64, '0'),
    pubkey: '0'.repeat(64),
    created_at: createdS,
    kind,
    tags: [['t', circleTopic(st, st.epoch, dayIndex(Date.now()))]],
    content: b64(utf8(`m${n}`)),
    sig: '0'.repeat(128),
  });

  it('delivers a live event stamped 20 min in the past once, with a 600 s start window', () => {
    const net = new TestNet();
    const got: string[] = [];
    const nowMs = Date.now();
    const nowS = Math.floor(nowMs / 1000);
    new NostrCarrier(net.pool('me'), a.deviceId).subscribe(['wss://r'], st, nowMs, nowS - 600, (_env, e) => got.push(e.id));
    const skewed = ev(nowS - 1200);
    net.pool('them').publish(['wss://r'], skewed);
    const fresh = ev(nowS, KIND_DURABLE);
    net.pool('them').publish(['wss://r'], fresh);
    expect(got).toEqual([skewed.id, fresh.id]);
  });

  it('still replays stored history from sinceS without duplicates and nothing older', () => {
    const net = new TestNet();
    const nowMs = Date.now();
    const nowS = Math.floor(nowMs / 1000);
    const old = ev(nowS - 900, KIND_DURABLE);
    const inWindow = ev(nowS - 300, KIND_DURABLE);
    net.pool('them').publish(['wss://r'], old);
    net.pool('them').publish(['wss://r'], inWindow);
    const got: string[] = [];
    new NostrCarrier(net.pool('me'), a.deviceId).subscribe(['wss://r'], st, nowMs, nowS - 600, (_env, e) => got.push(e.id));
    expect(got).toEqual([inWindow.id]);
  });
});
