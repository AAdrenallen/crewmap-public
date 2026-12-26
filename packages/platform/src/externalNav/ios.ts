import { Linking } from 'react-native';
import { appleMapsUrl, EXTERNAL_NAV, wazeUrl } from '@crewmap/shared/navigation/externalNav';
import type { ExternalNavApp, ExternalNavService } from '../contracts';

const coord = (p: { lat: number; lng: number }) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;

function iosNavUrl(app: ExternalNavApp, dest: { lat: number; lng: number }, via?: { lat: number; lng: number }[]): string {
  if (app === 'waze') return `waze://?ll=${coord(dest)}&navigate=yes`;
  if (app === 'amaps') return appleMapsUrl(dest, via);
  const v = (via ?? []).slice(0, EXTERNAL_NAV.maxWaypoints);
  if (v.length === 0) return `comgooglemaps://?daddr=${coord(dest)}&directionsmode=driving`;
  const wp = encodeURIComponent(v.map(coord).join('|'));
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(coord(dest))}&waypoints=${wp}&travelmode=driving&dir_action=navigate`;
}

export const iosExternalNav: ExternalNavService = {
  available: async () => {
    const [gmaps, waze] = await Promise.all([
      Linking.canOpenURL('comgooglemaps://').catch(() => false),
      Linking.canOpenURL('waze://').catch(() => false),
    ]);
    const out: ExternalNavApp[] = ['amaps'];
    if (gmaps) out.push('gmaps');
    if (waze) out.push('waze');
    return out;
  },
  launch: async (app, dest, via) => {
    try {
      await Linking.openURL(iosNavUrl(app, dest, via));
      return true;
    } catch {
      if (app === 'waze') {
        try {
          await Linking.openURL(wazeUrl(dest));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  },
};
