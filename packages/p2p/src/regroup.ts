import { parseRegroupOp, type RegroupOp } from '@crewmap/shared/regroup';
import type { DeviceIdentity } from './crypto/identity';
import { openJson } from './companions';

/**
 * Regroup gate on the wire (D90): kind 'regroup', box-sealed to one recipient (a companion kind, sent with
 * `companionSend`). A start carries the spot only (a place the starter chose to share, never a live position); here /
 * onway / close go to every member. Older builds ignore the kind; the sender only targets crewmates whose presence
 * advertises the `regroup` capability.
 */
export function openRegroup(me: DeviceIdentity, payload: Uint8Array): RegroupOp | null {
  return parseRegroupOp(openJson(me, payload));
}
