import { useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../core/engine';
import { useCopilot } from '../core/copilotGate';
import { succeeded } from '../ui/succeeded';
import { Bouncy, Icon, ScreenHeader } from '../ui/kit';
import { useNotice } from '../ui/useNotice';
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

  const { notice, show, attempt } = useNotice();

  const sentAt = useRef(0);
  const flag = (kind: 'brake' | 'pothole' | 'merge') => {
    // The co-pilot takes one warning every 8 s: a second tap is early, not failed.
    const early = Date.now() - sentAt.current < 8_000;
    void attempt(() => engine.copilot.flag(kind), t(early ? 'mq.errRate' : 'ns.failed')).then((ok) => {
      if (!ok) return;
      sentAt.current = Date.now();
      show(t('ns.sent'));
    });
  };
  /** The co-pilot writes why in its own notice, which only the map's bar draws; say the same here. */
  const suggestStop = async () => {
    const from = Date.now();
    const ok = await succeeded(() => engine.copilot.suggestStop());
    const said = useCopilot.getState().notice;
    show(said && said.at >= from ? said.text : t(ok ? 'ns.sent' : 'ns.failed'), ok ? 'neutral' : 'danger');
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
          onPress={() => void suggestStop()}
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
      {notice}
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
