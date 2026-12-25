import { StyleSheet, Text } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import { useDashcam } from '../../core/dashcam';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Card } from '../../ui/kit';
import { Group, Page, SwitchRow } from '../../ui/screens-common/Layout';
import { type, useTheme } from '../../ui/theme';

export default function DashcamSettings() {
  const th = useTheme();
  const enabled = useApp((x) => x.settings.dashcamEnabled);
  const chargingOnly = useApp((x) => x.settings.dashcamChargingOnly);
  const status = useDashcam();
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  const statusText = status.active
    ? t('dashcam.activeFps', { fps: status.fps })
    : t(`dashcam.paused.${status.pausedReason ?? 'off'}`);

  return (
    <Page title={t('dashcam.title')}>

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
          label={t('dashcam.enable')}
          value={enabled}
          onChange={(v) => set({ dashcamEnabled: v })}
        />
        <SwitchRow
          testID="set-dashcam-charging"
          label={t('dashcam.chargingOnly')}
          value={chargingOnly}
          onChange={(v) => set({ dashcamChargingOnly: v })}
        />
      </Group>

      <Text style={[type.small, { color: th.textSoft, paddingHorizontal: 4 }]}>{t('dashcam.modelNote')}</Text>
    </Page>
  );
}

const styles = StyleSheet.create({
  card: { gap: 6 },
});
