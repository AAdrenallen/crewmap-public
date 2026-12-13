/** Fix regressions as properties, chunk f (table: docs/fix-properties/f.md). Fixed seed, fails on the pre-fix source. */
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { utf8 } from '../src/crypto/sodium';
import { PresenceBook, type Presence } from '../src/presence';
import type { Router } from '../src/router';

const run = { seed: 20261212, numRuns: 200 } as const;

type Handler = (m: { sender: string; payload: Uint8Array; receivedAt: number; via: string }) => void;

function fakeRouter(): { router: Router; deliver: (sender: string, p: Presence) => void } {
  const hs = new Map<string, Handler>();
  const router = { on: (type: string, h: Handler) => hs.set(type, h) } as unknown as Router;
  return { router, deliver: (sender, p) => hs.get('presence')?.({ sender, payload: utf8(JSON.stringify(p)), receivedAt: p.t, via: 'relay' }) };
}

describe('fixes (chunk f): p2p', () => {
  // 0758164: a still phone re-sends the same fix with a newer `seen`; copies arriving out of order kept the last one read.
  it('the same fix re-sent keeps the latest check-in, whatever order the copies arrive in', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 2, maxLength: 6 }), (seens) => {
        const { router, deliver } = fakeRouter();
        const book = new PresenceBook(router);
        const t = 1_800_000_000_000;
        for (const s of seens)
          deliver('peer', { lat: 45.5017, lng: -73.5673, acc: 10, spd: 0, hdg: null, act: 'still', bat: 50, chg: false, t, seen: t + s, prec: 'a' });
        return book.get('peer')?.seen === t + Math.max(...seens);
      }),
      run,
    );
  });
});
