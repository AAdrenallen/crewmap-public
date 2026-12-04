import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { WALKIE } from '@crewmap/shared/convoy';
import { t } from '@crewmap/shared/i18n';
import { useCompanionLive } from '../../core/companions';
import { useConvoyTopo } from '../../core/convoyTopo';
import { useCopilot } from '../../core/copilotGate';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { useWalkie, walkieNearby } from '../../core/walkie';
import { Bouncy, Icon } from '../kit';
import { elevation, hit, radius, space, type as typo, useTheme } from '../theme';

const NOTICE_MS = 3000;

/** Re-render once when the toast lapses (no interval). */
function useFresh(at: number | null): boolean {
  const [, bump] = useState(0);
  useEffect(() => {
    if (at === null) return;
    const left = at + NOTICE_MS - Date.now();
    if (left <= 0) return;
    const id = setTimeout(() => bump((n) => n + 1), left + 50);
    return () => clearTimeout(id);
  }, [at]);
  return at !== null && Date.now() - at <= NOTICE_MS;
}

/**
 * Walkie-horn pill (D110): hold to talk (≤ 4 s), tap for a horn. Shown while a convoy is active or a crewmate is
 * within 500 m. `inCopilotBar`: the passenger's copy; the HUD copy hides while I ride as a passenger (one at a time).
 */
export function WalkieButton({ size = hit, inCopilotBar = false }: { size?: number; inCopilotBar?: boolean }) {
  const th = useTheme();
  const enabled = useApp((s) => s.settings.walkieEnabled);
  const convoy = useCompanionLive((s) => !!s.convoy);
  const passenger = useCopilot((s) => s.role === 'passenger');
  const topo = useConvoyTopo((s) => s.topo);
  const near = useApp((s) => (!enabled || convoy || passenger !== inCopilotBar ? false : walkieNearby(s, topo)));
  const recording = useWalkie((s) => s.recording);
  const notice = useWalkie((s) => s.notice);
  const fresh = useFresh(notice?.at ?? null);
  if (!enabled || !(convoy || near) || passenger !== inCopilotBar) return null;
  const pill = { minWidth: size, height: inCopilotBar ? hit : size, borderRadius: radius.pill, backgroundColor: recording ? th.danger : th.card, borderColor: th.border };
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      {fresh && notice && (
        <View testID="walkie-toast" collapsable={false} pointerEvents="none" style={[styles.toast, { backgroundColor: th.card, borderColor: th.border }, elevation.high]}>
          <Text style={[typo.small, { color: th.text }]} numberOfLines={1}>
            {notice.text}
          </Text>
        </View>
      )}
      <Bouncy
        testID="walkie-hold"
        collapsable={false}
        accessibilityLabel={t('wk.hold')}
        haptic="select"
        delayLongPress={WALKIE.tapMs}
        onPress={() => void engine.walkie.honk()}
        onLongPress={() => void engine.walkie.begin()}
        onPressOut={() => void engine.walkie.end()}
        style={[styles.pill, pill, inCopilotBar ? null : elevation.high]}
      >
        <Icon name="wave" size={22} color={recording ? th.onAccent : th.text} />
        {!inCopilotBar && (
          <Text style={[typo.small, { color: recording ? th.onAccent : th.text }]} numberOfLines={1}>
            {recording ? t('wk.talking') : t('wk.label')}
          </Text>
        )}
      </Bouncy>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: space(1) },
  pill: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space(1), paddingHorizontal: space(3), borderWidth: StyleSheet.hairlineWidth },
  toast: { borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space(3), paddingVertical: space(1), maxWidth: 260 },
});
