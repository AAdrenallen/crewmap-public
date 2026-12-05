import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import { arrivalBounds, phaseText, shiftArrival, sortStatuses, type ConvergeStatus, type LeavePlan, type PhaseText } from '@crewmap/shared/meetup';
import { formatClock } from '@crewmap/shared/units';
import { engine } from '../../core/engine';
import { useConverge } from '../../core/converge';
import { useApp } from '../../core/store';
import { useNow } from '../friend/useNow';
import { Chip } from '../kit';
import { font, type, useTheme } from '../theme';

/** "Leave at 18:20" / "Leave in 4 min" / "~6 min late"… from a pure PhaseText. */
export function phaseLabel(p: PhaseText): string {
  const vars: Record<string, string> = {};
  if (p.min !== undefined) vars.min = String(p.min);
  if (p.time !== undefined) vars.time = `${p.approx ? '~' : ''}${formatClock(p.time)}`;
  return t(p.key, vars);
}

const tone = (p: PhaseText, th: ReturnType<typeof useTheme>) =>
  p.key === 'conv.late' || p.key === 'conv.onWayLate' ? th.danger : p.key === 'conv.leaveNow' || p.key === 'conv.leaveIn' ? th.accent : p.key === 'conv.arrived' ? th.ok : th.text;

/** My own line for a plan (used by pills and cards). */
export function useMyPlanText(id: string): { text: string; plan: LeavePlan; at: number } | null {
  const mine = useConverge((s) => s.mine[id]);
  const now = useNow(30_000, !!mine);
  if (!mine) return null;
  return { text: phaseLabel(phaseText(mine.plan, now, { self: true })), plan: mine.plan, at: mine.at };
}

/**
 * Arrive together (D115) inside a meet-up card: the arrival time (the organizer can move it), my own leave line, and
 * everyone else's phase. Members see phases and lateness only; the organizer also sees each member's leave time.
 */
export const ConvergeBlock = memo(function ConvergeBlock({ id, others }: { id: string; others: { who: string; s: ConvergeStatus | null }[] }) {
  const th = useTheme();
  const mine = useConverge((s) => s.mine[id]);
  const host = useConverge((s) => (s.host?.id === id ? s.host : null));
  const friends = useApp((s) => s.allFriends);
  const meId = useApp((s) => s.me?.deviceId);
  const now = useNow(30_000, true);
  const at = host?.at ?? mine?.at;
  if (at === undefined) return null;
  const myText = mine ? phaseText(mine.plan, now, { self: true }) : null;
  const shift = (deltaMin: number) => {
    if (!host) return;
    // Never earlier than the slowest drive at the pick allows from now, never past 12 h.
    const b = arrivalBounds([host.slowestS], Date.now());
    const next = shiftArrival(host.at, deltaMin, b);
    // An earlier-move that the clamp would push later is a no-op.
    if (deltaMin < 0 && next >= host.at) return;
    void engine.meetups.converge.setTime(next);
  };
  const list = sortStatuses(others.filter((o) => o.who !== meId && !!friends[o.who]).map((o) => ({ who: o.who, status: o.s })));
  return (
    <View style={styles.wrap} testID="conv-block">
      <View style={styles.row}>
        <Text testID="conv-arrive" style={[type.small, font('bold'), { color: th.textSoft, flex: 1 }]}>
          {t('conv.arrive', { time: formatClock(at) })}
        </Text>
        {host && (
          <View style={styles.chips}>
            <Chip testID="conv-minus5" label={t('conv.minus5')} onPress={() => shift(-5)} />
            <Chip testID="conv-plus5" label={t('conv.plus5')} onPress={() => shift(5)} />
            <Chip testID="conv-plus15" label={t('conv.plus15')} onPress={() => shift(15)} />
          </View>
        )}
      </View>
      {myText && (
        <Text testID="conv-mine" style={[type.headline, { color: tone(myText, th) }]}>
          {phaseLabel(myText)}
        </Text>
      )}
      {list.map((o) => {
        const p = o.status ? phaseText(o.status, now, { withTimes: !!host }) : ({ key: 'conv.notLeft' } as PhaseText);
        return (
          <View key={o.who} style={styles.row} testID={`conv-member-${friends[o.who]!.profile.name}`}>
            <Text style={[type.small, { color: th.text, flex: 1 }]} numberOfLines={1}>
              {friends[o.who]!.profile.name}
            </Text>
            <Text style={[type.small, font('bold'), { color: tone(p, th) }]}>{phaseLabel(p)}</Text>
          </View>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chips: { flexDirection: 'row', gap: 6 },
});
