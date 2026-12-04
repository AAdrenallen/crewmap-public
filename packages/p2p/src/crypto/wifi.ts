import { hex, sodium, utf8 } from './sodium';

/**
 * D105/D108: a Wi-Fi network name as a per-device keyed BLAKE2b tag (16 bytes, hex). The salt never leaves the device,
 * so the tag cannot be matched against a dictionary of network names elsewhere; the raw name is never stored or sent.
 */
export function ssidHash(ssid: string, salt: Uint8Array): string {
  return hex(sodium().crypto_generichash(16, utf8(ssid), salt));
}
