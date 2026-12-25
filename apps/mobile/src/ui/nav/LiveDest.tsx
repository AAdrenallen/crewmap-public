import { memo, useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { agoParts } from '@crewmap/shared/friend';
import { t } from '@crewmap/shared/i18n';
import { liveDelta, liveDestStatus } from '@crewmap/shared/navigation';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { nearManeuverM, routeInterrupt, type Motion } from '../drive/driveUx';
import { useNow } from '../friend/useNow';
import { Bouncy, Icon, PresenceDot } from '../kit';
import { font, radius, type, useTheme } from '../theme';
import { appear } from '../motion';

/** The "destination moved" pill stays this long (the cue is also spoken once). */
const MOVED_SHOW_MS = 6000;

/**
 * Beside the ETA while navigating to a crewmate (D140): their name and how fresh their position is; tap = Live on/off.
 * Stale, paused or gone shows the age in the warning colour and never "live".
 */
export const LiveDestChip = memo(function LiveDestChip() {
  const th = useTheme();
  const live = useApp((s) => (s.nav?.active ? (s.nav.live ?? null) : null));
  const friend = useApp((s) => (live ? s.allFriends[live.friendId] : undefined));
  // The age label moves in minutes: one render per 30 s, only while the chip shows.
  const now = useNow(30_000, live !== null);
  if (!live) return null;
  const st = liveDestStatus(friend, now);
  const ago = st.at !== null ? agoParts(st.at, now) : null;
  const age = st.kind === 'stale' && st.reason === 'paused' ? t('map.paused') : ago ? t(`friend.ago.${ago.unit}`, { n: ago.n }) : '';
  const color = !live.on ? th.textSoft : st.kind === 'live' ? th.accent : th.warn;
  const label = [live.on ? t('nav.live') : t('nav.live.off'), live.name, live.area ? t('nav.live.area') : '', age].filter(Boolean).join(' · ');
  return (
    <Bouncy
      testID="nav-live-chip"
      accessibilityRole="switch"
      accessibilityState={{ checked: live.on }}
      accessibilityLabel={label}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
      onPress={() => engine.nav.setLiveOn(!live.on)}
      style={[styles.pill, { backgroundColor: th.card, borderColor: color }]}
    >
      {live.on ? <PresenceDot state={st.kind === 'live' ? 'live' : 'stale'} ring={th.card} size={10} /> : <Icon name="locate" size={14} color={color} />}
      <View style={styles.text}>
        <Text style={[type.caption, font('bold'), { color: th.text }]} numberOfLines={1}>
          {live.area ? `≈ ${live.name}` : live.name}
        </Text>
        <Text testID="nav-live-age" style={[type.caption, font('medium'), { color }]} numberOfLines={1}>
          {live.on ? age : t('nav.live.off')}
        </Text>
      </View>
    </Bouncy>
  );
});

/** "<name> moved · N min later" after a live destination swap; not shown next to a maneuver (driver-safe rule). */
export function LiveMovedNotice({ motion }: { motion: Motion }) {
  const moved = useApp((s) => s.nav?.live?.moved ?? null);
  const name = useApp((s) => s.nav?.live?.name ?? '');
  const near = useApp((s) => nearManeuverM(s.nav?.progress?.next?.distanceM));
  useEffect(() => {
    if (!moved) return;
    const timer = setTimeout(() => engine.nav.dismissLiveMoved(), MOVED_SHOW_MS);
    return () => clearTimeout(timer);
  }, [moved]);
  if (!moved || routeInterrupt('faster', motion, near) !== 'show') return null;
  const d = liveDelta(moved.deltaS);
  const text = `${t('nav.live.moved', { name })} · ${t(d.key, { min: d.min })}`;
  return (
    <Animated.View entering={appear(FadeInDown.duration(200))} exiting={FadeOutDown.duration(150)} style={styles.notice} testID="nav-live-moved" accessibilityRole="alert" accessibilityLabel={text}>
      <Icon name="locate" size={18} color="#3DD68C" />
      <Text style={styles.noticeText} numberOfLines={2}>
        {text}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, maxWidth: 140, paddingHorizontal: 10, borderRadius: radius.pill, borderWidth: 1 },
  text: { flexShrink: 1 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 20, backgroundColor: 'rgba(17,22,36,0.92)', maxWidth: 420 },
  noticeText: { flexShrink: 1, color: '#fff', fontSize: 15, fontWeight: '700' },
});
