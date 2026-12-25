import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { lang, t } from '@crewmap/shared/i18n';
import { formatDistance } from '@crewmap/shared/units';
import { useApp } from '../../core/store';
import { routeWeather } from '../../core/routeWeather';
import { AirLine, useAirText } from './AirLine';

const temp = (c: number | null) => (c === null ? '' : ` ${c}°`);

/** Small non-blocking weather card while navigating (D95): weather here + worst condition ahead; tap for the strip. */
export function WeatherCorner({ style }: { style?: object }) {
  const on = useApp((s) => s.settings.weatherRoute);
  // Quantize to 500 m steps (weather samples are tens of km apart) to avoid 1 Hz re-renders while navigating.
  const alongM = useApp((s) => Math.floor((s.nav?.progress?.alongM ?? 0) / 500) * 500);
  const [, tick] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    routeWeather.listeners.add(l);
    return () => {
      routeWeather.listeners.delete(l);
    };
  }, []);
  const air = useAirText(open);
  if (!on) return null;
  const v = routeWeather.view(alongM);
  if (!v.here) return null;
  const aheadLabel = v.ahead ? t('wx.in', { type: t(`wx.${v.ahead.sample.kind}`), dist: formatDistance(v.ahead.distanceM, lang()) }) : null;
  return (
    <Pressable onPress={() => setOpen((o) => !o)} style={[styles.card, style]} testID="weather-corner" accessibilityRole="button" accessibilityLabel={[aheadLabel ?? t(`wx.${v.here.kind}`), air?.text].filter(Boolean).join(', ')}>
      <Text style={styles.main} testID="weather-here">
        {t(`wx.${v.here.kind}`)}
        {temp(v.here.tempC)}
      </Text>
      {aheadLabel ? (
        <Text style={[styles.ahead, v.ahead!.sample.severity >= 5 && styles.severe]} testID="weather-ahead" numberOfLines={1}>
          {aheadLabel}
        </Text>
      ) : null}
      <AirLine air={air} open={open} />
      {open ? (
        <View style={styles.strip} testID="weather-strip">
          {v.samples
            .filter((s) => s.alongM >= alongM - 1)
            .map((s) => (
              <View key={s.alongM} style={styles.cell}>
                <Text style={styles.cellKm}>{formatDistance(Math.max(0, s.alongM - alongM), lang())}</Text>
                <Text style={styles.cellKind}>{t(`wx.${s.kind}`)}</Text>
                {s.tempC !== null ? <Text style={styles.cellKm}>{s.tempC}°</Text> : null}
              </View>
            ))}
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { position: 'absolute', backgroundColor: 'rgba(17,22,36,0.9)', borderRadius: 16, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', maxWidth: 220, gap: 2 },
  main: { color: '#fff', fontSize: 14, fontWeight: '700' },
  ahead: { color: 'rgba(255,255,255,0.85)', fontSize: 13, fontWeight: '600' },
  severe: { color: '#FBBF24' },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  cell: { alignItems: 'center', minWidth: 52 },
  cellKm: { color: 'rgba(255,255,255,0.6)', fontSize: 11 },
  cellKind: { color: '#fff', fontSize: 12, fontWeight: '600' },
});
