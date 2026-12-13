import { StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { useDashcam } from '../../core/dashcam';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Card, KeyboardScroll, ScreenHeader } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Group, SwitchRow } from '../../ui/screens-common/Layout';
import { palette, type, useTheme } from '../../ui/theme';

export default function DashcamSettings() {
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const enabled = useApp((x) => x.settings.dashcamEnabled);
  const chargingOnly = useApp((x) => x.settings.dashcamChargingOnly);
  const status = useDashcam();
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  const statusText = status.active
    ? t('dashcam.activeFps', { fps: status.fps })
    : t(`dashcam.paused.${status.pausedReason ?? 'off'}`);

  return (
    <KeyboardScroll
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 16, paddingBottom: insets.bottom + 32 }}
    >
      <ScreenHeader title={t('dashcam.title')} />

      <Card style={styles.card}>
        <Text testID="dashcam-status" style={[type.headline, { color: status.active ? th.ok : th.text }]}>
          {statusText}
        </Text>
        <Text style={[type.small, { color: th.textSoft }]}>{t('dashcam.detections', { n: status.detectionsCount })}</Text>
        <Text style={[type.small, { color: th.textSoft }]}>{t('dashcam.hint')}</Text>
      </Card>

      <Group>
        <SwitchRow
          testID="dashcam-enable"
          icon="camera"
          tint={palette.warn}
          label={t('dashcam.enable')}
          value={enabled}
          onChange={(v) => set({ dashcamEnabled: v })}
        />
        <SwitchRow
          testID="set-dashcam-charging"
          icon="battery"
          tint={palette.brand}
          label={t('dashcam.chargingOnly')}
          value={chargingOnly}
          onChange={(v) => set({ dashcamChargingOnly: v })}
          last
        />
      </Group>

      <Text style={[type.small, { color: th.textSoft, paddingHorizontal: 4 }]}>{t('dashcam.modelNote')}</Text>
    </KeyboardScroll>
  );
}

const styles = StyleSheet.create({
  card: { gap: 6 },
});
