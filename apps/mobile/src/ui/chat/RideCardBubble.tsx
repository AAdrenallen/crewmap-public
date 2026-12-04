import { View } from 'react-native';
import Svg, { Polyline } from 'react-native-svg';
import { decodeRideCard } from '@crewmap/shared/driving';
import { lang, t } from '@crewmap/shared/i18n';
import { formatKm, formatSpeed } from '@crewmap/shared/units';
import { Text } from 'react-native';
import { font, type } from '../theme';

const W = 200;
const H = 80;

/** Client-drawn route thumbnail: equirectangular fit of the (already trimmed) polyline, no tiles, no upload. */
function thumb(points: { lat: number; lng: number }[]): string {
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const kx = Math.cos((lat0 * Math.PI) / 180);
  const xs = points.map((p) => p.lng * kx);
  const ys = points.map((p) => -p.lat);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const s = Math.min((W - 8) / (Math.max(...xs) - minX || 1), (H - 8) / (Math.max(...ys) - minY || 1));
  return points.map((_, i) => `${(4 + (xs[i]! - minX) * s).toFixed(1)},${(4 + (ys[i]! - minY) * s).toFixed(1)}`).join(' ');
}

/** The ride summary card message (D88); null when the text is not one. */
export function RideCardBubble({ text, color, soft }: { text: string; color: string; soft: string }) {
  const c = decodeRideCard(text);
  if (!c) return null;
  const l = lang();
  const stats = [
    c.km !== undefined ? formatKm(c.km, l) : null,
    c.min !== undefined ? `${c.min} min` : null,
    c.avgKph !== undefined ? `Ø ${formatSpeed(c.avgKph, l)}` : null,
    c.maxKph !== undefined ? `↑ ${formatSpeed(c.maxKph, l)}` : null,
    c.score !== undefined ? `${c.score}/100` : null,
    c.brakes !== undefined ? `${c.brakes} ⚠` : null,
  ].filter((x): x is string => !!x);
  return (
    <View testID="ride-card" style={{ gap: 4 }}>
      <Text style={[type.caption, font('bold'), { color: soft }]}>{t('rideCard.title')}</Text>
      {c.points.length >= 2 && (
        <Svg width={W} height={H}>
          <Polyline points={thumb(c.points)} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      )}
      <Text style={[type.body, { color }]}>{stats.join(' · ')}</Text>
    </View>
  );
}
