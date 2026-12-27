import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync as Db } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The real schema and SQL on a real database file: expo-sqlite's calls mapped onto Node's own SQLite.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: typeof Db };
const root = mkdtempSync(join(tmpdir(), 'cm-db-'));
const file = join(root, 'crewmap.db');
let raw: Db;
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => {
    raw = new DatabaseSync(file);
    type Args = (string | number | null)[];
    const d = {
      execAsync: async (sql: string) => raw.exec(sql),
      runAsync: async (sql: string, ...a: Args) => ({ changes: Number(raw.prepare(sql).run(...a).changes) }),
      getFirstAsync: async (sql: string, ...a: Args) => raw.prepare(sql).get(...a) ?? null,
      getAllAsync: async (sql: string, ...a: Args) => raw.prepare(sql).all(...a),
      withTransactionAsync: async (fn: () => Promise<void>) => {
        raw.exec('BEGIN');
        try {
          await fn();
          raw.exec('COMMIT');
        } catch (e) {
          raw.exec('ROLLBACK');
          throw e;
        }
      },
    };
    return d;
  },
}));

import * as db from './db';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 24);
const keys = () => (raw.prepare('SELECT key FROM kv ORDER BY key').all() as { key: string }[]).map((r) => r.key);
const trip = (id: string, endedAt: number, n = 1800) => ({
  id, startedAt: endedAt - n * 2000, endedAt, distanceM: 1000, durationS: n * 2, topSpeedKph: 50, avgSpeedKph: 40, score: 90, passenger: false, events: [],
  points: Array.from({ length: n }, (_, i) => ({ t: endedAt - (n - i) * 2000, lat: 45.5017 + i * 1.2345678e-5, lng: -73.5673, speed: Math.fround(13.89), heading: null, limitKph: 50 })),
});

beforeAll(async () => {
  await db.openDb();
});
afterAll(() => {
  raw.close();
  rmSync(root, { recursive: true, force: true });
});

describe('retention purge', () => {
  it('drops route caches unused for 30 days and keeps the ones in use', async () => {
    const old = NOW - 40 * DAY;
    await db.kvSet('routeFull:1,1>2,2:peak', old);
    await db.kvSet('routeVias:1,1>2,2', [{ lat: 1, lng: 1 }]);
    await db.kvSet('routeFull:3,3>4,4:peak', old);
    await db.kvSet('routeFull:3,3>4,4:other', NOW - DAY);
    await db.kvSet('routeVias:3,3>4,4', []);
    await db.kvSet('routeFull:3,3>4,4:peak:toll', old);
    await db.kvSet('routeVias:3,3>4,4:toll', []);
    await db.kvSet('wiki.a', { at: old });
    await db.kvSet('wiki.b', { at: NOW });
    await db.kvSet('settings', { t: 1 });
    await db.purgeOlderThan(365, NOW);
    expect(keys()).toEqual(['routeFull:3,3>4,4:other', 'routeVias:3,3>4,4', 'settings', 'wiki.b']);
  });

  it('forgets the last positions of a crew that is gone, not those of a current one', async () => {
    raw.exec("INSERT INTO circle_ops (circle_id, seq, json) VALUES ('here', 0, '{}')");
    for (const id of ['here', 'gone']) for (const k of ['presenceCache', 'lastOnline', 'invites', 'joinCodes']) await db.kvSet(`${k}:${id}`, []);
    await db.kvSet('lastOnline:mailbox', 5);
    await db.purgeOlderThan(365, NOW);
    expect(keys().filter((k) => /presence|lastOnline|invites|joinCodes/.test(k))).toEqual(['invites:here', 'joinCodes:here', 'lastOnline:here', 'lastOnline:mailbox', 'presenceCache:here']);
  });
});

describe('deleteCrewKv', () => {
  it("never takes another crew's invites, also while that crew's log is being rewritten", async () => {
    const op = (seq: number) => ({ seq }) as never;
    await db.saveCircleOps('here', [op(0)]);
    for (const id of ['here', 'left']) for (const k of ['presenceCache', 'lastOnline', 'invites', 'joinCodes']) await db.kvSet(`${k}:${id}`, []);
    // Every interleaving a slow phone may produce: start the cleanup after n steps of the rewrite.
    for (let n = 0; n < 12; n++) {
      const save = db.saveCircleOps('here', [op(0), op(1), op(2)]);
      for (let i = 0; i < n; i++) await Promise.resolve();
      await Promise.all([save, db.deleteCrewKv('left')]);
    }
    const crew = keys().filter((k) => /:(here|left)$/.test(k));
    expect(crew).toEqual(['invites:here', 'joinCodes:here', 'lastOnline:here', 'presenceCache:here']);
  });
});

describe('compactDb', () => {
  it('leaves a healthy file alone, and shrinks it after a big purge without losing rows', async () => {
    for (let i = 0; i < 40; i++) await db.saveTrip(trip(`old${i}`, NOW - 100 * DAY + i));
    await db.saveTrip(trip('new', NOW - DAY));
    raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const full = statSync(file).size;
    expect(await db.compactDb()).toBe(false);
    await db.purgeOlderThan(30, NOW);
    const purged = statSync(file).size;
    // Too much left in it to rebuild in memory: left as it is.
    expect(await db.compactDb(1024)).toBe(false);
    expect(await db.compactDb()).toBe(true);
    const after = statSync(file).size;
    expect(purged).toBe(full);
    expect(after).toBeLessThan(full * 0.1);
    expect((await db.loadTrip('new'))?.points).toHaveLength(1800);
    expect(await db.compactDb()).toBe(false);
  }, 30_000);
});

describe('chat threads', () => {
  const msg = (id: string, t: number) => ({ id, thread: 'th', from: 'a', to: 'b', text: id, t, mine: false, status: 'delivered' as const, read: false });

  // Runs the real SQL: an earlier version failed on every thread with "no such column: rowid".
  it('returns every message oldest first, and the newest ones when a limit is given', async () => {
    for (let i = 0; i < 250; i++) await db.chatDb.put(msg(`m${i}`, NOW + i));
    const all = await db.chatDb.thread('th');
    expect(all.map((m) => m.id)).toEqual(Array.from({ length: 250 }, (_, i) => `m${i}`));
    expect((await db.chatDb.thread('th', 2)).map((m) => m.id)).toEqual(['m248', 'm249']);
  });
});
