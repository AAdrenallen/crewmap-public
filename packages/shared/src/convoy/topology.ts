/**
 * Convoy vehicle topology (D110): which crewmates share a car. Built from D107 co-pilot pairings, which the driver
 * announces to the whole convoy (`copilot-join` / `copilot-leave`), so every member holds the same map. Pure.
 */

export interface VehicleGroup {
  driverId: string;
  passengerIds: string[];
  updatedAt: number;
}

/** Car by driver id. */
export type ConvoyTopology = Record<string, VehicleGroup>;

const withoutPassenger = (topo: ConvoyTopology, passengerId: string, now: number): ConvoyTopology => {
  let out: ConvoyTopology | null = null;
  for (const [d, g] of Object.entries(topo)) {
    if (!g.passengerIds.includes(passengerId)) continue;
    out ??= { ...topo };
    const rest = g.passengerIds.filter((p) => p !== passengerId);
    if (rest.length) out[d] = { ...g, passengerIds: rest, updatedAt: now };
    else delete out[d];
  }
  return out ?? topo;
};

/**
 * `passengerId` rides in `driverId`'s car: removed from any prior car first. A driver is never a passenger and a
 * passenger is never a driver (a chain would make "who is driving" ambiguous), so such a request is ignored.
 */
export function attachPassenger(topo: ConvoyTopology, driverId: string, passengerId: string, now: number): ConvoyTopology {
  if (!driverId || !passengerId || driverId === passengerId) return topo;
  if (topo[driverId]?.passengerIds.includes(passengerId)) return topo;
  if (resolveDriverFor(topo, driverId) !== driverId || topo[passengerId]) return topo;
  const out = withoutPassenger(topo, passengerId, now);
  const g = out[driverId];
  return { ...out, [driverId]: { driverId, passengerIds: [...(g?.passengerIds ?? []), passengerId].sort(), updatedAt: now } };
}

export function detachPassenger(topo: ConvoyTopology, passengerId: string, now = 0): ConvoyTopology {
  return withoutPassenger(topo, passengerId, now);
}

/** The driver of the car `deviceId` sits in (itself when it drives or rides solo). */
export function resolveDriverFor(topo: ConvoyTopology, deviceId: string): string {
  for (const g of Object.values(topo)) if (g.passengerIds.includes(deviceId)) return g.driverId;
  return deviceId;
}

/**
 * Who hears a walkie clip from `senderId`: each other car's driver plus every solo member (`playIds`); passengers of
 * a car with a driver only see a toast (`visualOnlyIds`), one speaker per car. The sender's own car gets nothing.
 */
export function audioTargetsForWalkie(topo: ConvoyTopology, senderId: string, convoyMembers: readonly string[]): { playIds: string[]; visualOnlyIds: string[] } {
  const myCar = resolveDriverFor(topo, senderId);
  const playIds: string[] = [];
  const visualOnlyIds: string[] = [];
  for (const id of new Set(convoyMembers)) {
    const car = resolveDriverFor(topo, id);
    if (car === myCar) continue;
    (car === id ? playIds : visualOnlyIds).push(id);
  }
  return { playIds: playIds.sort(), visualOnlyIds: visualOnlyIds.sort() };
}

/** Topology delta on the sealed drive-along kind (D110). `sid` = the drive-along session. */
export type TopologyOp = { v: 1; op: 'copilot-join' | 'copilot-leave'; sid: string; t: number; driver: string; passenger: string };

const idOk = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 128;

export function parseTopologyOp(raw: unknown): TopologyOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || (o.op !== 'copilot-join' && o.op !== 'copilot-leave')) return null;
  if (!idOk(o.sid) || o.sid.length > 64 || typeof o.t !== 'number' || !Number.isFinite(o.t)) return null;
  if (!idOk(o.driver) || !idOk(o.passenger) || o.driver === o.passenger) return null;
  return { v: 1, op: o.op, sid: o.sid, t: o.t, driver: o.driver, passenger: o.passenger };
}

/**
 * Applies a received delta. `lastAt` holds the newest delta time per passenger: a late, older delta (relay order)
 * never undoes a newer one. Only the driver or the passenger it names may send it.
 */
export function applyTopologyOp(
  topo: ConvoyTopology,
  lastAt: Record<string, number>,
  from: string,
  op: TopologyOp,
): { topo: ConvoyTopology; lastAt: Record<string, number> } {
  if (from !== op.driver && from !== op.passenger) return { topo, lastAt };
  if ((lastAt[op.passenger] ?? -Infinity) > op.t) return { topo, lastAt };
  const next = { ...lastAt, [op.passenger]: op.t };
  if (op.op === 'copilot-join') return { topo: attachPassenger(topo, op.driver, op.passenger, op.t), lastAt: next };
  const car = topo[op.driver];
  return { topo: car?.passengerIds.includes(op.passenger) ? detachPassenger(topo, op.passenger, op.t) : topo, lastAt: next };
}
