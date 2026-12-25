import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useRouter } from 'expo-router';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { ROAD_WARN_KINDS } from '@crewmap/shared/navigation';
import { useDashcam } from '../../core/dashcam';
import { engine } from '../../core/engine';
import { ghostStop } from '../../core/ghost';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { Icon } from '../../ui/kit';
import { Fold, Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';
import { useTheme } from '../../ui/theme';

export default function DrivingSettings() {
  const router = useRouter();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  const canOverlay = platform.os === 'android';
  const [overlayOk, setOverlayOk] = useState(false);
  const [navStatusOk, setNavStatusOk] = useState(false);
  const [musicApps, setMusicApps] = useState<{ pkg: string; label: string }[]>([]);
  const [musicApp, setMusicApp] = useState<string | null>(null);
  const kindsOn = ROAD_WARN_KINDS.filter((k) => s.roadWarn?.[k] !== false).length;

  // Pothole detection is offered only once a detection model ships and loads (none passes the ship gate yet).
  const dashcamModel = useDashcam((x) => x.modelReady);
  const dashcamActive = useDashcam((x) => x.active);
  const dashcamFps = useDashcam((x) => x.fps);
  const dashcamReason = useDashcam((x) => x.pausedReason);

  const pickMusic = (pkg: string | null) => {
    engine.musicQueues.setPlayerApp(pkg);
    setMusicApp(pkg);
  };

  useEffect(() => {
    let live = true;
    const cancel = afterTransition(() => {
      if (!live) return;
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
    <Page title={t('set.sub.driving')}>
      <Group>
        <SwitchRow testID="set-hazards" label={t('set.hazardAlerts')} value={s.hazardAlerts} onChange={(v) => set({ hazardAlerts: v })} />
        {s.hazardAlerts && (
          <Fold testID="set-hazards-checklist" label={t('set.alertKinds')} value={`${kindsOn}/${ROAD_WARN_KINDS.length}`}>
            {ROAD_WARN_KINDS.map((k) => (
              <SwitchRow key={k} testID={`set-roadwarn-${k}`} label={t(`set.roadWarn.${k}`)} value={s.roadWarn?.[k] !== false} onChange={(v) => set({ roadWarn: { ...s.roadWarn, [k]: v } })} />
            ))}
          </Fold>
        )}
        <SwitchRow testID="set-anon-receive" label={t('set.anonReceive')} value={s.anonReceive} onChange={(v) => set({ anonReceive: v })} />
        <SwitchRow testID="set-anon-publish" label={t('set.anonPublish')} value={s.anonPublish} onChange={(v) => set({ anonPublish: v })} />
        {dashcamModel && <SwitchRow testID="set-dashcam" label={t('dashcam.enable')} value={s.dashcamEnabled} onChange={(v) => set({ dashcamEnabled: v })} />}
        {dashcamModel && s.dashcamEnabled && (
          <ListRow
            testID="set-sub-dashcam"
            label={t('set.sub.dashcam')}
            value={dashcamActive ? t('dashcam.activeFps', { fps: dashcamFps }) : t(`dashcam.paused.${dashcamReason ?? 'off'}`)}
            onPress={() => router.push('/settings/dashcam')}
          />
        )}
      </Group>

      <Group title={t('set.routes')}>
        <SwitchRow testID="set-auto-faster" label={t('set.autoFaster')} value={s.autoSwitchFaster} onChange={(v) => set({ autoSwitchFaster: v })} />
        <SwitchRow testID="set-weather-route" label={t('set.weatherRoute')} value={s.weatherRoute} onChange={(v) => set({ weatherRoute: v })} />
        <SwitchRow testID="set-routines" label={t('set.routines')} value={s.routines} onChange={(v) => set({ routines: v })} />
        <SwitchRow
          testID="setting-ghost-rider"
          label={t('set.ghostRider')}
          value={s.ghostRider}
          onChange={(v) => {
            set({ ghostRider: v });
            if (!v) ghostStop();
          }}
        />
      </Group>

      {musicApps.length > 0 && (
        <Group>
          <Fold testID="set-music-app" label={t('set.musicApp')} value={musicApps.find((a) => a.pkg === musicApp)?.label ?? t('set.musicAuto')}>
            {[{ pkg: null, label: t('set.musicAuto') }, ...musicApps].map((a) => (
              <ListRow
                key={a.pkg ?? 'auto'}
                testID={`set-music-app-${a.pkg ?? 'auto'}`}
                label={a.label}
                onPress={() => pickMusic(a.pkg)}
                right={musicApp === a.pkg ? <Icon name="check" size={18} color={th.accent} /> : <></>}
              />
            ))}
          </Fold>
        </Group>
      )}

      {canOverlay && (
        <Group title={t('set.otherApps')}>
          <SwitchRow testID="set-nav-overlay" label={t('set.navOverlay')} value={s.navOverlay} onChange={(v) => set({ navOverlay: v })} />
          {platform.alertBubble.available() && (
            <SwitchRow
              testID="set-alert-bubble"
              label={t('set.alertBubble')}
              value={s.alertBubble && overlayOk}
              onChange={(v) => {
                set({ alertBubble: v });
                if (v && !platform.alertBubble.canDraw()) platform.alertBubble.requestPermission();
              }}
            />
          )}
          <ListRow testID="set-overlay" label={t('set.overlayPermission')} value={overlayOk ? t('set.overlayOn') : t('set.overlayOff')} onPress={() => void platform.navOverlay.requestPermission()} />
          <ListRow testID="set-nav-status" label={t('set.navStatus')} value={navStatusOk ? t('set.navStatusOn') : t('set.navStatusOff')} onPress={() => void platform.externalNavStatus.requestAccess()} />
        </Group>
      )}
    </Page>
  );
}
