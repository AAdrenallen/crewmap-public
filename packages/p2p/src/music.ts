import { parseMusicOp, type MusicOp } from '@crewmap/shared/music';
import type { DeviceIdentity } from './crypto/identity';
import { openJson } from './companions';

/**
 * Crew music queue on the wire (D92): kind 'music', box-sealed to one recipient (a companion kind, sent with
 * `companionSend`), so crew members who see the relay event cannot read who queued what. The host announces with
 * `open` (no songs, no names) and sends snapshots only to guests who joined. Older builds ignore the kind; the host
 * only announces to crewmates whose presence advertises `musicQueue` (unknown = tried).
 */

/** Decrypts and validates; null if not for me or malformed. */
export function openMusic(me: DeviceIdentity, payload: Uint8Array): MusicOp | null {
  return parseMusicOp(openJson(me, payload));
}
