/**
 * Regression properties for past p2p fixes (table in docs/LEARNINGS.md, "Fix regressions as properties").
 * Each failed against the pre-fix code and passes now. Fixed seeds.
 */
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { DelayOutbox, outboxTarget, smsUri, type OutboxRow } from '../src/outbox';
import { Mailbox } from '../src/mailbox';
import type { RelayPool } from '../src/transport/types';

const SEED = 20261212;
const NOW = 1_780_000_000_000;

function memStore() {
  const rows = new Map<string, OutboxRow>();
  return {
    load: async () => [...rows.values()],
    put: async (r: OutboxRow) => void rows.set(r.id, { ...r }),
    remove: async (id: string) => void rows.delete(id),
  };
}

describe('outbox flushes oldest first (29150cf)', () => {
  it('rows go out in the order they were stranded, beacons included, even within one millisecond', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(fc.constantFrom('sos', 'check-in', 'beacon'), fc.integer({ min: 0, max: 2 })), { minLength: 2, maxLength: 12 }), async (rows) => {
        const ob = new DelayOutbox(memStore());
        await ob.load(NOW);
        let t = NOW;
        rows.forEach(([kind, dt], i) => {
          t += dt; // 0 ms apart is common: a full row and its beacon are stranded in the same tick
          ob.stranded({ id: `r${i}`, target: outboxTarget('crew1', 'dev-b'), kind, bytes: new Uint8Array([i]), createdAt: t }, t);
        });
        const sent: string[] = [];
        await ob.flush(t, async (r) => (sent.push(r.id), true), true);
        return sent.join() === rows.map((_, i) => `r${i}`).join();
      }),
      { seed: SEED, numRuns: 200 },
    );
  });
});

describe('SMS fallback text (29150cf, c0e871a)', () => {
  it('with no position, the body never ends on a dangling colon', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), fc.constantFrom(':', ': ', ' :', ':  '), fc.boolean(), (lead, colon, ios) => {
        const uri = smsUri('+1 514 555 0100', `${lead}${colon}`, null, null, ios);
        return uri !== null && !decodeURIComponent(uri.split('body=')[1]!).match(/:\s*$/);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it('iOS gets `&body=`, Android `?body=`', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), fc.boolean(), (text, ios) => {
        const uri = smsUri('5145550100', text, 45.5, -73.55, ios)!;
        return uri.startsWith(`sms:5145550100${ios ? '&' : '?'}body=`);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });
});

describe('mailbox partial batches are bounded (6ecd4ab)', () => {
  it('never holds more than 16 incomplete batches, however many arrive', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 200 }), (n) => {
        const pool = {} as RelayPool;
        const mb = new Mailbox(pool, () => [], { deviceId: 'me' } as never, () => undefined, () => undefined);
        const h = mb as unknown as { handle(m: unknown): void; partial: Map<string, unknown> };
        for (let i = 0; i < n; i++) h.handle({ type: 'log', circleId: 'c', ops: [], part: 0, parts: 2, batch: `b${i}` });
        return h.partial.size <= 16;
      }),
      { seed: SEED, numRuns: 100 },
    );
  });
});
