import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CircleAdmin, replay, type CircleOp, type CircleState } from '../src/crypto/circle';
import { sealWithId } from '../src/crypto/envelope';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { fromUtf8, hex, sodium, utf8 } from '../src/crypto/sodium';
import { decodeFrame, electHub, encodeDown, encodeUp, HUB, hubScore, type HubCandidate, type UplinkTicket } from '../src/hub';
import { CAPS, LOCAL_CAP_MASK } from '../src/protocol';
import { Router, type Incoming } from '../src/router';
import type { Clock, DirectLinks, RelayPool } from '../src/transport/types';
import { TestNet } from './net';

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

/** Manual clock near real time (the test relay checks NIP-40 expirations against Date.now). */
class ManualClock implements Clock {
  t = Date.now();
  private seq = 0;
  private q = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.q.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  };
  clearTimeout = (h: unknown) => void this.q.delete(h as number);
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const e of this.q) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.q.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
      await flush();
    }
    this.t = end;
    await flush();
  }
}

/** Direct links between test phones: `link(a, b)` opens a pair; `kill(a)` drops every link of a phone. */
class Links {
  private readonly pairs = new Set<string>();
  private readonly handlers = new Map<string, (peer: string, bytes: Uint8Array) => void>();
  /** Frozen phones: the link looks up, nothing gets through either way (app frozen, ICE consent not yet failed). */
  readonly muted = new Set<string>();
  readonly sent = new Map<string, number>();
  private key(a: string, b: string) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }
  link(a: string, b: string) {
    this.pairs.add(this.key(a, b));
  }
  unlink(a: string, b: string) {
    this.pairs.delete(this.key(a, b));
  }
  kill(a: string) {
    for (const k of [...this.pairs]) if (k.split('|').includes(a)) this.pairs.delete(k);
  }
  for(self: string, dialed: string[] = []): DirectLinks & { disconnected: string[] } {
    const disconnected: string[] = [];
    return {
      disconnected,
      connected: () => [...this.pairs].filter((k) => k.split('|').includes(self)).map((k) => k.split('|').find((x) => x !== self)!),
      send: (peer, bytes) => {
        if (!this.pairs.has(this.key(self, peer))) return false;
        this.sent.set(self, (this.sent.get(self) ?? 0) + 1);
        if (this.muted.has(self) || this.muted.has(peer)) return true;
        queueMicrotask(() => this.pairs.has(this.key(self, peer)) && this.handlers.get(peer)?.(self, bytes));
        return true;
      },
      onMessage: (h) => void this.handlers.set(self, h),
      handleSignal: () => undefined,
      onSignal: () => undefined,
      connect: (p) => void dialed.push(p),
      disconnect: (p) => {
        disconnected.push(p);
        this.unlink(self, p);
      },
      close: () => this.kill(self),
    };
  }
}

function crew(n: number) {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log: CircleOp[] = admin.create('Crew', 'P0', Date.now());
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, Date.now())];
  return { ids, log };
}

/** Pool wrapper counting inbound relay events and publishes per phone. */
function counted(pool: RelayPool) {
  const c = { inbound: 0, published: 0 };
  const p: RelayPool = {
    publish: (relays, ev) => {
      c.published++;
      return pool.publish(relays, ev);
    },
    subscribe: (relays, filter, params) =>
      pool.subscribe(relays, filter, {
        ...params,
        onevent: (e) => {
          c.inbound++;
          params.onevent(e);
        },
      }),
  };
  return { pool: p, c };
}

const OLD_MASK = LOCAL_CAP_MASK & ~CAPS.groupHub;
/** 32 random bytes as hex (an event id or half a signature). */
const randomId = () => hex(sodium().randombytes_buf(32));

interface Phone {
  id: DeviceIdentity;
  st: CircleState;
  router: Router;
  got: Incoming[];
  c: { inbound: number; published: number };
}

function phones(n: number, opts: { old?: number[]; hub?: boolean } = {}) {
  const { ids, log } = crew(n);
  const net = new TestNet();
  const links = new Links();
  const clock = new ManualClock();
  const old = new Set((opts.old ?? []).map((i) => ids[i]!.deviceId));
  const ps: Phone[] = ids.map((id) => {
    const st = replay(log, id);
    const { pool, c } = counted(net.pool(id.deviceId));
    const router = new Router({
      self: id,
      circle: () => st,
      pool,
      publicRelays: ['wss://t'],
      direct: links.for(id.deviceId),
      clock,
      retryMs: [3000, 6000],
      peerCaps: (peer) => (old.has(peer) ? OLD_MASK : LOCAL_CAP_MASK),
      groupHub: opts.hub !== false && !old.has(id.deviceId),
    });
    const got: Incoming[] = [];
    for (const k of ['presence', 'emote', 'chat'] as const) router.on(k, (m) => got.push(m));
    router.start(Math.floor(clock.now() / 1000) - 60);
    return { id, st, router, got, c };
  });
  return { ps, net, links, clock, log };
}

const ALL = (ps: Phone[], idx: number[]) => idx.map((i) => ps[i]!);
const linkAll = (links: Links, group: Phone[]) => {
  for (const a of group) for (const b of group) if (a !== b) links.link(a.id.deviceId, b.id.deviceId);
};

describe('hub election (pure)', () => {
  it('scores Wi-Fi over charging over battery; low battery off the charger never hubs', () => {
    expect(hubScore({ bat: 30, chg: false, wifi: true })!).toBeGreaterThan(hubScore({ bat: 95, chg: true, wifi: false })!);
    expect(hubScore({ bat: 30, chg: true, wifi: false })!).toBeGreaterThan(hubScore({ bat: 95, chg: false, wifi: false })!);
    expect(hubScore({ bat: HUB.minBatteryPct - 1, chg: false, wifi: true })).toBeNull();
    expect(hubScore({ bat: null, chg: false, wifi: true })).toBeNull();
    expect(hubScore({ bat: 5, chg: true, wifi: false })).not.toBeNull();
    expect(hubScore({ bat: 60, chg: false, wifi: true, bgStable: true })!).toBeGreaterThan(hubScore({ bat: 80, chg: false, wifi: true, bgStable: false })!);
    expect(hubScore({ bat: 60, chg: false, wifi: true })!).toBe(hubScore({ bat: 60, chg: false, wifi: true, bgStable: false })!);
    expect(hubScore({ bat: 100, chg: true, wifi: true, bgStable: true })).toBe(HUB.wifiBonus + HUB.chargingBonus + HUB.bgBonus + 100);
  });

  const cand = fc.record({
    id: fc.hexaString({ minLength: 4, maxLength: 6 }),
    score: fc.option(fc.integer({ min: 0, max: 240 }), { nil: null }),
    claims: fc.boolean(),
  });
  const view = fc.uniqueArray(cand, { selector: (c) => c.id, minLength: 0, maxLength: 9 });

  it('property: same view, same hub, whatever the order; at most one; only an eligible candidate', () => {
    fc.assert(
      fc.property(view, fc.integer(), (cs, seed) => {
        const shuffled = [...cs].sort((a, b) => ((a.id.charCodeAt(0) * seed) % 7) - ((b.id.charCodeAt(0) * seed) % 7));
        const w = electHub(cs);
        expect(electHub(shuffled)).toBe(w);
        const eligible = cs.filter((c) => c.score !== null);
        if (eligible.length === 0) expect(w).toBeNull();
        else expect(eligible.map((c) => c.id)).toContain(w);
      }),
    );
  });

  it('property: the sitting hub stays unless a challenger leads by more than the margin', () => {
    fc.assert(
      fc.property(view, (cs) => {
        const claimers = cs.filter((c) => c.claims && c.score !== null);
        const w = electHub(cs);
        if (claimers.length === 0 || w === null) return;
        const best = Math.max(...cs.filter((c) => c.score !== null).map((c) => c.score!));
        const sit = claimers.reduce((a, b) => (b.score! > a.score! || (b.score === a.score && b.id < a.id) ? b : a));
        if (best - sit.score! <= HUB.marginScore) expect(w).toBe(sit.id);
        else expect(cs.find((c) => c.id === w)!.score).toBe(best);
      }),
    );
  });

  it('property: an incumbent with the same view is never displaced by a small score change (no flapping)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 30, max: 200 }), fc.integer({ min: -HUB.marginScore, max: HUB.marginScore }), (s, d) => {
        const cs: HubCandidate[] = [
          { id: 'b', score: s, claims: true },
          { id: 'a', score: s + d, claims: false },
        ];
        expect(electHub(cs)).toBe('b');
      }),
    );
  });
});

describe('group relay hub (router)', { timeout: 30_000 }, () => {
  async function grouped(n = 4, groupIdx = [0, 1, 2]) {
    const env = phones(n);
    const { ps, links, clock } = env;
    // P0 is charging: it should hub.
    ps.forEach((p, i) => p.router.setHubStatus({ bat: 70, chg: i === 0, wifi: false }));
    linkAll(links, ALL(ps, groupIdx));
    for (const p of ALL(ps, groupIdx)) await p.router.broadcast('presence', utf8('{"hello":1}'));
    await clock.advance(HUB.tickMs * 3);
    return env;
  }

  it('elects one hub; members hand it their events and hold no relay subscription', async () => {
    const { ps, clock } = await grouped();
    const [a, b, c, d] = ps as [Phone, Phone, Phone, Phone];
    expect(a.router.hubRole).toBe('hub');
    expect(b.router.hubRole).toBe('member');
    expect(c.router.hubRole).toBe('member');
    expect(d.router.hubRole).toBe('off');

    const before = { b: b.c.published, bIn: b.c.inbound, cIn: c.c.inbound };
    await b.router.broadcast('presence', utf8('{"from":"b"}'));
    await clock.advance(200);
    // B published nothing itself; the hub did. D (outside, relays only) and C (via the hub or directly) have it.
    expect(b.c.published).toBe(before.b);
    expect(b.router.stats.sentHub).toBeGreaterThan(0);
    expect(d.got.some((m) => m.sender === b.id.deviceId && fromUtf8(m.payload).includes('"from":"b"'))).toBe(true);
    expect(c.got.filter((m) => m.sender === b.id.deviceId && fromUtf8(m.payload).includes('"from":"b"')).length).toBe(1);

    // D's broadcast reaches B and C through the hub (their own relay subscriptions are closed).
    await d.router.broadcast('presence', utf8('{"from":"d"}'));
    await clock.advance(200);
    for (const m of [b, c]) expect(m.got.filter((x) => x.sender === d.id.deviceId && fromUtf8(x.payload).includes('"from":"d"')).length).toBe(1);
    expect(b.c.inbound).toBe(before.bIn);
    expect(c.c.inbound).toBe(before.cIn);
  });

  it("a unicast to a member comes down through the hub, the hub's handlers never see it, and the ack gets back", async () => {
    const { ps, clock } = await grouped();
    const [a, b, , d] = ps as [Phone, Phone, Phone, Phone];
    const reports: boolean[] = [];
    d.router.onDelivery((r) => reports.push(r.ok));
    await d.router.sendTo(b.id.deviceId, 'emote', utf8('{"preset":"hi"}'));
    await clock.advance(500);
    expect(b.got.filter((m) => m.kind === 'emote').length).toBe(1);
    expect(a.got.filter((m) => m.kind === 'emote').length).toBe(0);
    expect(reports).toEqual([true]);
  });

  it('rejects a forward the hub modified or forged; replays are delivered once', async () => {
    const { ps, clock, links } = await grouped();
    const [a, b, c] = ps as [Phone, Phone, Phone];
    // A genuine event from C, as the hub would have it from a relay.
    const real = sealWithId(c.st, c.id, 'chat', utf8('{"text":"real"}'), clock.now());
    const fromHub = links.for(a.id.deviceId);
    const send = (wire: Uint8Array) => fromHub.send(b.id.deviceId, encodeDown(randomId(), wire, false));
    links.unlink(c.id.deviceId, b.id.deviceId);
    const rejected0 = b.router.stats.rejected;
    // 1. One flipped byte anywhere in the inner envelope.
    for (const at of [10, 40, real.wire.length - 3]) {
      const t = real.wire.slice();
      t[at] = t[at]! ^ 0x01;
      send(t);
    }
    // 2. The hub re-seals a message claiming to be C (signed with the hub's key).
    const forged = sealWithId(a.st, { ...a.id, deviceId: c.id.deviceId }, 'chat', utf8('{"text":"forged"}'), clock.now());
    send(forged.wire);
    await flush();
    expect(b.got.filter((m) => m.kind === 'chat')).toEqual([]);
    expect(b.router.stats.rejected - rejected0).toBe(4);
    // 3. The real one, forwarded twice: handled once, sender intact.
    send(real.wire);
    send(real.wire);
    await flush();
    const chats = b.got.filter((m) => m.kind === 'chat');
    expect(chats.length).toBe(1);
    expect(chats[0]!.sender).toBe(c.id.deviceId);
    expect(fromUtf8(chats[0]!.payload)).toBe('{"text":"real"}');
  });

  it('the hub refuses an uplink that is not the handing member’s own envelope', async () => {
    const { ps, clock, links } = await grouped();
    const [a, b, c] = ps as [Phone, Phone, Phone];
    const pub0 = a.c.published;
    const fromB = links.for(b.id.deviceId);
    const ticket: UplinkTicket = { createdAt: Math.floor(clock.now() / 1000), durable: true, expiration: null, presenceTopic: false, copies: 0, to: null, sig: randomId() + randomId() };
    // C's envelope handed over by B; then B's own envelope with a signature that is not B's.
    fromB.send(a.id.deviceId, encodeUp(ticket, sealWithId(c.st, c.id, 'presence', utf8('{}'), clock.now()).wire));
    fromB.send(a.id.deviceId, encodeUp(ticket, sealWithId(b.st, b.id, 'presence', utf8('{}'), clock.now()).wire));
    await flush();
    expect(a.c.published).toBe(pub0);
    expect(a.router.hubStats!.rejected).toBe(2);
  });

  it('hub gone: members fall back to their own relays within one tick and replay the gap', async () => {
    const { ps, clock, links } = await grouped();
    const [a, b, c, d] = ps as [Phone, Phone, Phone, Phone];
    // The hub vanishes (battery died / walked away); D sends a durable chat to B during the gap.
    links.kill(a.id.deviceId);
    a.router.stop();
    const killedAt = clock.now();
    await d.router.sendTo(b.id.deviceId, 'chat', utf8('{"text":"gap"}'));
    let fellBackAt: number | null = null;
    for (let t = 0; t < 30_000 && fellBackAt === null; t += 500) {
      await clock.advance(500);
      if (b.router.hubOf !== a.id.deviceId && c.router.hubOf !== a.id.deviceId) fellBackAt = clock.now();
    }
    expect(fellBackAt).not.toBeNull();
    expect(fellBackAt! - killedAt).toBeLessThanOrEqual(HUB.tickMs + 500);
    await clock.advance(1000);
    expect(b.got.filter((m) => m.kind === 'chat' && fromUtf8(m.payload).includes('gap')).length).toBe(1);
    // B and C now form their own group (B or C hubs) or stay on their own relays: either way D's next fix arrives.
    await d.router.broadcast('presence', utf8('{"after":1}'));
    await clock.advance(1000);
    for (const m of [b, c]) expect(m.got.some((x) => fromUtf8(x.payload).includes('"after":1'))).toBe(true);
  }, 60_000);

  it('a frozen hub (link still up, nothing through): members fall back after the silence timeout', async () => {
    const { ps, clock, links } = await grouped();
    const [a, b, c] = ps as [Phone, Phone, Phone];
    links.muted.add(a.id.deviceId);
    const at = clock.now();
    let fellBackAt: number | null = null;
    for (let t = 0; t < 40_000 && fellBackAt === null; t += 500) {
      await clock.advance(500);
      if (b.router.hubOf !== a.id.deviceId && c.router.hubOf !== a.id.deviceId) fellBackAt = clock.now();
    }
    expect(fellBackAt).not.toBeNull();
    expect(fellBackAt! - at).toBeLessThanOrEqual(HUB.timeoutMs + HUB.tickMs + 500);
  }, 60_000);

  it('a member closes its own subscription only once the hub lists it as a follower', async () => {
    const env = phones(2);
    const { ps, links, clock } = env;
    const [a, b] = ps as [Phone, Phone];
    a.router.setHubStatus({ bat: 70, chg: true, wifi: false });
    b.router.setHubStatus({ bat: 70, chg: false, wifi: false });
    links.link(a.id.deviceId, b.id.deviceId);
    const seen: string[] = [];
    for (let i = 0; i < 20 && !b.router.hubCovered; i++) {
      await a.router.broadcast('presence', utf8('{}'));
      seen.push(`${b.router.hubRole}/${b.router.hubCovered}`);
      await clock.advance(200);
    }
    expect(b.router.hubCovered).toBe(true);
    // Never "covered" before being a member.
    expect(seen.every((x) => x !== 'off/true')).toBe(true);
  });

  it('a member walking away leaves the group and falls back; the hub stops carrying its inbox', async () => {
    const { ps, clock, links } = await grouped();
    const [a, b, c, d] = ps as [Phone, Phone, Phone, Phone];
    links.unlink(a.id.deviceId, c.id.deviceId);
    links.unlink(b.id.deviceId, c.id.deviceId);
    await clock.advance(HUB.tickMs + 100);
    expect(c.router.hubRole).toBe('off');
    expect(a.router.hubRole).toBe('hub');
    await d.router.sendTo(c.id.deviceId, 'emote', utf8('{"preset":"x"}'));
    await clock.advance(500);
    expect(c.got.filter((m) => m.kind === 'emote').length).toBe(1);
  });

  it('hysteresis: a small battery lead never moves the hub; a charger plugged in elsewhere does', async () => {
    const env = phones(3);
    const { ps, links, clock } = env;
    const [a, b, c] = ps as [Phone, Phone, Phone];
    a.router.setHubStatus({ bat: 60, chg: false, wifi: false });
    b.router.setHubStatus({ bat: 50, chg: false, wifi: false });
    c.router.setHubStatus({ bat: 40, chg: false, wifi: false });
    linkAll(links, ps);
    for (const p of ps) await p.router.broadcast('presence', utf8('{}'));
    await clock.advance(HUB.tickMs * 3);
    expect(a.router.hubRole).toBe('hub');
    b.router.setHubStatus({ bat: 60 + HUB.marginScore, chg: false, wifi: false });
    await clock.advance(HUB.beatMs * 2);
    expect(a.router.hubRole).toBe('hub');
    b.router.setHubStatus({ bat: 50, chg: true, wifi: false });
    await clock.advance(HUB.beatMs * 2);
    expect(b.router.hubRole).toBe('hub');
    expect(a.router.hubRole).toBe('member');
    expect(c.router.hubRole).toBe('member');
  });

  it('an old build (no groupHub bit) is never in the group and keeps its own relays; nobody sends it beats', async () => {
    const env = phones(3, { old: [2] });
    const { ps, links, clock } = env;
    const [a, b, c] = ps as [Phone, Phone, Phone];
    ps.forEach((p, i) => p.router.setHubStatus({ bat: 70, chg: i === 0, wifi: false }));
    linkAll(links, ps);
    for (const p of ps) await p.router.broadcast('presence', utf8('{}'));
    await clock.advance(HUB.tickMs * 3);
    expect(a.router.hubRole).toBe('hub');
    expect(b.router.hubRole).toBe('member');
    expect(c.router.hubRole).toBe('off');
    expect(a.router.hubStats!.beatsOut).toBeGreaterThan(0);
    const cBeats = c.got.length;
    await b.router.sendTo(c.id.deviceId, 'chat', utf8('{"text":"to old"}'));
    await clock.advance(300);
    expect(c.got.length).toBe(cBeats + 1);
  });

  it('beat entries stay bounded with a crowd linked at once', async () => {
    const env = phones(HUB.maxGroup * 2 + 2);
    const { ps, links, clock } = env;
    ps.forEach((p) => p.router.setHubStatus({ bat: 70, chg: false, wifi: false }));
    linkAll(links, ps);
    for (const p of ps) await p.router.broadcast('presence', utf8('{}'));
    await clock.advance(HUB.tickMs * 2);
    const hub = (ps[0]!.router as unknown as { hub: { tracked: number } }).hub;
    expect(hub.tracked).toBeLessThanOrEqual(HUB.maxGroup * 2);
    expect(ps.filter((p) => p.router.hubRole === 'hub').length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it('no group in sentinel: entering it drops the role and stops the timer', async () => {
    const { ps, clock } = await grouped();
    const b = ps[1]!;
    b.router.enterSentinel(Math.floor(clock.now() / 1000) - 60);
    expect(b.router.hubRole).toBe('off');
    expect((b.router as unknown as { hub: { armed: boolean } }).hub.armed).toBe(false);
  });

  // Adversarial review fixes (D135).
  it('a downlink from a member that is not my hub is refused (a forged id must not hide the real event)', async () => {
    const { ps, clock, links } = await grouped();
    const [, b, c, d] = ps as [Phone, Phone, Phone, Phone];
    const real = sealWithId(d.st, d.id, 'chat', utf8('{"text":"via c"}'), clock.now());
    const r0 = b.router.hubStats!.rejected;
    links.for(c.id.deviceId).send(b.id.deviceId, encodeDown(randomId(), real.wire, false));
    await flush();
    expect(b.got.filter((m) => m.kind === 'chat')).toEqual([]);
    expect(b.router.hubStats!.rejected - r0).toBe(1);
  });

  it('a hub turning the setting off tells its members at once (no wait for the silence timeout)', async () => {
    const { ps, clock } = await grouped();
    const [a, b, c] = ps as [Phone, Phone, Phone];
    a.router.setGroupHub(false);
    await clock.advance(50);
    for (const m of [b, c]) expect(m.router.hubOf).not.toBe(a.id.deviceId);
  });

  it("a member's presence interest reaches the hub at once; the hub forwards presence fixes only while it is on", async () => {
    const env = phones(3);
    const { ps, links, clock } = env;
    const [a, b, d] = ps as [Phone, Phone, Phone];
    a.router.setHubStatus({ bat: 70, chg: true, wifi: false });
    b.router.setHubStatus({ bat: 70, chg: false, wifi: false });
    a.router.setPresenceInterest(false);
    b.router.setPresenceInterest(false);
    links.link(a.id.deviceId, b.id.deviceId);
    for (let i = 0; i < 20 && !b.router.hubCovered; i++) {
      await a.router.broadcast('presence', utf8('{}'));
      await clock.advance(200);
    }
    expect(b.router.hubCovered).toBe(true);
    // B keeps talking to the hub (no idle beat would carry the flag), then opens the map.
    await b.router.broadcast('chat', utf8('{"text":"busy"}'));
    b.router.setPresenceInterest(true);
    await clock.advance(100);
    await d.router.broadcast('presence', utf8('{"from":"d"}'));
    await clock.advance(300);
    expect(b.got.some((m) => m.sender === d.id.deviceId && fromUtf8(m.payload).includes('"from":"d"'))).toBe(true);
  });

  it('a dropped member-to-member link reaches the hub at once: a broadcast still gets to the other member', async () => {
    const { ps, clock, links } = await grouped();
    const [, b, c] = ps as [Phone, Phone, Phone];
    links.unlink(b.id.deviceId, c.id.deviceId);
    // B and C keep sending to the hub (no idle beat would carry the new links).
    for (let i = 0; i < 4; i++) {
      await b.router.broadcast('presence-precise', utf8('{}'));
      await c.router.broadcast('presence-precise', utf8('{}'));
      await clock.advance(HUB.tickMs / 2);
    }
    await c.router.broadcast('chat', utf8('{"text":"after drop"}'));
    await clock.advance(300);
    expect(b.got.filter((m) => m.kind === 'chat' && fromUtf8(m.payload).includes('after drop')).length).toBe(1);
  });

  it('the hub forwards a broadcast it first had directly from a non-follower (old build linked only to the hub)', async () => {
    const env = phones(3, { old: [2] });
    const { ps, links, clock } = env;
    const [a, b, x] = ps as [Phone, Phone, Phone];
    a.router.setHubStatus({ bat: 70, chg: true, wifi: false });
    b.router.setHubStatus({ bat: 70, chg: false, wifi: false });
    links.link(a.id.deviceId, b.id.deviceId);
    links.link(a.id.deviceId, x.id.deviceId);
    for (let i = 0; i < 20 && !b.router.hubCovered; i++) {
      await a.router.broadcast('presence', utf8('{}'));
      await clock.advance(200);
    }
    expect(b.router.hubCovered).toBe(true);
    await x.router.broadcast('chat', utf8('{"text":"from old"}'));
    await clock.advance(500);
    expect(b.got.filter((m) => m.kind === 'chat' && fromUtf8(m.payload).includes('from old')).length).toBe(1);
  });

  it('the whole circle linked: an ephemeral broadcast goes to no relay, a durable one to one copy (as without a hub)', async () => {
    const { ps, clock } = await grouped(3, [0, 1, 2]);
    const [a, b, c] = ps as [Phone, Phone, Phone];
    expect(b.router.hubOf).toBe(a.id.deviceId);
    const sum = () => ps.reduce((n, p) => n + p.c.published, 0);
    const pub0 = sum();
    const hubIn0 = a.router.stats.received;
    await b.router.broadcast('presence-precise', utf8('{"lat":1}'));
    await clock.advance(300);
    expect(sum()).toBe(pub0);
    expect(a.router.stats.received).toBeGreaterThan(hubIn0);
    await b.router.broadcast('emote', utf8('{"preset":"wave"}'));
    await clock.advance(300);
    expect(sum()).toBe(pub0 + 1);
    for (const m of [a, c]) expect(m.got.filter((x) => x.kind === 'emote').length).toBe(1);
  });

  it('property: whatever bytes a hub tampers in a forward, the member accepts only the untouched original, once', async () => {
    const { ps, clock, links } = await grouped(3, [0, 1]);
    const [a, b, c] = ps as [Phone, Phone, Phone];
    const fromHub = links.for(a.id.deviceId);
    let n = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(fc.nat(), fc.integer({ min: 1, max: 255 })), { maxLength: 3 }), fc.boolean(), async (flips, twice) => {
        const text = `m${n++}`;
        const real = sealWithId(c.st, c.id, 'chat', utf8(JSON.stringify({ text })), clock.now());
        const wire = real.wire.slice();
        for (const [at, x] of flips) wire[at % wire.length] = wire[at % wire.length]! ^ x;
        const changed = wire.some((v, i) => v !== real.wire[i]);
        const fwd = encodeDown(randomId(), wire, false);
        fromHub.send(b.id.deviceId, fwd);
        if (twice) fromHub.send(b.id.deviceId, fwd);
        await flush();
        const got = b.got.filter((m) => m.kind === 'chat' && fromUtf8(m.payload).includes(`"${text}"`));
        expect(got.length).toBe(changed ? 0 : 1);
        if (got.length) expect(got[0]!.sender).toBe(c.id.deviceId);
      }),
      { numRuns: 40 },
    );
  });

  it('property: frames round-trip (uplink ticket fields, envelope bytes, downlink id and flag)', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 1, maxLength: 600 }),
        fc.record({ c: fc.integer({ min: 0, max: 2 ** 32 - 1 }), d: fc.boolean(), x: fc.option(fc.integer({ min: 0, max: 2 ** 32 - 1 }), { nil: null }), pt: fc.boolean(), n: fc.integer({ min: 0, max: 255 }), to: fc.option(fc.hexaString({ minLength: 1, maxLength: 64 }), { nil: null }) }),
        fc.boolean(),
        (env, r, hist) => {
          const t: UplinkTicket = { createdAt: r.c, durable: r.d, expiration: r.x, presenceTopic: r.pt, copies: r.n, to: r.to, sig: randomId() + randomId() };
          const up = decodeFrame(encodeUp(t, env));
          expect(up).toEqual({ up: true, t, env });
          const id = randomId();
          expect(decodeFrame(encodeDown(id, env, hist))).toEqual({ up: false, evId: id, historic: hist, env });
        },
      ),
    );
  });

  it('near peers: dialled only with the hub on, only members that advertise groupHub', async () => {
    const { ids, log } = crew(4);
    const net = new TestNet();
    const links = new Links();
    const dialed: string[] = [];
    const st = replay(log, ids[0]!);
    const r = new Router({ self: ids[0]!, circle: () => st, pool: net.pool('a'), publicRelays: ['wss://t'], direct: links.for(ids[0]!.deviceId, dialed), peerCaps: (id) => (id === ids[2]!.deviceId ? OLD_MASK : LOCAL_CAP_MASK) });
    r.start(Math.floor(Date.now() / 1000) - 60);
    r.setNearPeers([ids[1]!.deviceId, ids[2]!.deviceId, 'stranger']);
    expect(dialed).toEqual([]);
    r.setGroupHub(true);
    r.setNearPeers([ids[1]!.deviceId, ids[2]!.deviceId, 'stranger']);
    expect(dialed).toEqual([ids[1]!.deviceId]);
    r.stop();
  });
});

describe('home Wi-Fi warm links', () => {
  it('dials the housemates, keeps only their links through sentinel, ignores strangers and removed ids', async () => {
    const { ids, log } = crew(4);
    const net = new TestNet();
    const links = new Links();
    const dialed: string[] = [];
    const st = replay(log, ids[0]!);
    const direct = links.for(ids[0]!.deviceId, dialed);
    const r = new Router({ self: ids[0]!, circle: () => st, pool: net.pool('a'), publicRelays: ['wss://t'], direct });
    r.start(Math.floor(Date.now() / 1000) - 60);
    r.setWarmPeers([ids[1]!.deviceId, 'not-a-member', ids[0]!.deviceId]);
    expect(dialed).toEqual([ids[1]!.deviceId]);
    expect(r.warmPeers).toEqual([ids[1]!.deviceId]);
    links.link(ids[0]!.deviceId, ids[1]!.deviceId);
    links.link(ids[0]!.deviceId, ids[2]!.deviceId);
    r.enterSentinel(Math.floor(Date.now() / 1000) - 60);
    expect(direct.connected()).toEqual([ids[1]!.deviceId]);
    expect(direct.disconnected).toEqual([ids[2]!.deviceId]);
    r.stop();
  });
});

describe('cellular / not grouped: byte-for-byte the old behaviour', () => {
  /** Every pool call (relays, filters, event shape) and direct send of one scripted session. */
  async function trace(setup: (r: Router) => void) {
    const { ids, log } = crew(3);
    const net = new TestNet();
    const out: string[] = [];
    const inner = net.pool('x');
    const pool: RelayPool = {
      publish: (relays, ev) => {
        out.push(`pub ${relays.join(',')} k${ev.kind} ${ev.tags.map((t) => t[0]).join(',')} ${ev.content.length}`);
        return inner.publish(relays, ev);
      },
      subscribe: (relays, filter, params) => {
        const f = { ...filter, '#t': filter['#t']?.length, authors: filter.authors?.length };
        out.push(`sub ${relays.join(',')} ${JSON.stringify(f)}`);
        return inner.subscribe(relays, filter, params);
      },
    };
    const links = new Links();
    const direct = links.for(ids[0]!.deviceId);
    const send = direct.send;
    direct.send = (p, b) => {
      out.push(`direct ${b.length}`);
      return send(p, b);
    };
    const clock = new ManualClock();
    const st = replay(log, ids[0]!);
    const r = new Router({ self: ids[0]!, circle: () => st, pool, publicRelays: ['wss://a', 'wss://b'], direct, clock, peerCaps: () => LOCAL_CAP_MASK, ...(setup.length ? {} : {}) });
    setup(r);
    r.start(Math.floor(clock.now() / 1000) - 60);
    await r.broadcast('presence', utf8('{"lat":1}'));
    await r.sendTo(ids[1]!.deviceId, 'chat', utf8('{"text":"x"}'));
    await r.broadcast('sync-sv', utf8('sv'));
    await clock.advance(30_000);
    r.enterSentinel(Math.floor(clock.now() / 1000) - 60);
    await r.broadcast('presence', utf8('{"lat":2}'));
    r.exitSentinel(Math.floor(clock.now() / 1000) - 60);
    await clock.advance(30_000);
    r.stop();
    return out.map((l) => l.replace(/"since":\d+/g, 'since').replace(/"until":\d+/g, 'until'));
  }

  it('group hub on with no capable direct peer, and no housemates, changes no relay or direct traffic', async () => {
    const plain = await trace(() => undefined);
    const withFeatures = await trace((r) => {
      r.setGroupHub(true);
      r.setHubStatus({ bat: 80, chg: true, wifi: false });
      r.setWarmPeers([]);
    });
    expect(withFeatures).toEqual(plain);
    expect(plain.some((l) => l.startsWith('pub'))).toBe(true);
  });
});

describe('protocol', () => {
  it('advertises groupHub in the local capability mask', () => {
    expect(LOCAL_CAP_MASK & CAPS.groupHub).toBe(CAPS.groupHub);
  });
});
