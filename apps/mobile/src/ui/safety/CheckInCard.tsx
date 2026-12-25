import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { formatClock } from '@crewmap/shared/units';
import { answerCheckIn, answerWatchHome, extendWatchHome, useCheckIn } from '../../core/checkIn';
import { Icon } from '../kit';
import { font, radius, space, type, useTheme } from '../theme';
import { appear } from '../motion';

/**
 * Safety check-in ask (D66): one big "I'm OK" over whatever screen is open. Root-mounted, box-none around the card
 * so the map stays usable; the same answer is on the notification.
 */
export function CheckInCard() {
  const checkAsk = useCheckIn((s) => s.ask);
  const watchAsk = useCheckIn((s) => s.watchAsk);
  // A watch-me-home ask has its own slot; it shows first, the stop check-in ask follows once it is answered.
  const ask = watchAsk ? { since: watchAsk.deadline, crash: false, watch: true } : checkAsk;
  const insets = useSafeAreaInsets();
  const th = useTheme();
  if (!ask) return null;
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, styles.wrap, { paddingTop: insets.top + space(3), paddingLeft: Math.max(space(3), insets.left), paddingRight: Math.max(space(3), insets.right) }]}>
      <Animated.View entering={appear(FadeInDown.duration(220))} exiting={FadeOutUp.duration(180)} style={[styles.card, { backgroundColor: th.card, borderColor: th.danger }]}>
        <View style={styles.head}>
          <Icon name="shield" size={22} color={th.danger} />
          <Text accessibilityRole="header" style={[type.title, { color: th.text, flex: 1 }]}>
            {ask.watch ? t('watch.ask') : t('checkIn.ask')}
          </Text>
        </View>
        <Text style={[type.body, { color: th.textSoft }]}>{ask.watch ? t('watch.expected', { time: formatClock(ask.since) }) : t('checkIn.stoppedAt', { time: formatClock(ask.since) })}</Text>
        <Pressable
          testID="checkin-ok"
          accessibilityRole="button"
          accessibilityLabel={t('checkIn.ok')}
          onPress={ask.watch ? answerWatchHome : answerCheckIn}
          style={({ pressed }) => [styles.ok, { backgroundColor: th.accent, opacity: pressed ? 0.85 : 1 }]}
        >
          <Text style={[type.title, font('bold'), { color: '#FFFFFF' }]}>{t('checkIn.ok')}</Text>
        </Pressable>
        {'watch' in ask && ask.watch && (
          <Pressable testID="watch-later" accessibilityRole="button" accessibilityLabel={t('watch.later')} onPress={extendWatchHome} style={({ pressed }) => [styles.later, { borderColor: th.textSoft, opacity: pressed ? 0.85 : 1 }]}>
            <Text style={[type.headline, font('bold'), { color: th.text }]}>{t('watch.later')}</Text>
          </Pressable>
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  card: { width: '100%', maxWidth: 480, gap: space(3), padding: space(4), borderRadius: radius.l, borderWidth: 2, elevation: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  later: { minHeight: 56, borderRadius: radius.m, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  ok: { minHeight: 72, borderRadius: radius.m, alignItems: 'center', justifyContent: 'center' },
});
