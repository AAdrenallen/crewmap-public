/**
 * D137 reinstall handling: a phone that comes back with a fresh identity (see identityBinding) joins as a new member,
 * and its old entry stays in the log. Every build rejects re-adding a removed id, and a name is not proof of identity,
 * so nothing is replaced automatically: the older of two same-name members is flagged as a likely old device and
 * the owner/admin removes it with one confirmed tap (Edit crew).
 */
export function staleDuplicates(members: readonly { deviceId: string; name: string; joinedAt: number }[]): Set<string> {
  const byName = new Map<string, { deviceId: string; joinedAt: number }[]>();
  for (const m of members) {
    const k = m.name.trim().toLocaleLowerCase();
    if (!k) continue;
    byName.set(k, [...(byName.get(k) ?? []), m]);
  }
  const out = new Set<string>();
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const newest = group.reduce((a, b) => (b.joinedAt > a.joinedAt ? b : a));
    for (const m of group) if (m !== newest) out.add(m.deviceId);
  }
  return out;
}
