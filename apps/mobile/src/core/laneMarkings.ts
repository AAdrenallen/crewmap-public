import { LANE_WAYS, LaneWaysClient, type HttpGet, type LaneTileRecord } from '@crewmap/hazards';
import { routeLaneMarkings, type ApproachMarkings, type NavRoute } from '@crewmap/shared/navigation';
import { countRequest } from './apiBudget';
import { kvGet, kvSet } from './db';

const KV = 'nav.laneWays';

/** GET with a hard timeout: a hanging Overpass mirror is aborted rather than left open. */
const http: HttpGet = async (url, headers) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), LANE_WAYS.timeoutMs);
  try {
    const res = await fetch(url, { headers: headers ?? {}, signal: ctl.signal });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: async () => JSON.parse(text) as unknown, text: async () => text };
  } finally {
    clearTimeout(timer);
  }
};

let reqCount = 0;
const client = new LaneWaysClient(http, {
  onRequest: () => {
    reqCount++;
    countRequest('overpass');
  },
});
let loaded: Promise<void> | null = null;

function load(): Promise<void> {
  loaded ??= kvGet<Record<string, LaneTileRecord> | null>(KV, null)
    .then((rec) => client.restore(rec, Date.now()))
    .catch(() => undefined);
  return loaded;
}

/**
 * OSM lane markings (`change:lanes`) matched to each lane maneuver of `route` (step index → tags): cached route tiles
 * first, the network for missing ones. Empty when offline or nothing is mapped; never throws.
 */
export async function laneMarkingsFor(route: NavRoute): Promise<Map<number, ApproachMarkings>> {
  try {
    await load();
    const before = reqCount;
    const ways = await client.forRoute(route, Date.now());
    if (reqCount > before) await kvSet(KV, client.snapshot()).catch(() => undefined);
    return routeLaneMarkings(route, ways);
  } catch {
    return new Map();
  }
}
