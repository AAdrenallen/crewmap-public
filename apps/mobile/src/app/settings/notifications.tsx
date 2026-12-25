import { StyleSheet, Text, View } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import { formatMinuteOfDay } from '@crewmap/shared/notifQueue';
import { engine } from '../../core/engine';
import { clearPulseWidget, pulseWidgetAvailable, syncPulseWidget } from '../../core/pulseWidget';
import { stopRing } from '../../core/ringPhone';
import { useApp } from '../../core/store';
import { IconButton } from '../../ui/kit';
import { ChoiceRow, Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';
import { type, useTheme } from '../../ui/theme';

const NEAR_M = ['200', '500', '1000', '2000'];
const STEP_MIN = 30;

/** What may interrupt me, and when (D152). */
export default function NotificationSettings() {
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  return (
    <Page title={t('set.notifications')}>
      <Group>
        <SwitchRow testID="set-quiet-hours" label={t('set.quietHours')} value={s.quietHours} onChange={(v) => set({ quietHours: v })} />
        {s.quietHours && <TimeStepRow testID="set-quiet-from" label={t('set.quietFrom')} value={s.quietStart} onChange={(v) => set({ quietStart: v })} />}
        {s.quietHours && <TimeStepRow testID="set-quiet-to" label={t('set.quietTo')} value={s.quietEnd} onChange={(v) => set({ quietEnd: v })} />}
        <SwitchRow testID="set-hide-previews" label={t('set.hidePreviews')} value={s.hideChatPreviews} onChange={(v) => set({ hideChatPreviews: v })} />
      </Group>

      <Group title={t('set.fromCrew')}>
        <SwitchRow testID="set-crew-ping" label={t('set.allowCrewPing')} value={s.allowCrewPing !== false} onChange={(v) => set({ allowCrewPing: v })} />
        <SwitchRow
          testID="set-allow-ring"
          label={t('set.allowRing')}
          value={s.allowRing}
          onChange={(v) => {
            set({ allowRing: v });
            if (!v) stopRing();
          }}
        />
        <SwitchRow testID="set-moments" label={t('set.moments')} value={s.moments} onChange={(v) => set({ moments: v })} />
        {s.moments && (
          <ChoiceRow
            label={t('set.nearDistance')}
            testIDPrefix="near-m-"
            value={String(s.friendsNearM)}
            onChange={(v) => set({ friendsNearM: Number(v) })}
            options={NEAR_M.map((m) => ({ key: m, label: Number(m) >= 1000 ? `${Number(m) / 1000} km` : `${m} m` }))}
          />
        )}
        <SwitchRow testID="setting-arrival-chip" label={t('chip.setting')} value={s.arrivalChip} onChange={(v) => set({ arrivalChip: v })} />
        {pulseWidgetAvailable() && (
          <SwitchRow
            testID="setting-crew-pulse"
            label={t('pulse.setting')}
            value={s.crewPulseWidget}
            onChange={(v) => {
              set({ crewPulseWidget: v });
              if (v) syncPulseWidget();
              else clearPulseWidget();
            }}
          />
        )}
      </Group>

      <Group title={t('set.driving')}>
        <SwitchRow testID="set-emote-sound" label={t('set.drivingSound')} value={s.drivingEmoteSound} onChange={(v) => set({ drivingEmoteSound: v })} />
        <SwitchRow testID="set-emote-popups" label={t('set.drivingPopups')} value={s.drivingEmotePopups} onChange={(v) => set({ drivingEmotePopups: v })} />
        <SwitchRow testID="set-walkie" label={t('wk.setEnabled')} value={s.walkieEnabled} onChange={(v) => set({ walkieEnabled: v })} />
        {s.walkieEnabled && <SwitchRow testID="set-walkie-autoplay" label={t('wk.setAutoPlay')} value={s.walkieAutoPlay} onChange={(v) => set({ walkieAutoPlay: v })} />}
      </Group>
    </Page>
  );
}

/** HH:MM (24 h) with -/+ in 30 min steps, wrapping at midnight (D142 quiet hours). */
function TimeStepRow({ label, value, onChange, testID }: { label: string; value: number; onChange: (v: number) => void; testID: string }) {
  const th = useTheme();
  const step = (d: number) => onChange((((value + d) % 1440) + 1440) % 1440);
  const time = formatMinuteOfDay(value);
  return (
    <ListRow
      testID={testID}
      label={label}
      right={
        <View style={styles.stepper}>
          <IconButton icon="minus" tone="plain" label={`${label} ${time} −${STEP_MIN}`} testID={`${testID}-minus`} onPress={() => step(-STEP_MIN)} />
          <Text style={[type.headline, styles.time, { color: th.text }]}>{time}</Text>
          <IconButton icon="plus" tone="plain" label={`${label} ${time} +${STEP_MIN}`} testID={`${testID}-plus`} onPress={() => step(STEP_MIN)} />
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  stepper: { flexDirection: 'row', alignItems: 'center' },
  time: { fontVariant: ['tabular-nums'], minWidth: 52, textAlign: 'center' },
});
