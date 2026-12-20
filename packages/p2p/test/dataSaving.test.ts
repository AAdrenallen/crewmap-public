import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { MemoryStore, RelayCore, type Ev, type Filter } from '@crewmap/relay';
import { CircleAdmin, replay, type CircleOp, type CircleState } from '../src/crypto/circle';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { fromUtf8, utf8 } from '../src/crypto/sodium';
import { CAPS, LOCAL_CAP_MASK } from '../src/protocol';
import { PRESENCE_RELAY_COPIES, Router, type Incoming } from '../src/router';
import { circleTopic, dayIndex, presenceTopic, ReplayCursors } from '../src/transport/nostr';
import type { Clock, NostrEvent, RelayPool } from '../src/transport/types';
import { tick } from './net';

const RELAYS = ['wss://r0', 'wss://r1', 'wss://r2', 'wss://r3'];

/** Several in-memory relays with per-relay outages, per-phone connectivity and per-phone inbound frame counts. */
class MultiNet {
  readonly cores = new Map(RELAYS.map((r) => [r, new RelayCore(new MemoryStore(), { trustSignatures: true })]));
  readonly down = new Set<string>();
  readonly online = new Map<string, boolean>();
  /** `phone|relay` sockets that are half-open: the relay still takes events, nothing reaches this phone (D136). */
  readonly deaf = new Set<string>();
  /** Inbound EVENT frames per phone (every relay copy and every replay counts: these are the bytes on the wire). */
  readonly frames = new Map<string, NostrEvent[]>();
  private seq = 0;

  pool(phone: string): RelayPool {
    return {
      publish: (relays, ev) =>
        relays.map((url) => {
          const core = this.cores.get(url);
          if (!core || this.down.has(url) || this.online.get(phone) === false) return Promise.reject(new Error('down'));
          const conn = `pub:${this.seq++}`;
          core.connect(conn, () => undefined);
          core.handle(conn, ['EVENT', ev as unknown as Ev]);
          core.disconnect(conn);
          return Promise.resolve(url);
        }),
      subscribe: (relays, filter, params) => {
        const conns: [RelayCore, string][] = [];
        let eose = 0;
        for (const url of relays) {
          const core = this.cores.get(url)!;
          if (this.down.has(url) || this.online.get(phone) === false) continue;
          const conn = `${phone}:${this.seq++}`;
          conns.push([core, conn]);
          core.connect(conn, (m) => {
            if (this.down.has(url) || this.online.get(phone) === false || this.deaf.has(`${phone}|${url}`)) return;
            if (m[0] === 'EOSE') {
              if (++eose === conns.length) queueMicrotask(() => params.oneose?.());
              return;
            }
            if (m[0] !== 'EVENT') return;
            const ev = m[2] as unknown as NostrEvent;
            this.frames.set(phone, [...(this.frames.get(phone) ?? []), ev]);
            params.onevent(ev);
          });
          core.handle(conn, ['REQ', 's', filter as Filter]);
        }
        return { close: () => conns.forEach(([c, id]) => c.disconnect(id)) };
      },
    };
  }

  framesOf(phone: string, topics?: Set<string>): NostrEvent[] {
    return (this.frames.get(phone) ?? []).filter((e) => !topics || e.tags.some((t) => t[0] === 't' && topics.has(t[1]!)));
  }
}

function crew(n: number) {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log: CircleOp[] = admin.create('Crew', 'P0', Date.now());
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, Date.now())];
  return { ids, log };
}

/** Manual clock near real time (relays check expirations against Date.now). */
function manualClock(): Clock & { t: number } {
  const c = { t: Date.now(), now: () => c.t, setTimeout: () => null, clearTimeout: () => undefined };
  return c;
}

interface Phone {
  id: DeviceIdentity;
  st: CircleState;
  router: Router;
  got: Incoming[];
  opens: number;
}

/** `build: 'new'` knows the presence topic and learns peers' caps; `'old'` behaves like a protocol-15 build. */
function phone(
  net: MultiNet,
  id: DeviceIdentity,
  log: CircleOp[],
  build: 'new' | 'old',
  caps: Map<string, number>,
  clock: Clock,
  extra: Partial<ConstructorParameters<typeof Router>[0]> = {},
  /** Catch-up window of the first subscription (s back). */
  startBackS = 60,
): Phone {
  const st = replay(log, id);
  const router = new Router({
    self: id,
    circle: () => st,
    pool: net.pool(id.deviceId),
    publicRelays: RELAYS,
    retryMs: [],
    clock,
    ...(build === 'new' ? { peerCaps: (p: string) => caps.get(p) } : {}),
    ...extra,
  });
  if (build === 'old') router.setPresenceInterest(false);
  const p: Phone = { id, st, router, got: [], opens: 0 };
  const recv = router.receive.bind(router);
  router.receive = (env, via, peer, historic) => {
    p.opens++;
    recv(env, via, peer, historic);
  };
  for (const k of ['presence', 'emote', 'sos', 'check-in', 'chat'] as const) router.on(k, (m) => p.got.push(m));
  router.start(Math.floor(clock.now() / 1000) - startBackS);
  return p;
}

const fix = (t: number) => utf8(JSON.stringify({ lat: 48.8584, lng: 2.2945, t, cp: LOCAL_CAP_MASK }));

function topicsOf(st: CircleState, t: number, f: typeof presenceTopic) {
  const d = dayIndex(t);
  return new Set([d - 1, d, d + 1].map((x) => f(st, st.epoch, x)));
}

describe('presence topic (cap presenceTopic)', () => {
  it('moves presence off the circle topic only when every member advertises it, onto 2 relays', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(3);
    const caps = new Map<string, number>([[ids[1]!.deviceId, LOCAL_CAP_MASK]]);
    const [a, b, c] = ids.map((id) => phone(net, id, log, 'new', caps, clock));
    await a!.router.broadcast('presence', fix(1));
    await tick();
    // Member 2's caps are unknown: fail safe, circle topic on every relay (as before).
    expect(net.framesOf(c!.id.deviceId, topicsOf(c!.st, clock.t, circleTopic)).length).toBe(RELAYS.length);
    caps.set(ids[2]!.deviceId, LOCAL_CAP_MASK);
    await a!.router.broadcast('presence', fix(2));
    await tick();
    const onPresence = net.framesOf(b!.id.deviceId, topicsOf(b!.st, clock.t, presenceTopic));
    expect(onPresence.length).toBe(PRESENCE_RELAY_COPIES);
    // Two relay copies cost one open/decrypt: the carrier drops the second by event id.
    expect(b!.got.filter((m) => m.kind === 'presence').length).toBe(2);
    expect(b!.opens).toBe(2);
    expect(c!.got.filter((m) => m.kind === 'presence').length).toBe(2);
  });

  it('publish falls through to the other relays when both presence copies fail', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(2);
    const caps = new Map(ids.map((i) => [i.deviceId, LOCAL_CAP_MASK]));
    const [a, b] = ids.map((id) => phone(net, id, log, 'new', caps, clock));
    net.down.add(RELAYS[0]!);
    net.down.add(RELAYS[1]!);
    await a!.router.broadcast('presence', fix(1));
    await tick();
    expect(b!.got.filter((m) => m.kind === 'presence').length).toBe(1);
  });

  it('compat: new and old builds exchange presence and emotes both ways', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(2);
    const caps = new Map<string, number>();
    const neu = phone(net, ids[0]!, log, 'new', caps, clock);
    const old = phone(net, ids[1]!, log, 'old', caps, clock);
    // The old build's presence carries a mask without the bit: the new build must stay on the circle topic.
    caps.set(old.id.deviceId, LOCAL_CAP_MASK & ~CAPS.presenceTopic);
    await neu.router.broadcast('presence', fix(1));
    await old.router.broadcast('presence', fix(2));
    await neu.router.sendTo(old.id.deviceId, 'emote', utf8('{"preset":"wave"}'));
    await old.router.sendTo(neu.id.deviceId, 'emote', utf8('{"preset":"wave"}'));
    await tick();
    expect(old.got.map((m) => m.kind).sort()).toEqual(['emote', 'presence']);
    expect(neu.got.map((m) => m.kind).sort()).toEqual(['emote', 'presence']);
  });
});

describe('interest-based subscription', () => {
  it('a sentinel phone gets SOS, check-in, emote and chat but no presence-topic fixes; widening fetches only the latest', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(3);
    const caps = new Map(ids.map((i) => [i.deviceId, LOCAL_CAP_MASK]));
    const [a, b, c] = ids.map((id) => phone(net, id, log, 'new', caps, clock));
    b!.router.enterSentinel(Math.floor(clock.t / 1000) - 60);
    for (let i = 0; i < 6; i++) {
      clock.t += 5000;
      await a!.router.broadcast('presence', fix(i));
      await c!.router.broadcast('presence', fix(100 + i));
    }
    for (const k of ['sos', 'check-in', 'emote', 'chat'] as const) await a!.router.sendTo(b!.id.deviceId, k, utf8('{}'));
    await tick();
    expect(net.framesOf(b!.id.deviceId, topicsOf(b!.st, clock.t, presenceTopic)).length).toBe(0);
    expect(b!.got.map((m) => m.kind).sort()).toEqual(['chat', 'check-in', 'emote', 'sos']);
    // App opens: exactly the newest fixes per friend (capped), never the history of 6 each.
    clock.t += 1000;
    b!.router.exitSentinel(Math.floor(clock.t / 1000) - 600);
    await tick();
    const pres = b!.got.filter((m) => m.kind === 'presence');
    for (const f of [a!, c!]) {
      const mine = pres.filter((m) => m.sender === f.id.deviceId).map((m) => (JSON.parse(fromUtf8(m.payload)) as { t: number }).t);
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.length).toBeLessThanOrEqual(4); // limit = friends + 2 (broadcast + tier copies of one fix)
      expect(Math.max(...mine)).toBe(f === a ? 5 : 105);
    }
  });

  it('presence-topic subscriptions filter by friends’ author keys: no echo of our own fixes', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(2);
    const caps = new Map(ids.map((i) => [i.deviceId, LOCAL_CAP_MASK]));
    const [a] = ids.map((id) => phone(net, id, log, 'new', caps, clock));
    await a!.router.broadcast('presence', fix(1));
    await tick();
    expect(net.framesOf(a!.id.deviceId, topicsOf(a!.st, clock.t, presenceTopic)).length).toBe(0);
  });
});

describe('catch-up window', () => {
  it('a new relay (sentinel widening) keeps the caller’s window', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(2);
    const caps = new Map<string, number>();
    const [a, b] = ids.map((id) => phone(net, id, log, 'old', caps, clock));
    b!.router.enterSentinel(Math.floor(clock.t / 1000) - 60);
    await tick();
    // Sent only to a relay the sentinel is not on (another phone's sentinel set): must arrive after widening.
    net.down.add(RELAYS[0]!);
    clock.t += 30 * 60_000;
    await a!.router.broadcast('presence', fix(7));
    net.down.delete(RELAYS[0]!);
    clock.t += 30 * 60_000;
    b!.router.exitSentinel(Math.floor(clock.t / 1000) - 3 * 3600);
    await tick();
    expect(b!.got.some((m) => m.kind === 'presence')).toBe(true);
  });
});

describe('app-open fetch', () => {
  it('asks only for fixes newer than the one already held (persisted cache), and still gets the newest', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(2);
    const caps = new Map(ids.map((i) => [i.deviceId, LOCAL_CAP_MASK]));
    const a = phone(net, ids[0]!, log, 'new', caps, clock);
    const ts: number[] = [];
    for (let i = 0; i < 5; i++) {
      clock.t += 60_000;
      ts.push(clock.t);
      await a.router.broadcast('presence', fix(clock.t));
    }
    clock.t += 60_000;
    // B (re)starts holding the 4th fix from its cache: only the 4th (same second) and 5th may come down.
    const b = phone(net, ids[1]!, log, 'new', caps, clock, { presenceHeldAt: () => ts[3]! });
    await tick();
    const got = b.got.filter((m) => m.kind === 'presence').map((m) => (JSON.parse(fromUtf8(m.payload)) as { t: number }).t);
    expect(Math.max(...got)).toBe(ts[4]);
    expect(got.every((t) => t >= ts[3]!)).toBe(true);
  });

  it('a fetched (old) fix does not make its sender look awake: the early wake still fires', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(2);
    const caps = new Map(ids.map((i) => [i.deviceId, LOCAL_CAP_MASK]));
    const a = phone(net, ids[0]!, log, 'new', caps, clock);
    await a.router.broadcast('presence', fix(clock.t));
    clock.t += 2 * 3600_000;
    const ping = vi.fn(async () => true);
    const b = phone(net, ids[1]!, log, 'new', caps, clock, { wake: { endpoint: async () => null, ping }, wakeEndpointOf: (p) => p });
    await tick();
    expect(b.got.some((m) => m.kind === 'presence')).toBe(true);
    await b.router.sendTo(a.id.deviceId, 'emote', utf8('{}'));
    expect(ping).toHaveBeenCalledWith(a.id.deviceId, true);
  });
});

describe('fetch only when someone may look', () => {
  it('a background widen reopens the live stream without a fetch; opening the app fetches the newest fix', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    const { ids, log } = crew(2);
    const caps = new Map(ids.map((i) => [i.deviceId, LOCAL_CAP_MASK]));
    const [a, b] = ids.map((id) => phone(net, id, log, 'new', caps, clock));
    b!.router.setForeground(false);
    b!.router.enterSentinel(Math.floor(clock.t / 1000) - 60);
    clock.t += 60_000;
    await a!.router.broadcast('presence', fix(clock.t));
    clock.t += 60_000;
    b!.router.exitSentinel(Math.floor(clock.t / 1000) - 600);
    await tick();
    expect(b!.got.some((m) => m.kind === 'presence')).toBe(false);
    b!.router.setForeground(true);
    await tick();
    expect(b!.got.some((m) => m.kind === 'presence')).toBe(true);
  });
});

describe('no durable or acked message lost (property)', () => {
  it('with presence on 2 relays, random outages and offline windows, every acked kind and every presence arrives', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            kind: fc.constantFrom<'sos' | 'check-in' | 'emote' | 'chat' | 'presence'>('sos', 'check-in', 'emote', 'chat', 'presence'),
            down: fc.subarray(RELAYS, { maxLength: RELAYS.length - 1 }),
            offlineGapMin: fc.integer({ min: 0, max: 50 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        async (steps) => {
          const net = new MultiNet();
          const clock = manualClock();
          const { ids, log } = crew(3);
          const caps = new Map(ids.map((i) => [i.deviceId, LOCAL_CAP_MASK]));
          const [a, b] = ids.map((id) => phone(net, id, log, 'new', caps, clock));
          const sent: string[] = [];
          for (const s of steps) {
            net.down.clear();
            for (const r of s.down) net.down.add(r);
            const offline = s.offlineGapMin > 0;
            if (offline) net.online.set(b!.id.deviceId, false);
            clock.t += s.offlineGapMin * 60_000 + 1000;
            const id =
              s.kind === 'presence' ? await a!.router.broadcast('presence', fix(clock.t)) : await a!.router.sendTo(b!.id.deviceId, s.kind, utf8('{}'));
            sent.push(id);
            if (offline) {
              net.down.clear();
              net.online.set(b!.id.deviceId, true);
              b!.router.resubscribe(Math.floor(clock.t / 1000) - 3600);
            }
            await tick();
          }
          // Acked kinds are all delivered; presence: at least the newest fix (older ones may be superseded).
          const gotIds = new Set(b!.got.map((m) => m.id));
          steps.forEach((s, i) => {
            if (s.kind !== 'presence') expect(gotIds.has(sent[i]!)).toBe(true);
          });
          const lastPres = steps.map((s, i) => (s.kind === 'presence' ? sent[i]! : '')).filter(Boolean).pop();
          if (lastPres) expect(gotIds.has(lastPres)).toBe(true);
          // Each delivered message was opened once, however many relays carried it.
          expect(b!.opens).toBeLessThanOrEqual(b!.got.length + steps.length);
        },
      ),
      { numRuns: 40 },
    );
  }, 60_000);
});

describe('D136 replay cursors lose nothing (property)', () => {
  it('half-open sockets, relay outages, resubscribes and a sender clock behind ours: every acked kind and the newest presence arrive', async () => {
    let narrowed = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 15 * 60_000 }),
        fc.array(
          fc.record({
            kind: fc.constantFrom<'sos' | 'check-in' | 'emote' | 'chat' | 'presence'>('sos', 'check-in', 'emote', 'chat', 'presence'),
            deaf: fc.subarray(RELAYS),
            down: fc.subarray(RELAYS, { maxLength: RELAYS.length - 1 }),
            advanceS: fc.integer({ min: 1, max: 1200 }),
            resub: fc.boolean(),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        async (skewMs, steps) => {
          const net = new MultiNet();
          const clock = manualClock();
          const behind: Clock = { now: () => clock.t - skewMs, setTimeout: () => null, clearTimeout: () => undefined };
          const { ids, log } = crew(2);
          // Caps unknown: presence rides the circle topic, i.e. the main subscription the cursors narrow (the presence-topic
          // stream is not replayed by a resubscribe at all; its newest-fix fetch is tested above).
          const caps = new Map<string, number>();
          const cursors = new ReplayCursors();
          const a = phone(net, ids[0]!, log, 'new', caps, behind);
          // B starts with the same 1 h window as its resubscribes below. Relays apply `since` to live events too, so a
          // sender further behind than the caller's window is cut by that window, not by the cursors: with the helper's
          // 60 s start, a 61 s skew lost the first emote with no resubscribe and no cursor (seed 1412234012). The app
          // never starts that tight (network.ts: lastOnline − 600 s at least, catchUp 3600 s).
          const b = phone(net, ids[1]!, log, 'new', caps, clock, { replayCursors: cursors }, 3600);
          const sent: string[] = [];
          for (const s of steps) {
            for (const r of s.deaf) net.deaf.add(`${b.id.deviceId}|${r}`);
            for (const r of s.down) net.down.add(r);
            clock.t += s.advanceS * 1000;
            sent.push(s.kind === 'presence' ? await a.router.broadcast('presence', fix(clock.t)) : await a.router.sendTo(b.id.deviceId, s.kind, utf8('{}')));
            await tick();
            // The socket comes back (the app / nostr-tools re-subscribes after a dead socket or an outage).
            const healed = s.deaf.length > 0 || s.down.length > 0;
            net.deaf.clear();
            net.down.clear();
            if (healed || s.resub) {
              if (Number.isFinite(cursors.marginS([a.id.deviceId])) && cursors.at.size) narrowed++;
              b.router.resubscribe(Math.floor(clock.t / 1000) - 3600);
              await tick();
            }
          }
          const gotIds = new Set(b.got.map((m) => m.id));
          steps.forEach((s, i) => {
            if (s.kind !== 'presence') expect(gotIds.has(sent[i]!)).toBe(true);
          });
          const lastPres = steps.map((s, i) => (s.kind === 'presence' ? sent[i]! : '')).filter(Boolean).pop();
          if (lastPres) expect(gotIds.has(lastPres)).toBe(true);
        },
      ),
      { numRuns: 60 },
    );
    // The property ran with narrowed replays, not only with the old window.
    expect(narrowed).toBeGreaterThan(0);
  }, 90_000);

  it('regression (seed 1412234012): a sender 61 s behind, one emote, no resubscribe, is delivered inside a 1 h window', async () => {
    const net = new MultiNet();
    const clock = manualClock();
    clock.t = Math.floor(clock.t / 1000) * 1000; // whole second: the emote's created_at lands at start − 61 s
    const skewMs = 61_159;
    const behind: Clock = { now: () => clock.t - skewMs, setTimeout: () => null, clearTimeout: () => undefined };
    const { ids, log } = crew(2);
    const caps = new Map<string, number>();
    const a = phone(net, ids[0]!, log, 'new', caps, behind);
    const b = phone(net, ids[1]!, log, 'new', caps, clock, { replayCursors: new ReplayCursors() }, 3600);
    clock.t += 1000;
    const id = await a.router.sendTo(b.id.deviceId, 'emote', utf8('{}'));
    await tick();
    expect(b.got.map((m) => m.id)).toContain(id);
  });
});
