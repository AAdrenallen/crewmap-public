import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../core/engine';
import { useCopilot } from '../core/copilotGate';
import { Bouncy, Icon, ScreenHeader } from '../ui/kit';
import { font, radius, type, useTheme } from '../ui/theme';

/**
 * Passenger Co-Pilot quick cockpit opened from the floating bubble when CrewMap was backgrounded (D107):
 * report hazards, modify directions / add stops, or play & queue songs for the car.
 */
export default function CopilotScreen() {
  const th = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const role = useCopilot((s) => s.role);
  const peerName = useCopilot((s) => s.peerName);

  const flag = (kind: 'brake' | 'pothole' | 'merge') => {
    void engine.copilot.flag(kind);
  };

  return (
    <View style={[styles.root, { backgroundColor: th.bg, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16 }]}>
      <ScreenHeader title={role === 'passenger' ? t('cp.bubbleTitle', { name: peerName }) : t('cp.title')} />
      <View style={styles.grid}>
        <View style={styles.row}>
          <Bouncy testID="cp-flag-brake" onPress={() => flag('brake')} style={[styles.tile, { backgroundColor: th.card, borderColor: th.separator }]}>
            <Icon name="alert" size={24} color={th.danger} />
            <Text style={[type.body, font('semibold'), { color: th.text }]}>{t('cv.spot.brake')}</Text>
          </Bouncy>
          <Bouncy testID="cp-flag-pothole" onPress={() => flag('pothole')} style={[styles.tile, { backgroundColor: th.card, borderColor: th.separator }]}>
            <Icon name="alert" size={24} color={th.warn} />
            <Text style={[type.body, font('semibold'), { color: th.text }]}>{t('cv.spot.pothole')}</Text>
          </Bouncy>
          <Bouncy testID="cp-flag-merge" onPress={() => flag('merge')} style={[styles.tile, { backgroundColor: th.card, borderColor: th.separator }]}>
            <Icon name="alert" size={24} color={th.accent} />
            <Text style={[type.body, font('semibold'), { color: th.text }]}>{t('cv.spot.merge')}</Text>
          </Bouncy>
        </View>
        <Bouncy
          testID="cp-add-stop"
          onPress={() => {
            void engine.copilot.suggestStop();
          }}
          style={[styles.wide, { backgroundColor: th.card, borderColor: th.separator }]}
        >
          <Icon name="pin" size={22} color={th.accent} />
          <Text style={[type.headline, { color: th.text }]}>{t('cp.stop')}</Text>
        </Bouncy>
        <Bouncy
          testID="cp-modify-dir"
          onPress={() => router.push('/search')}
          style={[styles.wide, { backgroundColor: th.card, borderColor: th.separator }]}
        >
          <Icon name="route" size={22} color={th.accent} />
          <Text style={[type.headline, { color: th.text }]}>{t('cp.modifyDir')}</Text>
        </Bouncy>
        <Bouncy
          testID="cp-queue-song"
          onPress={() => router.push('/music')}
          style={[styles.wide, { backgroundColor: th.card, borderColor: th.separator }]}
        >
          <Icon name="crew" size={22} color={th.accent} />
          <Text style={[type.headline, { color: th.text }]}>{t('cp.queueSong')}</Text>
        </Bouncy>
        {role === 'passenger' && (
          <Bouncy
            testID="cp-leave"
            onPress={() => {
              engine.copilot.leave();
              if (router.canGoBack()) router.back();
              else router.replace('/');
            }}
            style={[styles.wide, { backgroundColor: th.cardAlt, borderColor: th.separator }]}
          >
            <Text style={[type.body, font('semibold'), { color: th.textSoft }]}>{t('cp.leave')}</Text>
          </Bouncy>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 16, gap: 16 },
  grid: { gap: 12 },
  row: { flexDirection: 'row', gap: 10 },
  tile: { flex: 1, minHeight: 76, borderRadius: radius.l, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center', gap: 6, padding: 8 },
  wide: { flexDirection: 'row', minHeight: 56, borderRadius: radius.l, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 16 },
});
