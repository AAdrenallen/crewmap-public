import { crewThread, type RideCardTarget } from '@crewmap/p2p';
import { buildRideCard, encodeRideCard } from '@crewmap/shared/driving';
import type { Trip } from '@crewmap/shared/driving';
import { recordError } from './errorLog';
import { useApp } from './store';

type Send = (thread: string, text: string) => Promise<boolean>;
let send: Send | null = null;
let plan: (() => RideCardTarget[]) | null = null;

/** Engine hands over chat sending and the per-crew / per-friend plan (D88). */
export function registerRideCards(s: Send, p: () => RideCardTarget[]): void {
  send = s;
  plan = p;
}

/** After a saved drive: post a summary card to every target the sharing settings allow, each at that target's location precision. Off by default. */
export async function postRideCards(trip: Trip): Promise<void> {
  // Ghost mode hides me from everyone, so no route or stats go out either.
  if (!send || !plan || useApp.getState().settings.ghost) return;
  try {
    for (const target of plan()) {
      const card = buildRideCard(trip, target.vis);
      if (!card) continue;
      await send(target.kind === 'crew' ? crewThread(target.crewId) : target.friendId, encodeRideCard(card));
    }
  } catch (e) {
    recordError('js', e);
  }
}
