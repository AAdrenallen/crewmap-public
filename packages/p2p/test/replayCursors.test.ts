import { describe, expect, it } from 'vitest';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { NostrCarrier, REPLAY_CURSOR, ReplayCursors } from '../src/transport/nostr';
import type { NostrEvent, NostrFilter, RelayPool } from '../src/transport/types';

type SubscribeParams = Parameters<RelayPool['subscribe']>[2];

const RELAYS = ['wss://r0', 'wss://r1', 'wss://r2'];

function crew(n: number) {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log: CircleOp[] = admin.create('Crew', 'P0', Date.now());
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, Date.now())];
  return { ids, st: replay(log, ids[0]!) };
}

/** A pool that only records replay subscriptions (relay, filter, callbacks); `limit: 0` live-only skew REQs go to `live`. */
function capturePool() {
  const subs: { relays: string[]; filter: NostrFilter; params: SubscribeParams }[] = [];
  const live: NostrFilter[] = [];
  const pool: RelayPool = {
    publish: (relays) => relays.map(() => Promise.resolve('ok')),
    subscribe: (relays, filter, params) => {
      if (filter.limit === 0) live.push(filter);
      else subs.push({ relays, filter, params });
      return { close: () => undefined };
    },
  };
  return { pool, subs };
}

const ev = (id: string, createdAt: number): NostrEvent => ({ id, created_at: createdAt, content: '!', kind: 1, tags: [], pubkey: '', sig: '' });

describe('D136 replay cursors', () => {
  it('margin: base + worst member lag, capped at the old overlap; no narrowing until every member was heard', () => {
    const c = new ReplayCursors();
    expect(c.marginS(['a', 'b'])).toBe(Infinity);
    c.noteLag('a', 1_000_000, 1_000_000 + 2500);
    expect(c.marginS(['a', 'b'])).toBe(Infinity);
    c.noteLag('b', 1_000_000, 1_000_000 + 90_000);
    expect(c.marginS(['a', 'b'])).toBe(REPLAY_CURSOR.baseMarginS + 90);
    // The smallest lag wins (latency on top of skew is noise); a clock ahead of ours adds nothing.
    c.noteLag('b', 1_000_000, 1_000_000 + 30_000);
    c.noteLag('a', 1_000_000, 1_000_000 - 50_000);
    expect(c.marginS(['a', 'b'])).toBe(REPLAY_CURSOR.baseMarginS + 30);
    c.noteLag('b', 2_000_000, 2_000_000 + 500_000);
    expect(c.marginS(['a', 'b'])).toBe(REPLAY_CURSOR.baseMarginS + 30);
    // An hour later the next sample replaces it: a clock that drifted behind is noticed.
    c.noteLag('b', 9_000_000, 9_000_000 + 590_000);
    expect(c.marginS(['a', 'b'])).toBe(REPLAY_CURSOR.maxMarginS);
  });

  it('a member more than maxLagS behind turns narrowing off (the caller window as before)', () => {
    const c = new ReplayCursors();
    c.noteLag('a', 0, (REPLAY_CURSOR.maxLagS + 1) * 1000);
    expect(c.marginS(['a'])).toBe(Infinity);
  });

  it('a relay cursor needs a live event after the settle time; then that relay replays from the cursor minus the margin', () => {
    const { ids, st } = crew(2);
    const { pool, subs } = capturePool();
    let t = 1_800_000_000_000;
    const cursors = new ReplayCursors();
    const carrier = new NostrCarrier(pool, ids[0]!.deviceId, new Set(), cursors, () => t);
    const callerSince = Math.floor(t / 1000) - 3600;
    carrier.subscribe(RELAYS, st, t, callerSince, () => undefined);
    expect(subs.map((s) => s.relays)).toEqual(RELAYS.map((r) => [r]));
    // Within settleMs: not proof yet (could be part of the stored burst).
    t += REPLAY_CURSOR.settleMs - 1;
    subs[0]!.params.onevent(ev('e1', Math.floor(t / 1000)));
    expect(cursors.at.size).toBe(0);
    // After it, a live event on r0 sets r0's cursor; a copy of it on r1 (dropped as already held) sets r1's too.
    t += 5000;
    subs[0]!.params.onevent(ev('e2', Math.floor(t / 1000)));
    expect(subs[1]!.params.alreadyHaveEvent?.('e2')).toBe(true);
    expect(cursors.at.get('wss://r0')?.s).toBe(Math.floor(t / 1000));
    expect(cursors.at.get('wss://r1')?.s).toBe(Math.floor(t / 1000));
    expect(cursors.at.has('wss://r2')).toBe(false);
    // Old events (stored before the subscription) never advance a cursor.
    subs[2]!.params.onevent(ev('old', Math.floor(t / 1000) - 7200));
    expect(cursors.at.has('wss://r2')).toBe(false);
    const cursorS = Math.floor(t / 1000);
    // Member heard live with 20 s lag: margin = base + 20 s.
    cursors.noteLag(ids[1]!.deviceId, t - 20_000, t);
    const margin = REPLAY_CURSOR.baseMarginS + 20;
    subs.length = 0;
    t += 30 * 60_000;
    carrier.subscribe(RELAYS, st, t, callerSince, () => undefined);
    const byRelay = (r: string) => subs.filter((s) => s.relays[0] === r).map((s) => s.filter.since);
    expect(byRelay('wss://r0')).toEqual([cursorS - margin]);
    expect(byRelay('wss://r1')).toEqual([cursorS - margin]);
    // No cursor (its socket never proved anything): the caller's window, as before.
    expect(byRelay('wss://r2')).toEqual([callerSince]);
  });

  it('the caller since stays a floor, topics new since the cursor get the caller window, and an unheard member turns narrowing off', () => {
    const { ids, st } = crew(3);
    const { pool, subs } = capturePool();
    let t = 1_800_000_000_000;
    const cursors = new ReplayCursors();
    const carrier = new NostrCarrier(pool, ids[0]!.deviceId, new Set(), cursors, () => t);
    carrier.subscribe(RELAYS.slice(0, 1), st, t, Math.floor(t / 1000) - 3600, () => undefined);
    t += 60_000;
    subs[0]!.params.onevent(ev('e', Math.floor(t / 1000)));
    const cursorS = Math.floor(t / 1000);
    for (const m of ids.slice(1)) cursors.noteLag(m.deviceId, t, t);
    // A day later the topic set changed (day roll): held topics from the cursor, new ones from the caller window.
    subs.length = 0;
    t += 24 * 3600_000;
    const callerSince = Math.floor(t / 1000) - 3600;
    carrier.subscribe(RELAYS.slice(0, 1), st, t, callerSince, () => undefined);
    expect(subs).toHaveLength(2);
    // Cursor older than the caller window: the caller's since is the floor.
    expect(subs[0]!.filter.since).toBe(Math.max(callerSince, cursorS - REPLAY_CURSOR.baseMarginS));
    expect(subs[1]!.filter.since).toBe(callerSince);
    const held = new Set(subs[0]!.filter['#t']);
    expect(subs[1]!.filter['#t']!.some((x) => held.has(x))).toBe(false);
    // A new member nobody has heard live yet: one plain REQ from the caller window.
    const { st: st4 } = crew(4);
    subs.length = 0;
    const c2 = new NostrCarrier(pool, ids[0]!.deviceId, new Set(), cursors, () => t);
    c2.subscribe(RELAYS.slice(0, 1), st4, t, callerSince, () => undefined);
    expect(subs.map((s) => s.filter.since)).toEqual([callerSince]);
  });
});
