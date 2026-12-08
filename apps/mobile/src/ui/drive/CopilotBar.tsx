import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { COPILOT } from '@crewmap/shared/companions';
import { lang, t } from '@crewmap/shared/i18n';
import { formatDistance } from '@crewmap/shared/units';
import { engine } from '../../core/engine';
import { useCopilot } from '../../core/copilotGate';
import { useApp } from '../../core/store';
import { Bouncy, Icon, type IconName } from '../kit';
import { elevation, hit, radius, space, type as typo, useTheme } from '../theme';
import { useFriendContext } from './DriveHud';
import { noticePolicy } from './driveUx';
import { WalkieButton } from './WalkieButton';

const NOTICE_MS = 5000;

/** Re-render once when `at + ms` passes (transient banners; no interval). */
function useExpired(at: number | null, ms: number): boolean {
  const [, bump] = useState(0);
  useEffect(() => {
    if (at === null) return;
    const left = at + ms - Date.now();
    if (left <= 0) return;
    const id = setTimeout(() => bump((n) => n + 1), left + 50);
    return () => clearTimeout(id);
  }, [at, ms]);
  return at === null || Date.now() - at > ms;
}

/**
 * Same-car co-pilot (D107): the "Riding with <name>?" offer (deferred right before a turn, lapses after
 * `COPILOT.promptMs`, which counts as a dismiss), short notices, and on the driver's phone the stop a passenger suggested.
 */
export function CopilotPrompt() {
  const th = useTheme();
  const router = useRouter();
  const prompt = useCopilot((s) => s.prompt);
  const notice = useCopilot((s) => s.notice);
  const stop = useCopilot((s) => s.stop);
  const ctx = useFriendContext();
  const nearTurn = useApp((s) => {
    const d = s.nav?.progress?.next?.distanceM;
    return d != null && d < 250 ? 0 : null;
  });
  const promptGone = useExpired(prompt?.at ?? null, COPILOT.promptMs);
  const noticeGone = useExpired(notice?.at ?? null, NOTICE_MS);
  useEffect(() => {
    if (prompt && promptGone) engine.copilot.dismiss();
  }, [prompt, promptGone]);
  const policy = noticePolicy('groupDrive', ctx, nearTurn);
  const showPrompt = !!prompt && !promptGone && policy !== 'defer' && policy !== 'drop';
  const card = [styles.card, { backgroundColor: th.card, borderColor: th.border }, elevation.high];
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      {showPrompt && (
        <View testID="copilot-prompt" style={card}>
          <Icon name="users" size={20} color={th.text} />
          <Text style={[typo.body, styles.grow, { color: th.text }]} numberOfLines={1}>
            {t('cp.prompt', { name: prompt.name })}
          </Text>
          <Bouncy testID="copilot-yes" accessibilityLabel={t('cp.yes')} onPress={() => void engine.copilot.accept()} style={[styles.btn, { backgroundColor: th.accent }]}>
            <Text style={[typo.body, { color: th.onAccent }]}>{t('cp.yes')}</Text>
          </Bouncy>
          <Bouncy testID="copilot-no" accessibilityLabel={t('cp.no')} onPress={() => engine.copilot.dismiss()} style={styles.btn}>
            <Icon name="close" size={20} color={th.textSoft} />
          </Bouncy>
        </View>
      )}
      {stop && (
        <View testID="copilot-stop-card" style={card}>
          <Icon name="store" size={20} color={th.text} />
          <Text style={[typo.body, styles.grow, { color: th.text }]} numberOfLines={1}>
            {stop.name}
          </Text>
          <Bouncy
            testID="copilot-stop-go"
            accessibilityLabel={t('bestStop.go')}
            onPress={() => {
              const st = useApp.getState();
              if (st.freeDrive || st.nav?.active) {
                engine.copilot.dismissStop();
                router.push({ pathname: '/route', params: { name: stop.name, lat: String(stop.lat), lng: String(stop.lng) } });
              } else {
                void engine.copilot.goToStop();
              }
            }}
            style={[styles.btn, { backgroundColor: th.accent }]}
          >
            <Text style={[typo.body, { color: th.onAccent }]}>{t('bestStop.go')}</Text>
          </Bouncy>
          <Bouncy testID="copilot-stop-dismiss" accessibilityLabel={t('cp.no')} onPress={() => engine.copilot.dismissStop()} style={styles.btn}>
            <Icon name="close" size={20} color={th.textSoft} />
          </Bouncy>
        </View>
      )}
      {notice && !noticeGone && (
        <View testID="copilot-notice" style={card} pointerEvents="none">
          <Text style={[typo.small, { color: th.text }]} numberOfLines={1}>
            {notice.text}
          </Text>
        </View>
      )}
    </View>
  );
}

/** Passenger's one-row bar: flag a spot, queue a song, suggest a stop, leave. Shown only while I ride as a passenger. */
export function CopilotBar() {
  const th = useTheme();
  const router = useRouter();
  const passenger = useCopilot((s) => s.role === 'passenger');
  const name = useCopilot((s) => s.peerName);
  // Next maneuver distance in 100 m steps: re-renders at most when the bucket changes.
  const nextM = useCopilot((s) => (s.sync?.nx ? Math.round(s.sync.nx.m / 100) * 100 : null));
  if (!passenger) return null;
  const actions: { id: string; icon: IconName; label: string; run: () => void }[] = [
    { id: 'copilot-flag', icon: 'alert', label: t('cp.flag'), run: () => void engine.copilot.flag('brake') },
    { id: 'copilot-dest', icon: 'route', label: t('cp.modifyDir'), run: () => router.push('/search') },
    { id: 'copilot-song', icon: 'volume', label: t('cp.song'), run: () => router.push('/music') },
    { id: 'copilot-stop', icon: 'store', label: t('cp.stop'), run: () => void engine.copilot.suggestStop() },
    { id: 'copilot-leave', icon: 'close', label: t('cp.leave'), run: () => void engine.copilot.leave() },
  ];
  return (
    <View testID="copilot-bar" style={[styles.bar, { backgroundColor: th.card, borderColor: th.border }, elevation.high]}>
      <Text style={[typo.small, styles.grow, { color: th.text }]} numberOfLines={1}>
        {t('cp.with', { name })}
        {nextM !== null ? ` · ${formatDistance(nextM, lang())}` : ''}
      </Text>
      <WalkieButton inCopilotBar />
      {actions.map((a) => (
        <Bouncy key={a.id} testID={a.id} accessibilityLabel={a.label} onPress={a.run} style={styles.icon}>
          <Icon name={a.icon} size={22} color={th.text} />
        </Bouncy>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: space(2) },
  card: { borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: space(2), padding: space(2), maxWidth: 360 },
  grow: { flexShrink: 1 },
  btn: { minHeight: hit, minWidth: hit, borderRadius: radius.m, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space(3) },
  bar: { borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: space(1), paddingLeft: space(3), maxWidth: 380 },
  icon: { minHeight: hit, minWidth: hit, alignItems: 'center', justifyContent: 'center' },
});
