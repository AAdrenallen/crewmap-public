import * as SQLite from 'expo-sqlite';
import { parseAttachment, type ChatPersistence, type ChatStatus, type CircleOp, type StoredChat } from '@crewmap/p2p';
import { compactPoints, simplifyToCount, type Trip } from '@crewmap/shared/driving';
import { decodePolyline, encodePolyline, type LatLng } from '@crewmap/shared/geo';
import type { RouteTrace, TimedTrace } from '@crewmap/shared/navigation';
import type { Place } from '@crewmap/shared/places';
import { computeStats, foldLifetime, parseLifetime, recordBadges, type Lifetime, type TripSummary, type Visit, type WalkSummary } from '@crewmap/shared/stats';

/**
 * On-device store. Raw location/trip history never leaves the phone (except inside the owner's encrypted backup).
 * Schema changes go through MIGRATIONS (append-only).
 */
const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS circle_ops (circle_id TEXT NOT NULL, seq INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (circle_id, seq));
   CREATE TABLE IF NOT EXISTS ydoc (id INTEGER PRIMARY KEY AUTOINCREMENT, circle_id TEXT NOT NULL, kind TEXT NOT NULL, data BLOB NOT NULL);
   CREATE INDEX IF NOT EXISTS ydoc_circle ON ydoc(circle_id);
   CREATE TABLE IF NOT EXISTS trips (
     id TEXT PRIMARY KEY NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, distance_m REAL NOT NULL,
     duration_s REAL NOT NULL, top_kph INTEGER NOT NULL, avg_kph INTEGER NOT NULL, score INTEGER, passenger INTEGER NOT NULL DEFAULT 0,
     events TEXT NOT NULL, points TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS trips_started ON trips(started_at);
   CREATE TABLE IF NOT EXISTS walks (started_at INTEGER PRIMARY KEY NOT NULL, ended_at INTEGER NOT NULL, distance_m REAL NOT NULL, kind TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS visits (t INTEGER NOT NULL, place_key TEXT NOT NULL, city TEXT, lat REAL NOT NULL, lng REAL NOT NULL);
   CREATE INDEX IF NOT EXISTS visits_t ON visits(t);
   CREATE TABLE IF NOT EXISTS history (t INTEGER PRIMARY KEY NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, acc REAL NOT NULL, speed REAL);
   CREATE TABLE IF NOT EXISTS places (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY NOT NULL, to_id TEXT NOT NULL, kind TEXT NOT NULL, payload BLOB NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS hazards (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL, expires_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS geocache (key TEXT PRIMARY KEY NOT NULL, city TEXT, t INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS bench (t INTEGER NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL);`,
  `CREATE TABLE IF NOT EXISTS route_traces (
     trip_id TEXT PRIMARY KEY NOT NULL, ended_at INTEGER NOT NULL, distance_m REAL NOT NULL, poly TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS route_traces_ended ON route_traces(ended_at);`,
  `CREATE TABLE IF NOT EXISTS chat (
     id TEXT PRIMARY KEY NOT NULL, thread TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT, text TEXT NOT NULL, t INTEGER NOT NULL,
     mine INTEGER NOT NULL, status TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX IF NOT EXISTS chat_thread ON chat(thread, t);`,
  // Simplified polyline (~40 points, precision 5) so the drives list never loads full point arrays.
  `ALTER TABLE trips ADD COLUMN poly TEXT;`,
  // Trip memories (D68): crewmate fixes received while I drive and emotes exchanged meanwhile (raw, retention-purged),
  // and the memories themselves (self-contained JSON; tracks stripped after retention unless kept).
  `CREATE TABLE IF NOT EXISTS mem_tracks (who TEXT NOT NULL, t INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, spd REAL, PRIMARY KEY (who, t));
   CREATE INDEX IF NOT EXISTS mem_tracks_t ON mem_tracks(t);
   CREATE TABLE IF NOT EXISTS mem_events (t INTEGER NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL, preset TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS mem_events_t ON mem_events(t);
   CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY NOT NULL, start INTEGER NOT NULL, end_t INTEGER NOT NULL, json TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS memories_start ON memories(start);`,
  // Query & purge indexes (eliminates full-table scans on retention purge, unread counts, and benchmarks).
  `CREATE INDEX IF NOT EXISTS trips_ended ON trips(ended_at);
   CREATE INDEX IF NOT EXISTS walks_ended ON walks(ended_at);
   CREATE INDEX IF NOT EXISTS chat_t ON chat(t);
   CREATE INDEX IF NOT EXISTS chat_unread ON chat(mine, read, thread);
   CREATE INDEX IF NOT EXISTS bench_kind_t ON bench(kind, t);
   CREATE INDEX IF NOT EXISTS visits_city_t ON visits(city, t);`,
  // Indexes for retention purge on geocache and bench (eliminates full-table scans).
  `CREATE INDEX IF NOT EXISTS geocache_t ON geocache(t);
   CREATE INDEX IF NOT EXISTS bench_t ON bench(t);`,
  // Chat route / location cards (D93): the attachment as JSON, null for plain text.
  `ALTER TABLE chat ADD COLUMN att TEXT;`,
  // Dead-zone outbox (D106): sealed envelopes that reached nobody, re-sent when the network is back, 48 h max.
  `CREATE TABLE IF NOT EXISTS delay_outbox (id TEXT PRIMARY KEY NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL, bytes BLOB NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL, next_at INTEGER NOT NULL);`,
  // Lifetime totals and earned badges (D144): counters only, folded in by the retention purge. One row.
  `CREATE TABLE IF NOT EXISTS lifetime (id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1), json TEXT NOT NULL);`,
];

let db: SQLite.SQLiteDatabase | null = null;

export async function openDb(): Promise<SQLite.SQLiteDatabase> {
  if (db) return db;
  const d = await SQLite.openDatabaseAsync('crewmap.db');
  await d.execAsync('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  await d.execAsync('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL);');
  const row = await d.getFirstAsync<{ v: number }>('SELECT v FROM schema_version LIMIT 1');
  let v = row?.v ?? 0;
  if (v < MIGRATIONS.length) {
    await d.withTransactionAsync(async () => {
      for (; v < MIGRATIONS.length; v++) await d.execAsync(MIGRATIONS[v]!);
      await d.execAsync('DELETE FROM schema_version;');
      await d.runAsync('INSERT INTO schema_version (v) VALUES (?)', v);
    });
  }
  db = d;
  return d;
}

/** expo-sqlite allows one transaction at a time per connection: serialise every transactional write. */
let txQueue: Promise<unknown> = Promise.resolve();
function tx(fn: () => Promise<void>): Promise<void> {
  const run = txQueue.then(() => the().withTransactionAsync(fn));
  txQueue = run.catch(() => undefined);
  return run;
}

export const withTx = tx;

function the(): SQLite.SQLiteDatabase {
  if (!db) throw new Error('db not open');
  return db;
}

// --- kv -------------------------------------------------------------------------------------------------------------

export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const r = await the().getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
  if (!r) return fallback;
  try {
    return JSON.parse(r.value) as T;
  } catch (e) {
    if (__DEV__) console.warn(`kvGet corrupt JSON for "${key}"`, e);
    return fallback;
  }
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await the().runAsync('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', key, JSON.stringify(value));
}

// --- dead-zone outbox (D106) ----------------------------------------------------------------------------------------

export interface DelayRow {
  id: string;
  target: string;
  kind: string;
  bytes: Uint8Array;
  createdAt: number;
  attempts: number;
  nextAt: number;
}

export async function delayRows(): Promise<DelayRow[]> {
  const rows = await the().getAllAsync<{ id: string; target: string; kind: string; bytes: Uint8Array; created_at: number; attempts: number; next_at: number }>(
    'SELECT id, target, kind, bytes, created_at, attempts, next_at FROM delay_outbox',
  );
  return rows.map((r) => ({ id: r.id, target: r.target, kind: r.kind, bytes: new Uint8Array(r.bytes), createdAt: r.created_at, attempts: r.attempts, nextAt: r.next_at }));
}

export async function putDelayRow(r: DelayRow): Promise<void> {
  await the().runAsync(
    'INSERT OR REPLACE INTO delay_outbox (id, target, kind, bytes, created_at, attempts, next_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    r.id, r.target, r.kind, r.bytes, r.createdAt, r.attempts, r.nextAt,
  );
}

export async function deleteDelayRow(id: string): Promise<void> {
  await the().runAsync('DELETE FROM delay_outbox WHERE id = ?', id);
}

// --- circle log -----------------------------------------------------------------------------------------------------

export async function loadCircleOps(circleId: string): Promise<CircleOp[]> {
  const rows = await the().getAllAsync<{ json: string }>('SELECT json FROM circle_ops WHERE circle_id = ? ORDER BY seq', circleId);
  return rows.map((r) => JSON.parse(r.json) as CircleOp);
}

export async function saveCircleOps(circleId: string, ops: CircleOp[]): Promise<void> {
  await tx(async () => {
    await the().runAsync('DELETE FROM circle_ops WHERE circle_id = ?', circleId);
    for (const op of ops) await the().runAsync('INSERT INTO circle_ops (circle_id, seq, json) VALUES (?, ?, ?)', circleId, op.seq, JSON.stringify(op));
  });
}

/** Leaving a crew: drop its log and its doc from this phone. */
export async function deleteCircleData(circleId: string): Promise<void> {
  await tx(async () => {
    await the().runAsync('DELETE FROM circle_ops WHERE circle_id = ?', circleId);
    await the().runAsync('DELETE FROM ydoc WHERE circle_id = ?', circleId);
  });
}

// --- Y.Doc persistence ----------------------------------------------------------------------------------------------

export const ydocStore = (circleId: string) => ({
  load: async (): Promise<Uint8Array | null> => {
    const rows = await the().getAllAsync<{ kind: string; data: Uint8Array }>('SELECT kind, data FROM ydoc WHERE circle_id = ? ORDER BY id', circleId);
    if (rows.length === 0) return null;
    const { mergeUpdates } = await import('yjs');
    const merged = mergeUpdates(rows.map((r) => r.data));
    // The per-session compaction counter resets on every launch, so a doc edited a little each session never
    // compacts and startup replays hundreds of rows; fold them into one state row here.
    if (rows.length > 40) {
      await tx(async () => {
        await the().runAsync('DELETE FROM ydoc WHERE circle_id = ?', circleId);
        await the().runAsync('INSERT INTO ydoc (circle_id, kind, data) VALUES (?, ?, ?)', circleId, 'state', merged);
      });
    }
    return merged;
  },
  append: async (u: Uint8Array) => {
    await the().runAsync('INSERT INTO ydoc (circle_id, kind, data) VALUES (?, ?, ?)', circleId, 'update', u);
  },
  compact: async (state: Uint8Array) => {
    await tx(async () => {
      await the().runAsync('DELETE FROM ydoc WHERE circle_id = ?', circleId);
      await the().runAsync('INSERT INTO ydoc (circle_id, kind, data) VALUES (?, ?, ?)', circleId, 'state', state);
    });
  },
});

// --- trips / walks / visits / history ------------------------------------------------------------------------------

export async function saveTrip(t: Trip): Promise<void> {
  await the().runAsync(
    `INSERT OR REPLACE INTO trips (id, started_at, ended_at, distance_m, duration_s, top_kph, avg_kph, score, passenger, events, points, poly)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    t.id, t.startedAt, t.endedAt, t.distanceM, t.durationS, t.topSpeedKph, t.avgSpeedKph, t.score, t.passenger ? 1 : 0,
    JSON.stringify(t.events), JSON.stringify(compactPoints(t.points)), encodePolyline(simplifyToCount(t.points), 5),
  );
}

export async function loadTrip(id: string): Promise<Trip | null> {
  const r = await the().getFirstAsync<{
    id: string; started_at: number; ended_at: number; distance_m: number; duration_s: number; top_kph: number;
    avg_kph: number; score: number | null; passenger: number; events: string; points: string;
  }>('SELECT * FROM trips WHERE id = ?', id);
  if (!r) return null;
  return {
    id: r.id, startedAt: r.started_at, endedAt: r.ended_at, distanceM: r.distance_m, durationS: r.duration_s,
    topSpeedKph: r.top_kph, avgSpeedKph: r.avg_kph, score: r.score, passenger: r.passenger === 1,
    events: JSON.parse(r.events), points: JSON.parse(r.points),
  };
}

/** Batch load full trips started at or after `since` (eliminates N+1 loads in memories rebuild). */
export async function loadTripsSince(since: number): Promise<Trip[]> {
  const rows = await the().getAllAsync<{
    id: string; started_at: number; ended_at: number; distance_m: number; duration_s: number; top_kph: number;
    avg_kph: number; score: number | null; passenger: number; events: string; points: string;
  }>('SELECT * FROM trips WHERE started_at >= ? ORDER BY started_at DESC', since);
  return rows.map((r) => ({
    id: r.id, startedAt: r.started_at, endedAt: r.ended_at, distanceM: r.distance_m, durationS: r.duration_s,
    topSpeedKph: r.top_kph, avgSpeedKph: r.avg_kph, score: r.score, passenger: r.passenger === 1,
    events: JSON.parse(r.events), points: JSON.parse(r.points),
  }));
}

export async function tripSummaries(since = 0): Promise<TripSummary[]> {
  const rows = await the().getAllAsync<{
    id: string; started_at: number; ended_at: number; distance_m: number; duration_s: number; top_kph: number;
    avg_kph: number; score: number | null; passenger: number; events: string;
  }>('SELECT id, started_at, ended_at, distance_m, duration_s, top_kph, avg_kph, score, passenger, events FROM trips WHERE started_at >= ? ORDER BY started_at DESC', since);
  return rows.map((r) => {
    const counts: TripSummary['events'] = {};
    for (const e of JSON.parse(r.events) as { kind: keyof TripSummary['events'] }[]) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    return {
      id: r.id, startedAt: r.started_at, endedAt: r.ended_at, distanceM: r.distance_m, durationS: r.duration_s,
      topSpeedKph: r.top_kph, avgSpeedKph: r.avg_kph, score: r.score, passenger: r.passenger === 1, events: counts,
    };
  });
}

export type TripListItem = TripSummary & { thumb: LatLng[] };

export interface TripQuery {
  /** SQL filter over trips (tripWhere). */
  where?: { sql: string; args: number[] };
  limit?: number;
  offset?: number;
}

/** Count and distance of every trip matching `where` (the list itself is paged). */
export async function tripTotals(where: { sql: string; args: number[] }): Promise<{ count: number; distanceM: number }> {
  const r = await the().getFirstAsync<{ n: number; d: number | null }>(`SELECT COUNT(*) AS n, SUM(distance_m) AS d FROM trips WHERE ${where.sql}`, ...where.args);
  return { count: r?.n ?? 0, distanceM: r?.d ?? 0 };
}

/** Summaries plus the stored thumbnail polyline in one query; never reads the full points column. */
export async function tripList(q: TripQuery = {}): Promise<TripListItem[]> {
  const rows = await the().getAllAsync<{
    id: string; started_at: number; ended_at: number; distance_m: number; duration_s: number; top_kph: number;
    avg_kph: number; score: number | null; passenger: number; events: string; poly: string | null;
  }>(
    `SELECT id, started_at, ended_at, distance_m, duration_s, top_kph, avg_kph, score, passenger, events, poly FROM trips${q.where ? ` WHERE ${q.where.sql}` : ''} ORDER BY started_at DESC${q.limit ? ' LIMIT ? OFFSET ?' : ''}`,
    ...(q.where?.args ?? []),
    ...(q.limit ? [q.limit, q.offset ?? 0] : []),
  );
  return rows.map((r) => {
    const counts: TripSummary['events'] = {};
    for (const e of JSON.parse(r.events) as { kind: keyof TripSummary['events'] }[]) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    return {
      id: r.id, startedAt: r.started_at, endedAt: r.ended_at, distanceM: r.distance_m, durationS: r.duration_s,
      topSpeedKph: r.top_kph, avgSpeedKph: r.avg_kph, score: r.score, passenger: r.passenger === 1, events: counts,
      thumb: r.poly ? decodePolyline(r.poly, 5) : [],
    };
  });
}

let backfilling: Promise<number> | null = null;
/** One-time lazy backfill of thumbnails for trips saved before the poly column; one row at a time to stay light. */
export function backfillTripPolys(): Promise<number> {
  backfilling ??= (async () => {
    let n = 0;
    const ids = await the().getAllAsync<{ id: string }>('SELECT id FROM trips WHERE poly IS NULL');
    for (const { id } of ids) {
      const r = await the().getFirstAsync<{ points: string }>('SELECT points FROM trips WHERE id = ?', id);
      const pts = r ? (JSON.parse(r.points) as LatLng[]) : [];
      await the().runAsync('UPDATE trips SET poly = ? WHERE id = ?', encodePolyline(simplifyToCount(pts), 5), id);
      n++;
      await new Promise((res) => setTimeout(res, 0));
    }
    return n;
  })().finally(() => {
    backfilling = null;
  });
  return backfilling;
}

interface TraceRow {
  trip_id: string;
  ended_at: number;
  distance_m: number;
  poly: string;
}
export interface DeletedTrip {
  trip: Trip;
  trace: TraceRow | null;
}

/** Removes the trip and its learned route trace; the result restores both via restoreTrip. */
export async function deleteTrip(id: string): Promise<DeletedTrip | null> {
  const trip = await loadTrip(id);
  if (!trip) return null;
  const trace = await the().getFirstAsync<TraceRow>('SELECT * FROM route_traces WHERE trip_id = ?', id);
  await tx(async () => {
    await the().runAsync('DELETE FROM trips WHERE id = ?', id);
    await the().runAsync('DELETE FROM route_traces WHERE trip_id = ?', id);
  });
  return { trip, trace: trace ?? null };
}

export async function restoreTrip(d: DeletedTrip): Promise<void> {
  await saveTrip(d.trip);
  if (d.trace) await the().runAsync('INSERT OR REPLACE INTO route_traces (trip_id, ended_at, distance_m, poly) VALUES (?, ?, ?, ?)', d.trace.trip_id, d.trace.ended_at, d.trace.distance_m, d.trace.poly);
}

export async function setPassenger(id: string, passenger: boolean, score: number | null): Promise<void> {
  await the().runAsync('UPDATE trips SET passenger = ?, score = ? WHERE id = ?', passenger ? 1 : 0, score, id);
}

export async function saveWalk(w: WalkSummary): Promise<void> {
  await the().runAsync('INSERT OR REPLACE INTO walks (started_at, ended_at, distance_m, kind) VALUES (?, ?, ?, ?)', w.startedAt, w.endedAt, w.distanceM, w.kind);
}

export async function walks(): Promise<WalkSummary[]> {
  const rows = await the().getAllAsync<{ started_at: number; ended_at: number; distance_m: number; kind: 'walk' | 'run' }>('SELECT * FROM walks');
  return rows.map((r) => ({ startedAt: r.started_at, endedAt: r.ended_at, distanceM: r.distance_m, kind: r.kind }));
}

export async function saveVisit(v: Visit & { lat: number; lng: number }): Promise<void> {
  await the().runAsync('INSERT INTO visits (t, place_key, city, lat, lng) VALUES (?, ?, ?, ?, ?)', v.t, v.placeKey, v.city, v.lat, v.lng);
}

export async function visits(): Promise<Visit[]> {
  const rows = await the().getAllAsync<{ t: number; place_key: string; city: string | null }>('SELECT t, place_key, city FROM visits');
  return rows.map((r) => ({ t: r.t, placeKey: r.place_key, city: r.city }));
}

// --- lifetime totals (D144) -----------------------------------------------------------------------------------------

export async function lifetime(): Promise<Lifetime> {
  const r = await the().getFirstAsync<{ json: string }>('SELECT json FROM lifetime WHERE id = 1');
  if (!r) return parseLifetime(null);
  try {
    return parseLifetime(JSON.parse(r.json));
  } catch {
    return parseLifetime(null);
  }
}

export async function putLifetime(l: Lifetime): Promise<void> {
  await the().runAsync('INSERT OR REPLACE INTO lifetime (id, json) VALUES (1, ?)', JSON.stringify(l));
}

/**
 * Before the purge deletes trips, walks or visits: record the badges earned so far, then add the trips and walks
 * about to go to the lifetime counters. Runs inside the purge transaction, so counters and deletes land together.
 */
async function foldBeforePurge(cutoff: number, now: number, tzOffsetMin: number): Promise<void> {
  const r = await the().getFirstAsync<{ n: number }>(
    'SELECT (SELECT COUNT(*) FROM trips WHERE ended_at < ?) + (SELECT COUNT(*) FROM walks WHERE ended_at < ?) + (SELECT COUNT(*) FROM visits WHERE t < ?) AS n',
    cutoff, cutoff, cutoff,
  );
  if (!r || r.n === 0) return;
  const input = { trips: await tripSummaries(), walks: await walks(), visits: await visits(), lifetime: await lifetime() };
  let life = recordBadges(input.lifetime, computeStats(input, 'all', now, tzOffsetMin).badges, now);
  life = foldLifetime(life, input.trips.filter((t) => t.endedAt < cutoff), input.walks.filter((w) => w.endedAt < cutoff), cutoff);
  await putLifetime(life);
}

/**
 * Cache rows of `kv` to drop. Wiki answers carry their own time and `routeFull:<od>:<period>[:exclusions]` is a bare
 * time. `routeVias:<od>[:exclusions]` has none: it is only written within a week of a `routeFull` of the same trip, so
 * it goes with the last of them.
 */
export function staleKvKeys(rows: readonly { key: string; value: string }[], cutoff: number): string[] {
  const od = (key: string): string => {
    const [kind, trip, ...rest] = key.split(':');
    return [trip, ...(kind === 'routeFull' ? rest.slice(1) : rest)].join(':');
  };
  const out: string[] = [];
  const live = new Set<string>();
  for (const r of rows) {
    if (r.key.startsWith('routeVias:')) continue;
    let ts: unknown = null;
    try {
      const v = JSON.parse(r.value) as { t?: unknown; at?: unknown; savedAt?: unknown } | number | null;
      ts = typeof v === 'number' ? v : (v?.t ?? v?.at ?? v?.savedAt);
    } catch {
      // leave unparseable entries untouched
    }
    if (typeof ts === 'number' && ts < cutoff) out.push(r.key);
    else if (r.key.startsWith('routeFull:')) live.add(od(r.key));
  }
  for (const r of rows) if (r.key.startsWith('routeVias:') && !live.has(od(r.key))) out.push(r.key);
  return out;
}

/** Per-crew kv rows: last positions of its members, sync stamp, invites and join codes. */
const CREW_KV = ['presenceCache:', 'lastOnline:', 'invites:', 'joinCodes:'];

/** Forget one crew's rows, by its own keys only: other crews may be saving their log at this moment. */
export async function deleteCrewKv(circleId: string): Promise<void> {
  await the().runAsync('DELETE FROM kv WHERE key IN (?, ?, ?, ?)', ...CREW_KV.map((p) => p + circleId));
}

/**
 * The same rows of every crew no longer on this phone. Only inside a transaction: `saveCircleOps` empties a crew's
 * log before writing it again, and a crew caught in between would look gone.
 */
async function dropOrphanCrewKv(): Promise<number> {
  let n = 0;
  for (const prefix of CREW_KV) {
    const hi = `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`;
    n += (
      await the().runAsync(
        "DELETE FROM kv WHERE key >= ? AND key < ? AND key <> 'lastOnline:mailbox' AND substr(key, ?) NOT IN (SELECT circle_id FROM circle_ops)",
        prefix, hi, prefix.length + 1,
      )
    ).changes;
  }
  return n;
}

/**
 * Give space back to the phone only when it is worth rewriting the file: 4 MB free and a quarter of the database.
 * VACUUM builds the new file in memory (expo-sqlite is compiled with SQLITE_TEMP_STORE=2 on both systems, and Android
 * has no temp folder SQLite could use instead), so a database with much more than this in it is left as it is.
 */
const COMPACT = { minFreeBytes: 4 * 1024 * 1024, minFreeShare: 0.25, maxLiveBytes: 48 * 1024 * 1024 };

/**
 * SQLite reuses the pages a purge frees but never shrinks its file. Rewrites it when much is free (a shorter
 * retention, a deleted year of drives). Queued behind transactions; a busy or full disk just skips it.
 */
export async function compactDb(maxLiveBytes = COMPACT.maxLiveBytes): Promise<boolean> {
  const run = txQueue.then(async () => {
    const pragma = async (name: string) => Object.values((await the().getFirstAsync<Record<string, number>>(`PRAGMA ${name}`)) ?? {})[0] ?? 0;
    const [free, total, size] = [await pragma('freelist_count'), await pragma('page_count'), await pragma('page_size')];
    if (free * size < COMPACT.minFreeBytes || free < total * COMPACT.minFreeShare || (total - free) * size > maxLiveBytes) return false;
    await the().execAsync('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
    return true;
  });
  const safe = run.catch(() => false);
  txQueue = safe;
  return safe;
}

/**
 * Retention purge (X2): drop raw history, trips, walks, visits, geocache & bench older than retention in one
 * transaction. Totals and earned badges are folded into `lifetime` first (D144); the raw rows still go.
 */
export async function purgeOlderThan(days: number, now: number, tzOffsetMin = -new Date(now).getTimezoneOffset()): Promise<{ history: number; trips: number }> {
  const cutoff = now - days * 86_400_000;
  const geoCutoff = now - Math.min(days, 90) * 86_400_000;
  const benchCutoff = now - 7 * 86_400_000;
  let history = 0;
  let trips = 0;
  let totalDeleted = 0;
  await tx(async () => {
    await foldBeforePurge(cutoff, now, tzOffsetMin);
    history = (await the().runAsync('DELETE FROM history WHERE t < ?', cutoff)).changes;
    trips = (await the().runAsync('DELETE FROM trips WHERE ended_at < ?', cutoff)).changes;
    const walks = (await the().runAsync('DELETE FROM walks WHERE ended_at < ?', cutoff)).changes;
    const traces = (await the().runAsync('DELETE FROM route_traces WHERE ended_at < ?', cutoff)).changes;
    const visits = (await the().runAsync('DELETE FROM visits WHERE t < ?', cutoff)).changes;
    const chat = (await the().runAsync('DELETE FROM chat WHERE t < ?', cutoff)).changes;
    const mTracks = (await the().runAsync('DELETE FROM mem_tracks WHERE t < ?', cutoff)).changes;
    const mEvents = (await the().runAsync('DELETE FROM mem_events WHERE t < ?', cutoff)).changes;
    const geo = (await the().runAsync('DELETE FROM geocache WHERE t < ?', geoCutoff)).changes;
    const bench = (await the().runAsync('DELETE FROM bench WHERE t < ?', benchCutoff)).changes;
    // Indexed range scans prune stale wiki.*, routeVias:*, and routeFull:* KV cache entries (> 30 d) without full-table LIKE scans.
    const kvRows = await the().getAllAsync<{ key: string; value: string }>(
      "SELECT key, value FROM kv WHERE (key >= 'wiki.' AND key < 'wiki/') OR (key >= 'routeVias:' AND key < 'routeVias;') OR (key >= 'routeFull:' AND key < 'routeFull;')",
    );
    let kvPruned = 0;
    for (const key of staleKvKeys(kvRows, now - 30 * 86_400_000)) kvPruned += (await the().runAsync('DELETE FROM kv WHERE key = ?', key)).changes;
    kvPruned += await dropOrphanCrewKv();
    totalDeleted = history + trips + walks + traces + visits + chat + mTracks + mEvents + geo + bench + kvPruned;
  });
  if (totalDeleted > 0) {
    await the().execAsync('PRAGMA wal_checkpoint(TRUNCATE);').catch(() => undefined);
  }
  return { history, trips };
}

// --- learned routes (simplified driver-trip polylines; never sent to peers) -----------------------------------------

export async function saveRouteTrace(r: RouteTrace): Promise<void> {
  await the().runAsync('INSERT OR REPLACE INTO route_traces (trip_id, ended_at, distance_m, poly) VALUES (?, ?, ?, ?)', r.tripId, r.endedAt, r.distanceM, encodePolyline(r.line, 5));
}

export async function deleteRouteTrace(tripId: string): Promise<void> {
  await the().runAsync('DELETE FROM route_traces WHERE trip_id = ?', tripId);
}

export async function routeTraces(): Promise<TimedTrace[]> {
  // Start time from the trip row (habit drives for ETA truth, D60); a trace whose trip row is gone has none.
  const rows = await the().getAllAsync<{ trip_id: string; ended_at: number; distance_m: number; poly: string; started_at: number | null }>(
    'SELECT rt.trip_id, rt.ended_at, rt.distance_m, rt.poly, t.started_at FROM route_traces rt LEFT JOIN trips t ON t.id = rt.trip_id',
  );
  return rows.map((r) => ({
    tripId: r.trip_id,
    endedAt: r.ended_at,
    distanceM: r.distance_m,
    line: decodePolyline(r.poly, 5),
    ...(typeof r.started_at === 'number' ? { startedAt: r.started_at } : {}),
  }));
}

// --- places -----------------------------------------------------------------------------------------------------------

export async function savePlace(p: Place): Promise<void> {
  await the().runAsync('INSERT OR REPLACE INTO places (id, json) VALUES (?, ?)', p.id, JSON.stringify(p));
}

export async function deletePlace(id: string): Promise<void> {
  await the().runAsync('DELETE FROM places WHERE id = ?', id);
}

export async function myPlaces(): Promise<Place[]> {
  const rows = await the().getAllAsync<{ json: string }>('SELECT json FROM places');
  return rows.map((r) => JSON.parse(r.json) as Place);
}

// --- chat (local history only; never sent to peers) ----------------------------------------------------------------

type ChatRow = { id: string; thread: string; from_id: string; to_id: string | null; text: string; t: number; mine: number; status: string; read: number; att: string | null };

const chatAtt = (s: string | null) => {
  if (!s) return {};
  try {
    const att = parseAttachment(JSON.parse(s));
    return att ? { att } : {};
  } catch {
    return {};
  }
};

export const chatDb: ChatPersistence = {
  put: async (m: StoredChat) => {
    await the().runAsync(
      'INSERT OR IGNORE INTO chat (id, thread, from_id, to_id, text, t, mine, status, read, att) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      m.id, m.thread, m.from, m.to, m.text, m.t, m.mine ? 1 : 0, m.status, m.read ? 1 : 0, m.att ? JSON.stringify(m.att) : null,
    );
  },
  has: async (id: string) => {
    const r = await the().getFirstAsync<{ n: number }>('SELECT 1 AS n FROM chat WHERE id = ? LIMIT 1', id);
    return r !== null;
  },
  setStatus: async (id: string, status: ChatStatus) => {
    await the().runAsync('UPDATE chat SET status = ? WHERE id = ?', status, id);
  },
  markRead: async (thread: string) => {
    await the().runAsync('UPDATE chat SET read = 1 WHERE thread = ? AND read = 0', thread);
  },
  // A negative LIMIT is no limit: nothing in the app pages back yet. `rid` because a subquery has no rowid of its own.
  thread: async (thread: string, limit = -1, beforeT?: number) => {
    const rows =
      beforeT !== undefined
        ? await the().getAllAsync<ChatRow>(
            'SELECT * FROM (SELECT *, rowid AS rid FROM chat WHERE thread = ? AND t < ? ORDER BY t DESC, rowid DESC LIMIT ?) ORDER BY t, rid',
            thread, beforeT, limit,
          )
        : await the().getAllAsync<ChatRow>(
            'SELECT * FROM (SELECT *, rowid AS rid FROM chat WHERE thread = ? ORDER BY t DESC, rowid DESC LIMIT ?) ORDER BY t, rid',
            thread, limit,
          );
    return rows.map((r) => ({ id: r.id, thread: r.thread, from: r.from_id, to: r.to_id, text: r.text, t: r.t, mine: r.mine === 1, status: r.status as ChatStatus, read: r.read === 1, ...chatAtt(r.att) }));
  },
  unread: async () => {
    const rows = await the().getAllAsync<{ thread: string; n: number }>('SELECT thread, COUNT(*) AS n FROM chat WHERE mine = 0 AND read = 0 GROUP BY thread');
    return Object.fromEntries(rows.map((r) => [r.thread, r.n]));
  },
  purgeBefore: async (t: number) => (await the().runAsync('DELETE FROM chat WHERE t < ?', t)).changes,
  deleteThread: async (thread: string) => {
    await the().runAsync('DELETE FROM chat WHERE thread = ?', thread);
  },
};

// --- caches ---------------------------------------------------------------------------------------------------------

export async function geocacheGet(key: string): Promise<string | null | undefined> {
  const r = await the().getFirstAsync<{ city: string | null }>('SELECT city FROM geocache WHERE key = ?', key);
  return r ? r.city : undefined;
}

export async function geocachePut(key: string, city: string | null, t: number): Promise<void> {
  await the().runAsync('INSERT OR REPLACE INTO geocache (key, city, t) VALUES (?, ?, ?)', key, city, t);
}

export async function benchAppend(kind: string, t: number, json: unknown): Promise<void> {
  await the().runAsync('INSERT INTO bench (t, kind, json) VALUES (?, ?, ?)', t, kind, JSON.stringify(json));
}

/** Account + data deletion (X2): wipe every table. Keys are removed separately from secure storage. */
export async function wipeAll(): Promise<void> {
  const tables = ['kv', 'circle_ops', 'ydoc', 'trips', 'walks', 'visits', 'history', 'places', 'outbox', 'hazards', 'geocache', 'bench', 'route_traces', 'chat', 'mem_tracks', 'mem_events', 'memories', 'delay_outbox', 'lifetime'];
  const run = txQueue.then(async () => {
    const d = the();
    await d.withTransactionAsync(async () => {
      for (const t of tables) await d.execAsync(`DELETE FROM ${t};`);
    });
    await d.execAsync('VACUUM;');
  });
  txQueue = run.catch(() => undefined);
  await run;
}
