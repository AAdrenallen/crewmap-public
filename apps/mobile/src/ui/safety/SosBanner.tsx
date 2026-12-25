import { useEffect } from 'react';
import { Alert, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { sosMuted, sosSenderEffects } from '@crewmap/shared/safety';
import { formatClock } from '@crewmap/shared/units';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { cancelSos, useSos } from '../../core/sos';
import { Icon } from '../kit';
import { promptSosMute } from './sosMute';
import { font, radius, space, type, useTheme } from '../theme';

/**
 * SOS over every screen, map included (D73): my own active SOS with a one-tap Stop, and each crewmate's SOS in red;
 * tapping one routes to their last position. Root-mounted, box-none so the map stays usable. Each alert has a mute
 * button (D80), labelled "Mute SOS from <name>" once that sender reaches the spam threshold.
 */
export function SosBanner() {
  const mine = useSos((s) => s.mine);
  const alerts = useSos((s) => s.alerts);
  // Mounted over every screen: follow friends only while an alert shows.
  const alerting = Object.keys(alerts).length > 0;
  const friends = useApp((s) => (alerting ? s.allFriends : null));
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const suggest = useSos((s) => s.suggest);
  const mutes = useApp((s) => s.settings.sosMutes);
  useSosDndPrompt();
  const list = Object.entries(alerts);
  const showMine = !!mine && sosSenderEffects(mine.silent).banner;
  if (!showMine && list.length === 0) return null;
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { paddingTop: insets.top + space(2), paddingHorizontal: space(3), gap: space(2) }]}>
      {showMine && mine && (
        <View style={[styles.box, { backgroundColor: th.danger }]}>
          <Icon name="shield" size={22} color="#fff" />
          <Text style={[type.headline, font('bold'), { color: '#fff', flex: 1 }]}>{t('sos.active', { time: formatClock(mine.until) })}</Text>
          <Pressable testID="sos-stop" accessibilityRole="button" onPress={() => void cancelSos()} style={[styles.stop, { borderColor: '#fff' }]}>
            <Text style={[type.headline, font('bold'), { color: '#fff' }]}>{t('sos.stop')}</Text>
          </Pressable>
        </View>
      )}
      {list.map(([id, a]) => {
        const name = friends?.[id]?.profile.name ?? '';
        const muted = sosMuted(mutes, id, Date.now());
        const go = () =>
          a.lat !== null && a.lng !== null
            ? router.push({ pathname: '/route', params: { name, lat: String(a.lat), lng: String(a.lng) } })
            : router.push(`/friend/${encodeURIComponent(id)}`);
        // Muted sender (D80): a small chip, never the full-width red card.
        if (muted)
          return (
            <Pressable key={id} testID="sos-alert-muted" accessibilityRole="button" accessibilityLabel={t('sos.alert', { name })} onPress={go} style={[styles.chip, { backgroundColor: th.card, borderColor: th.border }]}>
              <Icon name="bellOff" size={16} color={th.textSoft} />
              <Text numberOfLines={1} style={[type.body, { color: th.textSoft }]}>{name}</Text>
            </Pressable>
          );
        return (
          <Pressable key={id} testID="sos-alert" accessibilityRole="button" onPress={go} style={[styles.box, { backgroundColor: th.card, borderColor: th.danger, borderWidth: 2 }]}>
            <Icon name="shield" size={22} color={th.danger} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[type.headline, font('bold'), { color: th.danger }]}>{t('sos.alert', { name })}</Text>
              <Text style={[type.body, { color: th.text }]}>{t('sos.seen', { time: formatClock(a.t) })}</Text>
            </View>
            {(
              <Pressable
                testID="sos-mute"
                accessibilityRole="button"
                accessibilityLabel={t('sos.mute', { name })}
                onPress={() => promptSosMute(id, name)}
                hitSlop={8}
                style={styles.mute}
              >
                <Icon name="bellOff" size={20} color={th.danger} />
                {suggest[id] && <Text style={[type.body, font('bold'), { color: th.danger }]}>{t('sos.mute', { name })}</Text>}
              </Pressable>
            )}
            <Icon name="route" size={22} color={th.danger} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** First received SOS without DND access (D80): ask once, only while the app is in front. */
function useSosDndPrompt(): void {
  const pending = useSos((s) => s.dndPrompt);
  useEffect(() => {
    if (!pending || Platform.OS !== 'android') return;
    const ask = () => {
      if (AppState.currentState !== 'active' || !useSos.getState().dndPrompt) return;
      useSos.setState({ dndPrompt: false });
      if (useApp.getState().settings.sosDndAsked || platform.sosAlert.hasDndAccess()) return;
      void engine.saveSettings({ sosDndAsked: true });
      Alert.alert(t('sosSet.dnd'), undefined, [
        { text: t('sos.notNow'), style: 'cancel' },
        { text: t('sos.allow'), onPress: () => platform.sosAlert.requestDndAccess() },
      ]);
    };
    ask();
    const sub = AppState.addEventListener('change', ask);
    return () => sub.remove();
  }, [pending]);
}

const styles = StyleSheet.create({
  chip: { alignSelf: 'flex-end', flexDirection: 'row', alignItems: 'center', gap: space(1), paddingHorizontal: space(2), minHeight: 32, borderRadius: radius.m, borderWidth: 1, maxWidth: 160 },
  mute: { flexDirection: 'row', alignItems: 'center', gap: space(1), minHeight: 48, minWidth: 48, justifyContent: 'center' },
  box: { flexDirection: 'row', alignItems: 'center', gap: space(3), padding: space(3), borderRadius: radius.m },
  stop: { borderWidth: 2, borderRadius: radius.m, paddingHorizontal: space(4), paddingVertical: space(2), minHeight: 48, justifyContent: 'center' },
});
