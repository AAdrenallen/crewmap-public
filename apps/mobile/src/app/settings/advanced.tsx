import { useEffect, useState } from 'react';
import { AppState, Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';
import { useDeveloperVisible } from '../../ui/shell/devGate';

/** Technical switches with good defaults, the map key and the diagnostics (D152). */
export default function AdvancedSettings() {
  const router = useRouter();
  const s = useApp((x) => x.settings);
  const customMapboxKey = useApp((x) => x.customMapboxKey);
  const devVisible = useDeveloperVisible();
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  // Optional push wake (Android): shown only when a UnifiedPush distributor is already installed. CrewMap never asks
  // users to install another app; the sentinel relay socket (engine.ts) delivers without one.
  const [wake, setWake] = useState<'ok' | 'finish' | null>(null);
  const checkWake = () => {
    if (platform.os !== 'android') return setWake(null);
    setWake(platform.wake.endpoint() ? 'ok' : platform.wake.distributors().length === 0 ? null : 'finish');
  };
  useEffect(() => {
    checkWake();
    const sub = AppState.addEventListener('change', (st) => st === 'active' && checkWake());
    const off = platform.wake.onEndpoint(() => checkWake());
    return () => {
      sub.remove();
      off();
    };
  }, []);
  const fixWake = async () => {
    if (wake === 'finish') {
      await platform.wake.register().catch(() => false);
      checkWake();
    } else {
      // Working: still the usual place where phone makers freeze the push app, so one tap opens that list.
      await Linking.sendIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS').catch(() => undefined);
    }
  };

  return (
    <Page title={t('set.advanced')}>
      <Group title={t('set.connection')}>
        <SwitchRow testID="set-home-wifi" label={t('set.homeWifi')} value={s.homeWifiBoost} onChange={(v) => set({ homeWifiBoost: v })} />
        <SwitchRow testID="set-group-hub" label={t('set.groupHub')} value={s.groupHub} onChange={(v) => set({ groupHub: v })} />
        {wake && <ListRow testID="set-wake" label={t('set.wake')} value={t(wake === 'ok' ? 'set.wakeOn' : 'set.wakeFinish')} onPress={() => void fixWake()} />}
      </Group>
      <Group>
        <ListRow testID="settings-mapbox-key" label={t('mapboxKey.row')} value={customMapboxKey ? t('mapboxKey.statusCustom') : undefined} onPress={() => router.push('/settings/mapbox-key')} />
        <ListRow testID="set-diagnostics" label={t('diag.title')} onPress={() => router.push('/settings/diagnostics')} />
        {devVisible && <ListRow testID="set-developer" label={t('set.developer')} onPress={() => router.push('/settings/developer')} />}
      </Group>
    </Page>
  );
}
