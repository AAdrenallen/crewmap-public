import { useEffect, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { ALL_FRIENDS_CREW_ID } from '@crewmap/p2p';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';
import { useVersionTap } from '../../ui/shell/devGate';
import { useNotice } from '../../ui/useNotice';
import { type, useTheme } from '../../ui/theme';

/** Settings (D152): who sees me first, then one row per topic. Rare technical switches live under Advanced. */
export default function Settings() {
  const router = useRouter();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const crews = useApp((x) => x.crews);
  const sharing = useApp((x) => x.sharing);
  const allFriendsCount = useApp((x) => Object.keys(x.allFriends).length);
  const shareAllFriends = useApp((x) => x.shareAllFriends);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const versionTap = useVersionTap();
  const { notice, show } = useNotice();
  const version = Constants.expoConfig?.version ?? '';
  const go = (path: string) => () => router.push(path as never);

  // Background tracking health: "always" location, then (Android) the battery-optimization exemption.
  const [bgIssue, setBgIssue] = useState<'location' | 'battery' | null>(null);
  useEffect(() => {
    let live = true;
    const check = async () => {
      const bg = await platform.location.backgroundPermission().catch(() => 'granted' as const);
      const issue = bg !== 'granted' ? 'location' : platform.power.isIgnoringBatteryOptimizations() ? null : 'battery';
      if (live) setBgIssue(issue);
    };
    const cancel = afterTransition(() => void check());
    const sub = AppState.addEventListener('change', (st) => st === 'active' && void check());
    return () => {
      live = false;
      cancel();
      sub.remove();
    };
  }, []);

  const fixBackground = async () => {
    if (bgIssue === 'battery') {
      platform.power.requestIgnoreBatteryOptimizations();
      return;
    }
    const cur = await platform.location.backgroundPermission().catch(() => 'denied' as const);
    if (platform.os === 'ios' && cur !== 'undetermined') {
      await Linking.openSettings().catch(() => undefined);
      return;
    }
    const asked = Date.now();
    const r = await platform.location.requestBackground().catch(() => 'denied' as const);
    if (r !== 'granted' && Date.now() - asked < 700) await Linking.openSettings().catch(() => undefined);
  };

  return (
    <View style={{ flex: 1 }}>
    <Page title={t('set.title')}>
      {bgIssue && (
        <Group>
          <ListRow
            testID="set-bg-fix"
            icon="warning"
            danger
            label={t('set.bgLimited')}
            value={t(bgIssue === 'battery' ? 'set.bgFixBattery' : 'set.bgFixLocation')}
            onPress={() => void fixBackground()}
          />
        </Group>
      )}

      <Group title={t('set.sharing')}>
        <SwitchRow testID="set-ghost" icon="ghost" label={t('set.ghost')} value={s.ghost} onChange={(v) => set({ ghost: v })} />
        {allFriendsCount > 0 && (
          <ListRow
            testID="set-sharing-all-friends"
            icon="users"
            label={t('crew.allFriends')}
            value={shareAllFriends?.location ? t(`share.${shareAllFriends.location}`) : t(shareAllFriends ? 'share.custom' : 'share.followCrews')}
            onPress={() => router.push({ pathname: '/crew-sharing/[id]', params: { id: ALL_FRIENDS_CREW_ID } })}
          />
        )}
        {crews.map((c) => (
          <ListRow
            key={c.id}
            testID={`set-sharing-crew-${c.id}`}
            icon="crew"
            label={c.name}
            value={t(`share.${sharing[c.id]?.location ?? 'exact'}`)}
            onPress={() => router.push({ pathname: '/crew-sharing/[id]', params: { id: c.id } })}
          />
        ))}
        <SwitchRow testID="set-battery-heartbeat" icon="battery" label={t('set.batteryHeartbeat')} value={s.batteryHeartbeat} onChange={(v) => set({ batteryHeartbeat: v })} />
      </Group>

      <Group>
        <ListRow testID="set-sos" icon="shield" label={t('sosSet.title')} onPress={go('/settings/sos')} />
        <ListRow testID="set-sub-notifications" icon="bell" label={t('set.notifications')} onPress={go('/settings/notifications')} />
        <ListRow testID="set-sub-driving" icon="car" label={t('set.sub.driving')} onPress={go('/settings/driving')} />
        <ListRow testID="set-sub-audio" icon="volume" label={t('set.sub.audio')} onPress={go('/settings/audio')} />
        <ListRow testID="set-sub-map" icon="globe" label={t('set.sub.map')} onPress={go('/settings/map')} />
      </Group>

      <Group>
        <ListRow testID="set-sub-appearance" icon="sparkle" label={t('set.appearance')} onPress={go('/settings/appearance')} />
        <ListRow testID="set-sub-privacy" icon="lock" label={t('set.sub.privacy')} onPress={go('/settings/privacy')} />
        <ListRow testID="set-sub-advanced" icon="sliders" label={t('set.advanced')} onPress={go('/settings/advanced')} />
      </Group>

      <Group>
        <ListRow testID="set-tips" icon="star" label={t('tips.title')} onPress={go('/settings/tips')} />
        <ListRow testID="set-licenses" icon="code" label={t('set.licenses')} onPress={go('/settings/licenses')} />
      </Group>

      <Pressable
        testID="set-version"
        accessibilityRole="text"
        onPress={() => {
          if (versionTap()) {
            platform.haptics.play('success');
            show(t('set.developer'));
          }
        }}
        style={styles.verBox}
      >
        <Text style={[type.caption, { color: th.textSoft, textAlign: 'center' }]}>{`${t('set.version')} ${version} · Mapbox · © OpenStreetMap`}</Text>
      </Pressable>
    </Page>
    {notice}
    </View>
  );
}

const styles = StyleSheet.create({
  verBox: { minHeight: 48, justifyContent: 'center' },
});
