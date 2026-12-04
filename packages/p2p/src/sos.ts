import { parseSos, sosIncludes, type SosMsg, type SosRecipientPrefs } from '@crewmap/shared/safety';
import type { CircleState } from './crypto/circle';
import type { DeviceIdentity } from './crypto/identity';
import { unb64 } from './crypto/sodium';
import { openJson, sealJson } from './companions';

/**
 * SOS on the wire (D73): kind 'sos', box-sealed to each current crewmate and carried inside the crew envelope, so
 * neither a relay nor a removed member (no longer a member, no new epoch key, not a recipient) can read it.
 * An explicit SOS goes to every current crewmate whatever the sharing policy, like a one-time share (D47).
 */

/** Current crewmates over all my crews, deduped, with their box key. Removed members are never in `members`. */
export function sosRecipients(states: readonly CircleState[], selfId: string, prefs?: SosRecipientPrefs): { deviceId: string; boxPk: string }[] {
  const out = new Map<string, string>();
  for (const st of states)
    for (const [id, m] of st.members)
      if (id !== selfId && !st.removed.has(id) && !out.has(id) && sosIncludes(prefs, st.circleId, id)) out.set(id, m.boxPk);
  return [...out].map(([deviceId, boxPk]) => ({ deviceId, boxPk }));
}

export function sealSos(recipientBoxPk: string, msg: SosMsg): Uint8Array {
  return sealJson(unb64(recipientBoxPk), msg);
}

/** Decrypts and validates; null if not for me or malformed. */
export function openSos(me: DeviceIdentity, payload: Uint8Array): SosMsg | null {
  return parseSos(openJson(me, payload));
}

