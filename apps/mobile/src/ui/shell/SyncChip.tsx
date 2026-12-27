import { useRef, useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import { syncState, trackDegraded, type SyncState } from '@crewmap/shared/shell';
import type { Crews } from '../../core/crews';
import { delayOutboxSize } from '../../core/outbox';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Icon } from '../kit';
import { useActiveInterval } from '../useActiveInterval';
import { radius, type, useTheme } from '../theme';

const POLL_MS = 3_000;

/** Home can render before engine.init has built the crews facade. */
const readConnectivity = () => {
  const c = (engine.crews as Crews | undefined)?.connectivity() ?? { started: false, queued: 0, relaysUp: 0, relaysTotal: 0, relays: [] as { url: string; up: boolean }[] };
  const locked = (engine.crews as Crews | undefined)?.lockedOutCrews?.() ?? [];
  const outbox = delayOutboxSize();
  return { ...c, queued: c.queued + outbox, lockedCount: locked.length };
};

function useSyncState(): SyncState | { kind: 'lockedOut'; n: number } {
  const online = useApp((s) => s.online);
  const [k, setK] = useState(readConnectivity);
  const [clock, setClock] = useState({ since: 0, now: 0 });
  const sinceRef = useRef(0);
  // Foreground only; keep the old object when nothing changed so the map does not re-render every poll.
  useActiveInterval(() => {
    const n = readConnectivity();
    setK((o) => (o.started === n.started && o.queued === n.queued && o.relaysUp === n.relaysUp && o.relaysTotal === n.relaysTotal && o.lockedCount === n.lockedCount ? o : n));
    // D143 grace period: only while the relays are thin does each poll refresh the clock (healthy polls cost no render).
    const now = Date.now();
    const next = trackDegraded(sinceRef.current, n, now);
    if (next || sinceRef.current) setClock({ since: next, now });
    sinceRef.current = next;
  }, POLL_MS);
  if (!online) return { kind: 'offline' };
  if (k.lockedCount > 0) return { kind: 'lockedOut', n: k.lockedCount };
  return syncState({ online, ...k, degradedSince: clock.since, now: clock.now });
}

/** Small status pill on the map, only while something is off (offline, relays down, updates waiting, crypto lockout). */
export function SyncChip({ style }: { style?: StyleProp<ViewStyle> }) {
  const th = useTheme();
  const st = useSyncState();
  if (!st) return null;
  const label =
    st.kind === 'lockedOut'
      ? t('sync.lockedOut')
      : st.kind === 'offline'
        ? t('sync.offline')
        : st.kind === 'reconnecting'
          ? t('sync.reconnecting')
          : st.kind === 'degraded'
            ? t('sync.degraded')
            : t('sync.queued', { n: st.n });
  const alert = st.kind === 'offline' || st.kind === 'lockedOut';
  return (
    <View testID="sync-chip" accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel={label} style={[styles.chip, { backgroundColor: th.glass, borderColor: th.separator }, style]}>
      <Icon name={alert ? 'alert' : 'link'} size={14} color={alert ? th.danger : th.textSoft} />
      <Text style={[type.caption, { color: alert ? th.danger : th.textSoft }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 3, minHeight: 26, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth },
});
