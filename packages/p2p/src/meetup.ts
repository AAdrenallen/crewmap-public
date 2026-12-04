import { coarsen } from '@crewmap/shared/geo';
import { parseMeetOp, type MeetOp } from '@crewmap/shared/meetup';
import type { DeviceIdentity } from './crypto/identity';
import { openJson } from './companions';
import { SHARE_CELL_M, type SharingPolicy } from './sharing';

/**
 * Fair meeting point on the wire (D86): kind 'meetup', box-sealed to one recipient (a companion kind, sent with
 * `companionSend`), so other crew members who see the relay event cannot read it. Ops: invite / join / decline /
 * cancel / place (`shared/meetup/session.ts`). Older builds ignore the kind; the organizer only invites crewmates
 * whose presence advertises the `meetup` capability (unknown = tried).
 */

/**
 * The join answer for an invite, at the precision my sharing policy toward the organizer allows: exact as is,
 * approximate / city snapped to the same grid presence uses (SHARE_CELL_M), hidden = null (nothing is sent; the
 * person cannot join without changing what this friend sees).
 */
export function meetupJoin(id: string, fix: { lat: number; lng: number; acc: number; t: number }, pol: Pick<SharingPolicy, 'location'>): Extract<MeetOp, { op: 'join' }> | null {
  if (pol.location === 'hidden') return null;
  if (pol.location === 'exact') return { v: 1, op: 'join', id, t: fix.t, lat: fix.lat, lng: fix.lng, acc: Math.max(0, fix.acc), prec: 'p' };
  const cell = SHARE_CELL_M[pol.location];
  const c = coarsen(fix, cell);
  // Round the time to the minute too: a coarse position should not carry a precise timestamp.
  return { v: 1, op: 'join', id, t: Math.floor(fix.t / 60_000) * 60_000, lat: c.lat, lng: c.lng, acc: Math.max(fix.acc, cell / 2), prec: pol.location === 'city' ? 'c' : 'a' };
}

/** Decrypts and validates; null if not for me or malformed. */
export function openMeetup(me: DeviceIdentity, payload: Uint8Array): MeetOp | null {
  return parseMeetOp(openJson(me, payload));
}
