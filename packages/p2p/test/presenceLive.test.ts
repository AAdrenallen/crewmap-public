import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PRESENCE_LIVE, PresenceLive } from '../src/transport/presenceLive';
import type { NostrEvent, NostrFilter } from '../src/transport/types';

/** D153: a fast stream is heard on one relay, with the others standing by (transport/presenceLive.ts). */
const SEED = 20261221;
const RELAYS = ['r0', 'r1', 'r2', 'r3'];

/** Virtual time, relays that store and serve events, and per-relay "nothing gets through" windows (seconds). */
class World {
  now = 1_780_000_000_000;
  private jobs: { at: number; fn: () => void; id: number }[] = [];
  private seq = 0;
  readonly subs = new Set<{ relays: string[]; filter: NostrFilter; onevent: (e: NostrEvent) => void; have: (id: string) => boolean }>();
  readonly stored = new Map<string, NostrEvent[]>(RELAYS.map((r) => [r, []]));
  readonly deaf: { relay: string; from: number; to: number }[] = [];
  /** Relays whose socket is closed (known to the pool): a subscription opened there meanwhile is never repeated. */
  readonly closed = new Set<string>();
  readonly seen = new Set<string>();
  /** Copies downloaded, and fixes taken in: friend → newest created_at, and when. */
  frames = 0;
  /** Measured worst sender lag, as the replay cursors know it. */
  lagS = 0;
  /** Loses single events on their way to this phone. */
  drop: ((e: NostrEvent) => boolean) | null = null;
  readonly got = new Map<string, { t: number; at: number }>();
  readonly start = this.now;
  timers = {
    setTimeout: (fn: () => void, ms: number) => {
      const id = ++this.seq;
      this.jobs.push({ at: this.now + ms, fn, id });
      return id;
    },
    clearTimeout: (h: unknown) => void (this.jobs = this.jobs.filter((j) => j.id !== h)),
  };
  get pendingTimers(): number {
    return this.jobs.length;
  }
  private up(relay: string): boolean {
    const s = (this.now - this.start) / 1000;
    return !this.deaf.some((d) => d.relay === relay && s >= d.from && s < d.to);
  }
  private push(sub: { filter: NostrFilter; onevent: (e: NostrEvent) => void; have: (id: string) => boolean }, e: NostrEvent): void {
    if (!sub.filter.authors!.includes(e.pubkey) || e.created_at < sub.filter.since!) return;
    if (this.drop?.(e)) return;
    this.frames++;
    // Like the simulator's pool, sometimes hands on a copy without asking first.
    if (this.frames % 2 || !sub.have(e.id)) sub.onevent(e);
  }
  publish(relays: string[], friend: string, o: { clockS?: number; tier?: string } = {}): void {
    const e = { id: `${friend}@${this.now}${o.tier ?? ''}`, pubkey: `k-${friend}`, created_at: Math.floor(this.now / 1000) + (o.clockS ?? 0), kind: 1420, tags: [['t', 'topic']], content: '', sig: '' } as unknown as NostrEvent;
    for (const r of relays) {
      this.stored.get(r)!.push(e);
      if (this.up(r) && !this.closed.has(r)) for (const s of [...this.subs]) if (s.relays.includes(r)) this.push(s, e);
    }
  }
  run(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      this.jobs.sort((a, b) => a.at - b.at || a.id - b.id);
      const j = this.jobs[0];
      if (!j || j.at > end) break;
      this.jobs.shift();
      this.now = Math.max(this.now, j.at);
      j.fn();
    }
    this.now = end;
  }
  live(friends: string[]): PresenceLive {
    return new PresenceLive(
      {
        publish: () => [],
        listConnectionStatus: () => new Map(RELAYS.map((r) => [`${r}/`, !this.closed.has(r)])),
        subscribe: (all, filter, p) => {
          const relays = all.filter((r) => !this.closed.has(r));
          const s = { relays, filter, onevent: p.onevent, have: p.alreadyHaveEvent! };
          this.subs.add(s);
          for (const r of relays) if (this.up(r)) for (const e of this.stored.get(r)!) this.push(s, e);
          return { close: () => void this.subs.delete(s) };
        },
      },
      RELAYS,
      friends,
      {
        filterFor: (ids, since) => ({ authors: ids.map((i) => `k-${i}`), '#t': ['topic'], since }),
        have: (id) => this.seen.has(id),
        onevent: (e) => {
          this.seen.add(e.id);
          const f = e.pubkey.slice(2);
          // Junk (a relay's own making) carries no content: it does not open.
          if (e.content === 'junk') return undefined;
          this.got.set(f, { t: e.created_at, at: this.now });
          return { sender: f, sentAt: e.created_at * 1000 };
        },
        marginS: () => 60 + this.lagS,
        clock: () => this.now,
        timers: this.timers,
      },
    );
  }
}

describe('one-relay presence stream (D153)', () => {
  it('a steady stream costs one download per fix instead of two; a slow friend keeps both copies', () => {
    const w = new World();
    const live = w.live(['fast', 'slow']);
    for (let s = 0; s < 120; s += 5) {
      w.publish(['r0', 'r1'], 'fast');
      w.run(5000);
    }
    expect(live.solo).toEqual(['fast']);
    w.frames = 0;
    for (let s = 0; s < 300; s += 5) {
      w.publish(['r0', 'r1'], 'fast');
      w.run(5000);
    }
    expect(w.frames).toBe(60);
    w.publish(['r0', 'r1'], 'slow');
    expect(w.frames).toBe(62);
    live.close();
    expect([w.subs.size, w.pendingTimers]).toEqual([0, 0]);
  });

  it('property: whichever relays go silent and whenever, no fix some relay delivers is seen later than one stall after it was sent', () => {
    const win = fc.record({ relay: fc.constantFrom('r0', 'r1'), from: fc.integer({ min: 0, max: 900 }), len: fc.integer({ min: 1, max: 400 }) });
    fc.assert(
      fc.property(fc.array(win, { maxLength: 5 }), fc.array(fc.record({ at: fc.integer({ min: 0, max: 900 }), len: fc.integer({ min: 5, max: 60 }) }), { maxLength: 4 }), fc.constantFrom(3, 5, 6), (wins, stops, every) => {
        const w = new World();
        // One of the two copies' relays always works: r1 is silent only where r0 is not.
        for (const x of wins) if (x.relay === 'r0') w.deaf.push({ relay: 'r0', from: x.from, to: x.from + x.len });
        const r0Down = [...w.deaf];
        for (const x of wins) if (x.relay === 'r1' && !r0Down.some((d) => d.from < x.from + x.len + 60 && x.from < d.to + 60)) w.deaf.push({ relay: 'r1', from: x.from, to: x.from + x.len });
        const live = w.live(['f', 'other']);
        let bad = '';
        let sent = 0;
        for (let s = 0; s < 1300; s++) {
          const stopped = stops.some((x) => s >= x.at && s < x.at + x.len);
          if (!stopped && s % every === 0) {
            sent = Math.floor(w.now / 1000);
            w.publish(['r0', 'r1'], 'f');
          }
          w.run(1000);
          const have = w.got.get('f')?.t ?? 0;
          // Everything sent more than one stall ago is held (the newest of it at least).
          const due = Math.floor(w.now / 1000) - Math.ceil(PRESENCE_LIVE.stallMs / 1000) - 1;
          const newestDue = Math.min(sent, due - ((due - Math.floor(w.start / 1000)) % every));
          if (!stopped && !stops.some((x) => s >= x.at && s < x.at + x.len + 20) && have < newestDue) bad ||= `at ${s}s: have ${have - w.start / 1000}, due ${newestDue - w.start / 1000}`;
        }
        expect(bad).toBe('');
        live.close();
        expect([w.subs.size, w.pendingTimers]).toEqual([0, 0]);
      }),
      { seed: SEED, numRuns: 300 },
    );
  }, 30_000);

  it('both usual relays down: the sender falls through to the others, and so does the listener', () => {
    const w = new World();
    const live = w.live(['f']);
    for (let s = 0; s < 400; s += 5) {
      const out = s >= 200;
      if (s === 200) w.deaf.push({ relay: 'r0', from: 200, to: 1e9 }, { relay: 'r1', from: 200, to: 1e9 });
      w.publish(out ? ['r2', 'r3'] : ['r0', 'r1'], 'f');
      w.run(5000);
      if (s >= 200 + (2 * PRESENCE_LIVE.stallMs) / 1000 + 5) expect(w.now / 1000 - w.got.get('f')!.t).toBeLessThanOrEqual(6);
    }
    live.close();
  });

  it('review: nothing moves to a relay that is down, and a stand-by relay that was down is joined when it is back', () => {
    const w = new World();
    const live = w.live(['f']);
    const drive = (s: number, relays: string[]) => {
      for (let i = 0; i < s; i += 5) {
        w.publish(relays, 'f');
        w.run(5000);
      }
    };
    drive(20, ['r0', 'r1']);
    w.closed.add('r0');
    drive(120, ['r1']);
    // Not split: the first subscription still covers r0 for when its socket is back.
    expect([...w.subs].map((x) => x.relays)).toEqual([RELAYS]);
    w.closed.delete('r0');
    drive(120, ['r0', 'r1']);
    expect(live.solo).toEqual(['f']);
    // r1 closed, then r0 silent: the sender falls through to r2; later r1 is back and only r1 gets the fixes.
    w.closed.add('r1');
    w.deaf.push({ relay: 'r0', from: (w.now - w.start) / 1000, to: 1e9 });
    drive(60, ['r2', 'r3']);
    expect(w.now - w.got.get('f')!.at).toBeLessThanOrEqual(5000);
    w.closed.delete('r1');
    drive(60, ['r2', 'r3']);
    drive(60, ['r1']);
    expect(w.now - w.got.get('f')!.at).toBeLessThanOrEqual(5000);
    live.close();
  });

  it('review: a slow friend whose clock runs behind is still heard right after the split', () => {
    const w = new World();
    w.lagS = 60;
    const live = w.live(['f', 'late']);
    for (let s = 0; s < 100; s += 5) {
      w.publish(['r0', 'r1'], 'f');
      w.run(5000);
    }
    expect(live.solo).toEqual(['f']);
    w.publish(['r0', 'r1'], 'late', { clockS: -60 });
    expect(w.got.get('late')!.at).toBe(w.now);
    live.close();
  });

  it('review: a lost sharing tier is fetched although the broadcast of the same fix arrived', () => {
    const w = new World();
    const live = w.live(['f']);
    // Every third tier is stamped in the next second, as when the two are sealed across one.
    let n = 0;
    const fix = () => {
      w.publish(['r0', 'r1'], 'f');
      w.publish(['r0', 'r1'], 'f', { tier: 'T', clockS: n++ % 3 === 0 ? 1 : 0 });
    };
    for (let s = 0; s < 100; s += 5) {
      fix();
      w.run(5000);
    }
    expect(live.solo).toEqual(['f']);
    let lost = '';
    w.drop = (e) => !lost && e.id.endsWith('T') && !!(lost = e.id);
    fix();
    w.run(3000);
    expect(lost).not.toBe('');
    expect(w.seen.has(lost)).toBe(true);
    live.close();
  });

  it('review: a relay that swallows fixes and sends junk under the friend\'s key instead cannot keep the others from being asked', () => {
    const w = new World();
    const live = w.live(['f']);
    for (let s = 0; s < 100; s += 5) {
      w.publish(['r0', 'r1'], 'f');
      w.run(5000);
    }
    expect(live.solo).toEqual(['f']);
    w.deaf.push({ relay: 'r0', from: (w.now - w.start) / 1000, to: 1e9 });
    const first = [...w.subs].find((x) => x.relays.length === 1)!;
    for (let s = 0; s < 30; s += 5) {
      w.publish(['r0', 'r1'], 'f');
      first.onevent({ id: `junk${s}`, pubkey: 'k-f', created_at: 1e12 + s, kind: 1420, tags: [], content: 'junk', sig: '' } as unknown as NostrEvent);
      w.run(5000);
    }
    expect(w.now - w.got.get('f')!.at).toBeLessThanOrEqual(5000);
    live.close();
  });

  it('review: one extra fix right after another (a hard brake) does not make every later fix look incomplete', () => {
    const w = new World();
    const live = w.live(['f']);
    for (let s = 0; s < 200; s += 5) {
      w.publish(['r0', 'r1'], 'f');
      w.run(1000);
      if (s === 120) w.publish(['r0', 'r1'], 'f');
      w.run(4000);
      if (s > 90) expect(live.solo).toEqual(['f']);
    }
    live.close();
  });

  it('review: a sender clock set back does not leave the stand-by waiting for the old time', () => {
    const w = new World();
    const live = w.live(['f']);
    for (let s = 0; s < 100; s += 5) {
      w.publish(['r0', 'r1'], 'f', { clockS: 600 });
      w.run(5000);
    }
    expect(live.solo).toEqual(['f']);
    for (let s = 0; s < 10; s += 5) {
      w.publish(['r0', 'r1'], 'f');
      w.run(5000);
    }
    w.deaf.push({ relay: 'r0', from: (w.now - w.start) / 1000, to: 1e9 });
    for (let s = 0; s < 20; s += 5) {
      w.publish(['r0', 'r1'], 'f');
      w.run(5000);
    }
    expect(w.now - w.got.get('f')!.at).toBeLessThanOrEqual(5000);
    live.close();
  });

  it('property: a first relay that never delivers does not make the stream flap; bounded requests', () => {
    const w = new World();
    w.deaf.push({ relay: 'r0', from: 0, to: 1e9 });
    let opened = 0;
    const live = w.live(['f']);
    const add = w.subs.add.bind(w.subs);
    w.subs.add = (s) => (opened++, add(s));
    for (let s = 0; s < 3600; s += 5) {
      w.publish(['r0', 'r1'], 'f');
      w.run(5000);
    }
    expect(w.got.get('f')!.t).toBeGreaterThan(Math.floor(w.now / 1000) - 10);
    expect(opened).toBeLessThan(12);
    live.close();
  });
});
