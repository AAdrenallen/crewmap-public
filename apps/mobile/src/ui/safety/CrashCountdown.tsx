import { useLayoutEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import { crashOk, useSos } from '../../core/sos';
import { useActiveInterval } from '../useActiveInterval';
import { font, radius, space, type, useTheme } from '../theme';

/** Opted-in crash countdown (D77): full screen, one big "I'm OK". At zero the crew gets my SOS. Never calls anyone. */
export function CrashCountdown() {
  const endsAt = useSos((s) => s.crashEndsAt);
  const th = useTheme();
  const [now, setNow] = useState(Date.now());
  useLayoutEffect(() => {
    if (endsAt !== null) setNow(Date.now());
  }, [endsAt]);
  useActiveInterval(() => setNow(Date.now()), 250, endsAt !== null);
  if (endsAt === null) return null;
  const left = Math.max(0, Math.ceil((endsAt - now) / 1000));
  return (
    <View style={[StyleSheet.absoluteFill, styles.wrap, { backgroundColor: th.danger }]} accessibilityViewIsModal>
      <Text style={[type.title, font('bold'), styles.white]}>{t('crashAlert.title')}</Text>
      <Text style={[styles.count, font('bold'), styles.white]} accessibilityLiveRegion="polite">{left}</Text>
      <Text style={[type.headline, styles.white]}>{t('crashAlert.sending')}</Text>
      <Pressable testID="crash-ok" accessibilityRole="button" accessibilityLabel={t('crashAlert.ok')} onPress={crashOk} style={styles.ok}>
        <Text style={[type.title, font('bold'), { color: th.danger }]}>{t('crashAlert.ok')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', gap: space(4), padding: space(6), zIndex: 1000, elevation: 1000 },
  white: { color: '#fff', textAlign: 'center' },
  count: { fontSize: 96, lineHeight: 104 },
  ok: { alignSelf: 'stretch', minHeight: 96, borderRadius: radius.l, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
});
