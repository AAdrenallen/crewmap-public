import { create } from 'zustand';
import type { Fix } from '@crewmap/platform';
import { COPILOT, type CopilotSync } from '@crewmap/shared/companions';

/**
 * Same-car co-pilot state (D107), dependency-free so tracking, nav, hazards and the API budget can ask "am I a
 * passenger?" without importing the Copilot service (no import cycle).
 */
export interface CopilotState {
  role: 'passenger' | 'driver' | null;
  peer: string | null;
  peerName: string;
  sid: string | null;
  /** Passenger: the driver's latest sync and when it arrived (my clock). */
  sync: CopilotSync | null;
  syncAt: number;
  /** "Riding with <name>?" offer. */
  prompt: { id: string; name: string; at: number } | null;
  /** Transient one-line banner (paired, ended, a flagged spot on the driver's phone). */
  notice: { text: string; at: number } | null;
  /** Driver: a stop the passenger suggested (one-tap handoff). */
  stop: { lat: number; lng: number; name: string; from: string; at: number } | null;
}

export const useCopilot = create<CopilotState>(() => ({ role: null, peer: null, peerName: '', sid: null, sync: null, syncAt: 0, prompt: null, notice: null, stop: null }));

export const isCopilotPassenger = (): boolean => useCopilot.getState().role === 'passenger';

/** A fix borrowed from the driver: map, presence and companions use it; my own pipeline never sees it. */
export type PiggybackFix = Fix & { estimated: true; piggyback: string };

export const isPiggyback = (f: Fix): f is PiggybackFix => !!(f as Partial<PiggybackFix>).piggyback;

/** The driver's fresh position as a fix while I am a passenger, else null. */
export function piggybackFix(now: number): PiggybackFix | null {
  const s = useCopilot.getState();
  if (s.role !== 'passenger' || !s.sync || !s.peer || now - s.syncAt > COPILOT.silenceMs) return null;
  const y = s.sync;
  return { t: y.t, lat: y.lat, lng: y.lng, speed: y.spd, heading: y.brg, accuracy: 10, altitude: null, estimated: true, piggyback: s.peer };
}

/** Presence source (D107): the driver's position while I ride as a passenger, else my own fix. */
export const presenceFix = (f: Fix): Fix => piggybackFix(Date.now()) ?? f;
