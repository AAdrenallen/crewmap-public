import { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { ROAD_WARN_KINDS } from '@crewmap/shared/navigation';
import { CHECK_IN } from '@crewmap/shared/safety';
import { engine } from '../../core/engine';
import { clearPulseWidget, pulseWidgetAvailable, syncPulseWidget } from '../../core/pulseWidget';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { KeyboardScroll, ScreenHeader, Segmented } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Group, ListRow, SwitchRow } from '../../ui/screens-common/Layout';
import { palette, useTheme } from '../../ui/theme';

export default function DrivingSettings() {
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  const canOverlay = platform.os === 'android';
  const [overlayOk, setOverlayOk] = useState(false);
  const [navStatusOk, setNavStatusOk] = useState(false);
  const [musicApps, setMusicApps] = useState<{ pkg: string; label: string }[]>([]);
  const [musicApp, setMusicApp] = useState<string | null>(null);

  const cycleMusic = () => {
    const order = [null, ...musicApps.map((a) => a.pkg)];
    const next = order[(order.indexOf(musicApp) + 1) % order.length] ?? null;
    platform.media.setPreferred(next);
    setMusicApp(next);
  };

  useEffect(() => {
    if (!canOverlay) return;
    let live = true;
    const cancel = afterTransition(() => {
      if (!live) return;
      setOverlayOk(platform.navOverlay.canDraw());
      setNavStatusOk(platform.externalNavStatus.hasAccess());
      setMusicApps(platform.media.installed());
      setMusicApp(platform.media.preferred());
    });
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      const draw = platform.navOverlay.canDraw();
      setOverlayOk(draw);
      if (!draw && useApp.getState().settings.alertBubble) void engine.saveSettings({ alertBubble: false });
      setNavStatusOk(platform.externalNavStatus.hasAccess());
    });
    return () => {
      live = false;
      cancel();
      sub.remove();
    };
  }, [canOverlay]);

  return (
    <KeyboardScroll
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 18, paddingBottom: insets.bottom + 32 }}
    >
      <ScreenHeader title={t('set.sub.driving')} />

      <Group>
        <View style={styles.inset}>
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{`${t('checkIn.title')} · ${t('checkIn.wait')}`}</Text>
          <Segmented
            testIDPrefix="checkin-wait-"
            value={String(s.checkInWaitMin)}
            onChange={(v) => set({ checkInWaitMin: Number(v) })}
            options={CHECK_IN.waitChoicesMin.map((m) => ({ key: String(m), label: t('checkIn.min', { n: m }) }))}
          />
        </View>
        <SwitchRow testID="set-auto-faster" icon="volume" tint={palette.pop} label={t('set.autoFaster')} value={s.autoSwitchFaster} onChange={(v) => set({ autoSwitchFaster: v })} />
        <SwitchRow testID="set-routines" icon="pin" tint={palette.brand} label={t('set.routines')} value={s.routines} onChange={(v) => set({ routines: v })} />
        <SwitchRow testID="set-weather-route" icon="cloud" tint={palette.brand} label={t('set.weatherRoute')} value={s.weatherRoute} onChange={(v) => set({ weatherRoute: v })} />
        <SwitchRow testID="setting-arrival-chip" icon="clock" tint={palette.brand} label={t('chip.setting')} value={s.arrivalChip} onChange={(v) => set({ arrivalChip: v })} last={!pulseWidgetAvailable()} />
        {pulseWidgetAvailable() && (
          <SwitchRow
            testID="setting-crew-pulse"
            icon="users"
            tint={palette.brand}
            label={t('pulse.setting')}
            value={s.crewPulseWidget}
            onChange={(v) => {
              set({ crewPulseWidget: v });
              if (v) syncPulseWidget();
              else clearPulseWidget();
            }}
            last
          />
        )}
      </Group>

      <Group title={t('set.hazards')}>
        <SwitchRow testID="set-anon-publish" icon="warning" tint={palette.warn} label={t('set.anonPublish')} value={s.anonPublish} onChange={(v) => set({ anonPublish: v })} />
        <SwitchRow testID="set-anon-receive" icon="warning" tint={palette.warn} label={t('set.anonReceive')} value={s.anonReceive} onChange={(v) => set({ anonReceive: v })} last={!s.hazardAlerts} />
        {s.hazardAlerts &&
          ROAD_WARN_KINDS.map((k, i) => (
            <SwitchRow
              key={k}
              testID={`set-roadwarn-${k}`}
              icon="warning"
              tint={palette.warn}
              label={t(`set.roadWarn.${k}`)}
              value={s.roadWarn?.[k] !== false}
              onChange={(v) => set({ roadWarn: { ...s.roadWarn, [k]: v } })}
              last={i === ROAD_WARN_KINDS.length - 1}
            />
          ))}
      </Group>

      {canOverlay && (
        <Group>
          <SwitchRow testID="set-nav-overlay" icon="eye" tint={palette.brand} label={t('set.navOverlay')} value={s.navOverlay} onChange={(v) => set({ navOverlay: v })} />
          <ListRow
            testID="set-overlay"
            icon="eye"
            tint={palette.brand}
            label={t('set.overlay')}
            value={overlayOk ? t('set.overlayOn') : t('set.overlayOff')}
            onPress={() => void platform.navOverlay.requestPermission()}
          />
          {platform.alertBubble.available() && (
            <SwitchRow
              testID="set-alert-bubble"
              icon="warning"
              tint={palette.brand}
              label={t('set.alertBubble')}
              value={s.alertBubble && overlayOk}
              onChange={(v) => {
                set({ alertBubble: v });
                if (v && !platform.alertBubble.canDraw()) platform.alertBubble.requestPermission();
              }}
            />
          )}
          <ListRow
            testID="set-nav-status"
            icon="car"
            tint={palette.brand}
            label={t('set.navStatus')}
            value={navStatusOk ? t('set.navStatusOn') : t('set.navStatusOff')}
            onPress={() => void platform.externalNavStatus.requestAccess()}
            last={musicApps.length === 0}
          />
          {musicApps.length > 0 && (
            <ListRow
              testID="set-music-app"
              icon="volume"
              tint={palette.brand}
              label={t('set.musicApp')}
              value={musicApps.find((a) => a.pkg === musicApp)?.label ?? t('set.musicAuto')}
              onPress={cycleMusic}
              last
            />
          )}
        </Group>
      )}
    </KeyboardScroll>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  inLabel: { fontSize: 13, fontWeight: '600' },
});
