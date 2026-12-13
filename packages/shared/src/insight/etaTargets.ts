/** Who I shared my live ETA with, per destination (D132): the next trip there offers the same people in one tap. */
export type EtaTargetMap = Record<string, { ids: string[]; at: number }>;

const MAX_PLACES = 20;

const fmt3 = (n: number): string => {
  const v = Math.round(n * 1000) / 1000;
  return (v === 0 ? 0 : v).toFixed(3);
};

/** Destination key: ~110 m cells, so a drive to the same place from any side matches. */
export function etaDestKey(d: { lat: number; lng: number }): string {
  return `${fmt3(d.lat)},${fmt3(d.lng)}`;
}

/** Remember `id` for this destination; the least recently used places beyond the cap fall off. */
export function rememberEtaTarget(map: EtaTargetMap, dest: { lat: number; lng: number }, id: string, now: number): EtaTargetMap {
  const key = etaDestKey(dest);
  const ids = map[key]?.ids ?? [];
  const next: EtaTargetMap = { ...map };
  // Delete before re-inserting so `key` is always last in insertion order for equal-timestamp tie-breaking.
  delete next[key];
  next[key] = { ids: ids.includes(id) ? ids : [...ids, id], at: now };
  const keys = Object.keys(next);
  const order = new Map(keys.map((k, i) => [k, i]));
  keys.sort((a, b) => next[b]!.at - next[a]!.at || order.get(b)! - order.get(a)!);
  for (const k of keys.slice(MAX_PLACES)) delete next[k];
  return next;
}

/** Forget `id` for this destination (the user stopped sharing there). */
export function forgetEtaTarget(map: EtaTargetMap, dest: { lat: number; lng: number }, id: string): EtaTargetMap {
  const key = etaDestKey(dest);
  const cur = map[key];
  if (!cur) return map;
  const next = { ...map };
  const ids = cur.ids.filter((x) => x !== id);
  if (ids.length) next[key] = { ...cur, ids };
  else delete next[key];
  return next;
}

/** Remembered recipients for this destination who are still allowed right now, in remembered order. */
export function etaTargetsFor(map: EtaTargetMap, dest: { lat: number; lng: number }, allowed: (id: string) => boolean): string[] {
  return (map[etaDestKey(dest)]?.ids ?? []).filter(allowed);
}
