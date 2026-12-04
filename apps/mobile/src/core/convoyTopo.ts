import { create } from 'zustand';
import { resolveDriverFor, type ConvoyTopology } from '@crewmap/shared/convoy';

/**
 * Convoy vehicle topology (D110): who rides in whose car, the same on every convoy member's phone. Filled by the D107
 * co-pilot (`copilot.ts`: local pairing + `copilot-join` / `copilot-leave` from the convoy). A leaf store so copilot,
 * companions, music and walkie can read it without importing each other.
 */
interface TopoView {
  topo: ConvoyTopology;
  /** Newest delta time per passenger (late relay deltas never undo newer ones). */
  lastAt: Record<string, number>;
}

export const useConvoyTopo = create<TopoView>(() => ({ topo: {}, lastAt: {} }));

/** The driver of the car `deviceId` sits in (itself when it drives or rides solo). */
export const driverOf = (deviceId: string): string => resolveDriverFor(useConvoyTopo.getState().topo, deviceId);

export function resetConvoyTopo(): void {
  const s = useConvoyTopo.getState();
  if (Object.keys(s.topo).length || Object.keys(s.lastAt).length) useConvoyTopo.setState({ topo: {}, lastAt: {} });
}
