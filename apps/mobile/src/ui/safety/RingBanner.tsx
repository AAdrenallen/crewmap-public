import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { stopRing, useRing } from '../../core/ringPhone';
import { font, radius, space, type, useTheme } from '../theme';

/** Shown while a crewmate is ringing this phone: one huge Stop. */
export function RingBanner() {
  const name = useRing((s) => (s.from ? s.name : null));
  const th = useTheme();
  const insets = useSafeAreaInsets();
  if (name === null) return null;
  return (
    <View style={[styles.wrap, { top: insets.top + 8, backgroundColor: th.card }]} accessibilityLiveRegion="assertive" testID="ring-banner">
      <Text style={[type.headline, font('bold'), { color: th.text, flex: 1 }]} numberOfLines={2}>
        {t('ring.ringing', { name })}
      </Text>
      <Pressable testID="ring-stop" accessibilityRole="button" accessibilityLabel={t('ring.stop')} onPress={stopRing} style={[styles.stop, { backgroundColor: th.danger }]}>
        <Text style={[type.headline, font('bold'), { color: '#fff' }]}>{t('ring.stop')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 12, right: 84, flexDirection: 'row', alignItems: 'center', gap: space(3), padding: space(3), borderRadius: radius.l, zIndex: 900, elevation: 900 },
  stop: { minHeight: 56, minWidth: 96, borderRadius: radius.m, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space(4) },
});
