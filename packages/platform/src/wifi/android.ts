import { ssidHash } from '@crewmap/p2p';
import type { WifiService } from '../contracts';
import { native } from '../native';
import { nativeCaps } from '../nativeCaps';

/**
 * D105 Wi-Fi place match (D108): Kotlin `WifiName` reads the connected network name with the location permission the
 * app already holds (Android 12+: a one-shot NetworkCallback with FLAG_INCLUDE_LOCATION_INFO); it is hashed here at
 * once with the caller's per-device salt and dropped. Older binaries report unavailable, so D105 skips the Wi-Fi path.
 */
export const androidWifi: WifiService = {
  available: () => Promise.resolve(nativeCaps(native).wifiName),
  currentSsidHash: async (salt) => {
    if (!nativeCaps(native).wifiName) return null;
    const name = await native.wifiSsid!().catch(() => null);
    return name ? ssidHash(name, salt) : null;
  },
};
