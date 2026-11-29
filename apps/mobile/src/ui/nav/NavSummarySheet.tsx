import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { lang, t } from '@crewmap/shared/i18n';
import type { NavSummary } from '@crewmap/shared/navigation';
import { formatKm, formatMinutes, formatSpeed } from '@crewmap/shared/units';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { platform } from '@crewmap/platform';
import { scoreColor } from '../charts';
import { Button, Chip, Icon } from '../kit';
import { useLayoutMode } from '../layout';
import { elevation, radius, type, useTheme } from '../theme';
import { chartPaths, deltaLine, eventRows } from './navSummaryView';

const CHART_H = 64;
/** Drag further than this, or flick faster, to dismiss. */
const DISMISS_DY = 110;
const DISMISS_VY = 900;
const OFFSCREEN = 900;

/** End-of-navigation summary (shared/navigation/summary): over the map; Exit, swipe down or a tap on the map dismisses. */
export function NavSummarySheet() {
  const s = useApp((st) => st.navSummary);
  const navigating = useApp((st) => st.nav?.active === true);
  if (!s || navigating) return null;
  return <SummaryBody key={s.endedAt} s={s} />;
}

function SummaryBody({ s }: { s: NavSummary }) {
  const th = useTheme();
  const lay = useLayoutMode();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const friends = useApp((st) => st.allFriends);
  const [chartW, setChartW] = useState(0);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [result, setResult] = useState<'sent' | 'failed' | null>(null);
  const [sending, setSending] = useState(false);
  const y = useSharedValue(OFFSCREEN);
  const closing = useRef(false);
  const l = lang();

  useEffect(() => {
    y.value = withSpring(0, { damping: 20, stiffness: 180 });
  }, [y]);

  const close = (then?: () => void) => {
    if (closing.current) return;
    closing.current = true;
    y.value = withTiming(OFFSCREEN, { duration: 220 });
    setTimeout(() => {
      engine.nav.dismissSummary();
      then?.();
    }, 200);
  };

  const pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetY(8)
    .failOffsetX([-24, 24])
    .onUpdate((e) => {
      y.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (e.translationY > DISMISS_DY || e.velocityY > DISMISS_VY) {
        platform.haptics.play('tap');
        close();
      } else y.value = withSpring(0, { damping: 18, stiffness: 220 });
    });

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  const delta = deltaLine(s.deltaS);
  const events = eventRows(s.eventCounts);
  const paths = useMemo(() => (chartW > 0 ? chartPaths(s.chart, chartW, CHART_H) : null), [s.chart, chartW]);
  const toneColor = delta.tone === 'ok' ? th.ok : delta.tone === 'danger' ? th.danger : th.textSoft;
  const crew = Object.values(friends);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const send = async () => {
    if (sending || picked.length === 0) return;
    setSending(true);
    const msg = t('ns.informMsg', { dest: s.destination.name });
    const oks = await Promise.all(picked.map((id) => engine.chat.send(id, msg).catch(() => false)));
    const ok = oks.every(Boolean);
    setSending(false);
    setResult(ok ? 'sent' : 'failed');
    platform.haptics.play(ok ? 'success' : 'warning');
    if (ok) {
      setPicking(false);
      setPicked([]);
    }
  };

  const stat = (label: string, value: string, testID: string) => (
    <View style={styles.stat}>
      <Text style={[type.caption, { color: th.textSoft }]}>{label}</Text>
      <Text testID={testID} style={[type.headline, { color: th.text }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Pressable testID="ns-backdrop" style={StyleSheet.absoluteFill} accessibilityLabel={t('ns.exit')} onPress={() => close()} />
      <GestureDetector gesture={pan}>
        <Animated.View
          testID="nav-summary"
          style={[
            styles.sheet,
            elevation.sheet,
            { backgroundColor: th.card, borderColor: th.separator, paddingBottom: insets.bottom + 12, left: lay.gutterL, right: lay.wide ? undefined : lay.gutterR, width: lay.wide ? lay.panelW : undefined },
            sheetStyle,
          ]}
        >
          <View style={[styles.handle, { backgroundColor: th.border }]} />
          <ScrollView bounces={false} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <View style={styles.head}>
              <Icon name={s.arrived ? 'check' : 'route'} size={22} color={th.accent} />
              <Text testID="ns-dest" style={[type.title, { color: th.text, flex: 1 }]} numberOfLines={2}>
                {s.destination.name}
              </Text>
            </View>
            <View style={styles.stats}>
              {stat(t('ns.distance'), formatKm(s.distanceKm, l), 'ns-distance')}
              {stat(t('ns.duration'), formatMinutes(s.durationS), 'ns-duration')}
              {stat(t('ns.avg'), formatSpeed(s.avgSpeedKph, l), 'ns-avg')}
              {stat(t('ns.top'), formatSpeed(s.topSpeedKph, l), 'ns-top')}
            </View>
            <Text testID="ns-delta" style={[type.body, { color: toneColor }]}>
              {delta.text}
            </Text>
            {s.stops.count > 0 && (
              <Text testID="ns-stops" style={[type.caption, { color: th.textSoft }]}>
                {t('ns.stops', { n: s.stops.count, d: formatMinutes(s.stops.totalS) })}
              </Text>
            )}
            {events.length > 0 && (
              <View testID="ns-events" style={styles.events}>
                {s.score !== null && (
                  <Text style={[type.small, { color: scoreColor(s.score) }]}>{t('ns.safety', { score: Math.round(s.score) })}</Text>
                )}
                {events.map((e) => (
                  <Text key={e.kind} style={[type.small, { color: th.text }]}>
                    {t(`ev.${e.kind}`)} ×{e.n}
                  </Text>
                ))}
              </View>
            )}
            {s.chart.t.length > 1 && (
              <View accessibilityLabel={t('ns.chart')} onLayout={(e) => setChartW(e.nativeEvent.layout.width)} style={{ height: CHART_H }}>
                {paths && (
                  <Svg width={chartW} height={CHART_H}>
                    {paths.limit && <Path d={paths.limit} stroke={th.textSoft} strokeWidth={1.5} strokeDasharray="4 3" fill="none" />}
                    <Path d={paths.speed} stroke={th.accent} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" fill="none" />
                  </Svg>
                )}
              </View>
            )}
            {picking && (
              <View style={{ gap: 8 }}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {crew.map((f) => (
                    <Chip key={f.profile.deviceId} testID={`ns-to-${f.profile.deviceId}`} icon="person" label={f.profile.name} active={picked.includes(f.profile.deviceId)} onPress={() => toggle(f.profile.deviceId)} />
                  ))}
                </ScrollView>
                <Button testID="ns-send" compact icon="send" label={t('ns.send')} disabled={picked.length === 0} loading={sending} onPress={() => void send()} />
              </View>
            )}
            {result && (
              <Text testID="ns-result" style={[type.small, { color: result === 'sent' ? th.ok : th.danger }]}>
                {t(result === 'sent' ? 'ns.sent' : 'ns.failed')}
              </Text>
            )}
            <View style={styles.actions}>
              {s.canAddPlace && (
                <Button
                  testID="ns-add-place"
                  compact
                  kind="secondary"
                  icon="pin"
                  label={t('ns.addPlace')}
                  onPress={() =>
                    close(() => router.push({ pathname: '/places/edit', params: { lat: String(s.destination.lat), lng: String(s.destination.lng), name: s.destination.name } }))
                  }
                />
              )}
              {s.canInform && crew.length > 0 && (
                <Button testID="ns-inform" compact kind="secondary" icon="chat" label={t('ns.inform')} onPress={() => setPicking((p) => !p)} />
              )}
              <Button
                testID="ns-again"
                compact
                kind="secondary"
                icon="route"
                label={t('ns.again')}
                onPress={() => close(() => router.push({ pathname: '/route', params: { name: s.destination.name, lat: String(s.destination.lat), lng: String(s.destination.lng) } }))}
              />
              <Button testID="ns-exit" compact kind="ghost" label={t('ns.exit')} onPress={() => close()} />
            </View>
          </ScrollView>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { position: 'absolute', bottom: 0, maxHeight: '75%', borderTopLeftRadius: radius.l, borderTopRightRadius: radius.l, borderWidth: StyleSheet.hairlineWidth, zIndex: 40 },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginTop: 8 },
  body: { paddingHorizontal: 16, paddingTop: 10, gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, gap: 2 },
  events: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
});
