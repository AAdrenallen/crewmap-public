import { useEffect, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, ToastAndroid, View } from 'react-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { useDashcam } from '../../core/dashcam';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { KeyboardScroll, ScreenHeader, Segmented } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Group, ListRow, SwitchRow } from '../../ui/screens-common/Layout';
import { useDeveloperVisible, useVersionTap } from '../../ui/shell/devGate';
import { APP_THEMES, palette, useTheme } from '../../ui/theme';

export default function Settings() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const crews = useApp((x) => x.crews);
  const sharing = useApp((x) => x.sharing);
  const customMapboxKey = useApp((x) => x.customMapboxKey);
  const dashcamActive = useDashcam((x) => x.active);
  const dashcamFps = useDashcam((x) => x.fps);
  const dashcamReason = useDashcam((x) => x.pausedReason);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const devVisible = useDeveloperVisible();
  const versionTap = useVersionTap();
  const version = Constants.expoConfig?.version ?? '';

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

  const dashcamSummary = !s.dashcamEnabled
    ? t('dashcam.paused.off')
    : dashcamActive
      ? t('dashcam.activeFps', { fps: dashcamFps })
      : t(`dashcam.paused.${dashcamReason ?? 'off'}`);
  const activeThemeKey = APP_THEMES.find((x) => x.id === (s.appTheme ?? 'electric'))?.labelKey ?? 'set.themeElectric';

  return (
    <KeyboardScroll
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{
        ...pageX(lay),
        paddingTop: insets.top + 8,
        gap: 18,
        paddingBottom: insets.bottom + 32,
      }}
      keyboardShouldPersistTaps="handled"
    >
      <ScreenHeader title={t('set.title')} />

      <Group index={0}>
        <ListRow testID="set-avatar" icon="user" tint={th.accent} label={t('onb.avatar')} onPress={() => router.push('/avatar')} />
        <ListRow
          testID="set-ride"
          icon="car"
          tint={th.accent}
          label={t('avatar.car')}
          onPress={() => router.push({ pathname: '/avatar', params: { tab: 'car' } })}
        />
        <View style={styles.inset}>
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.appTheme')}</Text>
          <View style={styles.themeRow}>
            {APP_THEMES.map((item) => {
              const active = (s.appTheme ?? 'electric') === item.id;
              return (
                <Pressable
                  key={item.id}
                  testID={`set-app-theme-${item.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={t(item.labelKey)}
                  onPress={() => {
                    platform.haptics.play('select');
                    set({ appTheme: item.id });
                  }}
                  style={[
                    styles.themeChip,
                    {
                      backgroundColor: active ? th.accentSoft : th.cardAlt,
                      borderColor: active ? th.accent : th.border,
                    },
                  ]}
                >
                  <View style={styles.swatchDots}>
                    <View style={[styles.dot, { backgroundColor: item.swatch[0] }]} />
                    <View style={[styles.dot, { backgroundColor: item.swatch[1] }]} />
                  </View>
                  <Text numberOfLines={1} style={[styles.themeChipLabel, { color: active ? th.accent : th.text }]}>
                    {t(item.labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </Group>

      <Group title={t('set.sharing')} index={1}>
        {bgIssue && (
          <ListRow
            testID="set-bg-fix"
            icon="warning"
            tint={th.danger}
            label={t('set.bgLimited')}
            value={t(bgIssue === 'battery' ? 'set.bgFixBattery' : 'set.bgFixLocation')}
            onPress={() => void fixBackground()}
          />
        )}
        {crews.map((c) => {
          const loc = sharing[c.id]?.location ?? 'exact';
          return (
            <ListRow
              key={c.id}
              testID={`set-sharing-crew-${c.id}`}
              icon="users"
              tint={th.accent}
              label={`${t('set.sharing')} · ${c.name}`}
              value={t(`share.${loc}` as Parameters<typeof t>[0])}
              onPress={() => router.push({ pathname: '/crew-sharing/[id]', params: { id: c.id } })}
            />
          );
        })}
        <SwitchRow testID="set-ghost" icon="ghost" tint="#6E56CF" label={t('set.ghost')} value={s.ghost} onChange={(v) => set({ ghost: v })} />
        <SwitchRow
          testID="set-battery-heartbeat"
          icon="battery"
          tint={th.danger}
          label={t('set.batteryHeartbeat')}
          value={s.batteryHeartbeat}
          onChange={(v) => set({ batteryHeartbeat: v })}
          last
        />
      </Group>

      <Group title={t('set.driving')} index={2}>
        <View style={styles.inset}>
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.voice')}</Text>
          <Segmented
            testIDPrefix="voice-mode-"
            value={s.voice}
            onChange={(v) => set({ voice: v as typeof s.voice })}
            options={[
              { key: 'on', label: t('nav.voiceOn') },
              { key: 'alerts', label: t('nav.voiceAlerts') },
              { key: 'off', label: t('nav.voiceOff') },
            ]}
          />
        </View>
        <SwitchRow
          testID="set-hazards"
          icon="warning"
          tint={palette.warn}
          label={t('set.hazards')}
          value={s.hazardAlerts}
          onChange={(v) => set({ hazardAlerts: v })}
        />
        <SwitchRow
          testID="set-dashcam"
          icon="camera"
          tint={palette.warn}
          label={t('dashcam.enable')}
          value={s.dashcamEnabled}
          onChange={(v) => set({ dashcamEnabled: v })}
          last
        />
      </Group>

      <Group title={t('set.sub.more')} index={3}>
        <ListRow testID="set-sos" icon="shield" tint={palette.warn} label={t('sosSet.title')} onPress={() => router.push('/settings/sos' as never)} />
        <ListRow testID="set-sub-map" icon="pin" tint={th.accent} label={t('set.sub.map')} value={t(activeThemeKey)} onPress={() => router.push('/settings/map' as never)} />
        <ListRow testID="set-sub-driving" icon="car" tint={th.accent} label={t('set.sub.driving')} onPress={() => router.push('/settings/driving' as never)} />
        <ListRow testID="set-sub-audio" icon="volume" tint={palette.pop} label={t('set.sub.audio')} onPress={() => router.push('/settings/audio' as never)} />
        {s.dashcamEnabled && (
          <ListRow
            testID="set-sub-dashcam"
            icon="camera"
            tint={palette.warn}
            label={t('set.sub.dashcam')}
            value={dashcamSummary}
            onPress={() => router.push('/settings/dashcam' as never)}
          />
        )}
        <ListRow testID="set-sub-privacy" icon="lock" tint={palette.grey} label={t('set.sub.privacy')} onPress={() => router.push('/settings/privacy' as never)} last />
      </Group>

      <Group title={t('set.help')} index={4}>
        <ListRow testID="set-tips" icon="sparkle" tint={th.accent} label={t('tips.title')} onPress={() => router.push('/settings/tips' as never)} />
        <ListRow testID="set-licenses" icon="globe" tint={palette.grey} label={t('set.licenses')} onPress={() => router.push('/settings/licenses')} />
        <ListRow
          testID="settings-mapbox-key"
          icon="lock"
          tint={th.accent}
          label={t('mapboxKey.row')}
          value={customMapboxKey ? t('mapboxKey.statusCustom') : undefined}
          onPress={() => router.push('/settings/mapbox-key' as never)}
        />
        <ListRow
          testID="set-diagnostics"
          icon="code"
          tint={palette.grey}
          label={t('diag.title')}
          onPress={() => router.push('/settings/diagnostics' as never)}
          last={!devVisible}
        />
        {devVisible && (
          <ListRow
            testID="set-developer"
            icon="code"
            tint={palette.grey}
            label={t('set.developer')}
            onPress={() => router.push('/settings/developer')}
            last
          />
        )}
      </Group>

      <Pressable
        testID="set-version"
        accessibilityRole="text"
        onPress={() => {
          if (versionTap()) {
            platform.haptics.play('success');
            if (platform.os === 'android') ToastAndroid.show(t('set.developer'), ToastAndroid.SHORT);
          }
        }}
        style={styles.verBox}
      >
        <Text style={[styles.ver, { color: th.textSoft }]}>{`${t('set.version')} ${version} · Mapbox · © OpenStreetMap`}</Text>
      </Pressable>
    </KeyboardScroll>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  inLabel: { fontSize: 13, fontWeight: '600' },
  themeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  themeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1.5,
  },
  swatchDots: { flexDirection: 'row', gap: 3 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  themeChipLabel: { fontSize: 12, fontWeight: '700' },
  verBox: { minHeight: 48, justifyContent: 'center' },
  ver: { textAlign: 'center', fontSize: 12, marginTop: 4 },
});
