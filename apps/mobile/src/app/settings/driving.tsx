import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { ROAD_WARN_KINDS } from '@crewmap/shared/navigation';
import { engine } from '../../core/engine';
import { deleteRegion, loadOffline, useOffline, wipeOfflinePacks } from '../../core/offlineMaps';
import { clearPulseWidget, pulseWidgetAvailable, syncPulseWidget } from '../../core/pulseWidget';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { KeyboardScroll, ScreenHeader } from '../../ui/kit';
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
  const [hazardsOpen, setHazardsOpen] = useState(false);
  const savedRegions = useOffline((x) => x.regions);
  const persistentMaps = savedRegions.filter((r) => !r.temporary);
  const roadWarnOnCount = ROAD_WARN_KINDS.filter((k) => s.roadWarn?.[k] !== false).length;

  const cycleMusic = () => {
    const order = [null, ...musicApps.map((a) => a.pkg)];
    const next = order[(order.indexOf(musicApp) + 1) % order.length] ?? null;
    engine.musicQueues.setPlayerApp(next);
    setMusicApp(next);
  };

  useEffect(() => {
    let live = true;
    const cancel = afterTransition(() => {
      if (!live) return;
      void loadOffline();
      setMusicApps(platform.media.installed());
      setMusicApp(platform.media.preferred());
      if (!canOverlay) return;
      setOverlayOk(platform.navOverlay.canDraw());
      setNavStatusOk(platform.externalNavStatus.hasAccess());
    });
    const offApps = platform.media.onAppsChange?.(setMusicApps);
    const sub = canOverlay
      ? AppState.addEventListener('change', (st) => {
          if (st !== 'active') return;
          const draw = platform.navOverlay.canDraw();
          setOverlayOk(draw);
          if (!draw && useApp.getState().settings.alertBubble) void engine.saveSettings({ alertBubble: false });
          setNavStatusOk(platform.externalNavStatus.hasAccess());
        })
      : null;
    return () => {
      live = false;
      cancel();
      offApps?.();
      sub?.remove();
    };
  }, [canOverlay]);

  return (
    <KeyboardScroll
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 18, paddingBottom: insets.bottom + 32 }}
    >
      <ScreenHeader title={t('set.sub.driving')} />

      <Group>
        <SwitchRow testID="set-auto-faster" icon="volume" tint={palette.pop} label={t('set.autoFaster')} value={s.autoSwitchFaster} onChange={(v) => set({ autoSwitchFaster: v })} />
        <SwitchRow testID="set-routines" icon="pin" tint={th.accent} label={t('set.routines')} value={s.routines} onChange={(v) => set({ routines: v })} />
        <SwitchRow testID="set-weather-route" icon="cloud" tint={th.accent} label={t('set.weatherRoute')} value={s.weatherRoute} onChange={(v) => set({ weatherRoute: v })} />
        <SwitchRow testID="setting-arrival-chip" icon="clock" tint={th.accent} label={t('chip.setting')} value={s.arrivalChip} onChange={(v) => set({ arrivalChip: v })} last={!pulseWidgetAvailable()} />
        {pulseWidgetAvailable() && (
          <SwitchRow
            testID="setting-crew-pulse"
            icon="users"
            tint={th.accent}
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

      <Group title={t('offline.title')}>
        <SwitchRow
          testID="set-keep-route-maps"
          icon="download"
          tint={th.accent}
          label={t('set.keepRouteMaps')}
          value={s.keepRouteMaps}
          onChange={(v) => set({ keepRouteMaps: v })}
          last={persistentMaps.length === 0}
        />
        {persistentMaps.map((r) => (
          <ListRow
            key={r.id}
            testID={`set-saved-map-${r.id}`}
            icon="trash"
            tint={th.danger}
            label={r.name}
            value={t('circle.remove')}
            onPress={() => void deleteRegion(r.id)}
          />
        ))}
        {persistentMaps.length > 0 && (
          <ListRow
            testID="set-delete-saved-maps"
            icon="trash"
            tint={th.danger}
            label={t('set.deleteSavedMaps', { n: persistentMaps.length })}
            onPress={() => void wipeOfflinePacks()}
            last
          />
        )}
      </Group>

      <Group>
        <ListRow
          testID="set-hazards-checklist"
          icon="warning"
          tint={palette.warn}
          label={t('set.hazards')}
          value={s.hazardAlerts ? `${roadWarnOnCount}/${ROAD_WARN_KINDS.length}` : t('nav.voiceOff')}
          onPress={() => setHazardsOpen((o) => !o)}
          last={!hazardsOpen}
        />
        {hazardsOpen && (
          <>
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
          </>
        )}
      </Group>

      {musicApps.length > 0 && (
        <Group>
          <ListRow
            testID="set-music-app"
            icon="volume"
            tint={th.accent}
            label={t('set.musicApp')}
            value={musicApps.find((a) => a.pkg === musicApp)?.label ?? t('set.musicAuto')}
            onPress={cycleMusic}
            last
          />
        </Group>
      )}

      {canOverlay && (
        <Group>
          <SwitchRow testID="set-nav-overlay" icon="eye" tint={th.accent} label={t('set.navOverlay')} value={s.navOverlay} onChange={(v) => set({ navOverlay: v })} />
          <ListRow
            testID="set-overlay"
            icon="eye"
            tint={th.accent}
            label={t('set.overlay')}
            value={overlayOk ? t('set.overlayOn') : t('set.overlayOff')}
            onPress={() => void platform.navOverlay.requestPermission()}
          />
          {platform.alertBubble.available() && (
            <SwitchRow
              testID="set-alert-bubble"
              icon="warning"
              tint={th.accent}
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
            tint={th.accent}
            label={t('set.navStatus')}
            value={navStatusOk ? t('set.navStatusOn') : t('set.navStatusOff')}
            onPress={() => void platform.externalNavStatus.requestAccess()}
            last
          />
        </Group>
      )}
    </KeyboardScroll>
  );
}
