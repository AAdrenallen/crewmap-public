import { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import Animated, { SlideInUp, SlideOutUp } from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { lang, t } from '@crewmap/shared/i18n';
import type { RoadWarnKind } from '@crewmap/shared/navigation';
import { formatDistance } from '@crewmap/shared/units';
import { roadWarnings, type RoadWarnNotice } from '../../core/roadWarnings';
import { useApp } from '../../core/store';
import { appear } from '../motion';

const SHOW_MS = 6_000;

const GLYPH: Record<RoadWarnKind, string> = {
  // Hump, coin, crossing bars, bend arrow, down arrow
  bump: 'M5 16c2-6 12-6 14 0M4 17h16',
  toll: 'M12 6v12M8 9.5c0-1.5 1.5-2 4-2s4 .8 4 2.2-1.5 1.8-4 2.3-4 .9-4 2.3 1.5 2.2 4 2.2 4-.5 4-2',
  crossing: 'M6 6l12 12M18 6L6 18M4 12h16',
  curve: 'M9 19v-5c0-3 6-2 6-6M12 8h4V4',
  limitDrop: 'M12 5v12M7 12l5 5 5-5',
  // Antlered head
  wildlife: 'M8 4v4l4 3 4-3V4M6 6l2 2M18 6l-2 2M9 11l1 7h4l1-7',
  // Traffic light with a slash
  signalsOut: 'M9 3h6v18H9zM12 7v.01M12 12v.01M12 17v.01M4 4l16 16',
};

/** Road warning while navigating (D83): shown for a few seconds with the spoken warning. */
export function RoadWarnBanner() {
  const hazardAlerts = useApp((s) => s.settings.hazardAlerts);
  const roadWarn = useApp((s) => s.settings.roadWarn);
  const [n, setN] = useState<RoadWarnNotice | null>(null);
  useEffect(() => {
    const l = (x: RoadWarnNotice) => setN(x);
    roadWarnings.listeners.add(l);
    return () => {
      roadWarnings.listeners.delete(l);
    };
  }, []);
  const blocked = !hazardAlerts || (n !== null && roadWarn?.[n.kind] === false);
  useEffect(() => {
    if (blocked) {
      if (n) setN(null);
      return;
    }
    if (!n) return;
    const timer = setTimeout(() => setN(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [n, blocked]);
  if (blocked || !n) return null;
  const label = t('hz.ahead', { type: t(`rwarn.${n.kind}`, { kph: n.speedKph ?? 0 }), dist: formatDistance(n.distanceM, lang()) });
  return (
    <Animated.View entering={appear(SlideInUp.springify().damping(18))} exiting={SlideOutUp.duration(180)} style={styles.card} testID="road-warn" accessibilityRole="alert" accessibilityLabel={label}>
      <Svg width={26} height={26} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={11} fill="#F59E0B" />
        <Path d={GLYPH[n.kind]} stroke="#111624" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </Svg>
      <Text style={styles.title} numberOfLines={2}>
        {label}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(17,22,36,0.96)', borderRadius: 18, paddingVertical: 7, paddingHorizontal: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', maxWidth: 360, shadowColor: '#000', shadowOpacity: 0.28, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  title: { color: '#fff', fontSize: 15, fontWeight: '700', flexShrink: 1 },
});
