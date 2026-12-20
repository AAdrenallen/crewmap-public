import { memo } from 'react';
import { Text } from 'react-native';
import { summarizeCrewPing } from '@crewmap/shared/companions';
import { t } from '@crewmap/shared/i18n';
import { useCrewPing } from '../core/crewPing';
import { useApp } from '../core/store';
import { type, useTheme } from './theme';

/** Shown for this long after a ping; the crew screen's 30 s clock hides it. */
const SHOW_MS = 5 * 60_000;

/**
 * What the last "Ping crew" really did (D139): delivered (acked) out of everyone, still waiting on a relay, who needs
 * an app update (got the data refresh only) and who could not be reached. Updates live as acks arrive.
 */
export const CrewPingSummary = memo(function CrewPingSummary({ crewId, now }: { crewId: string; now: number }) {
  const th = useTheme();
  const run = useCrewPing((s) => s.runs[crewId]);
  if (!run || now - run.at > SHOW_MS) return null;
  const s = summarizeCrewPing(run.peers);
  if (s.total === 0) return null;
  const names = (ids: string[]) => ids.map((id) => useApp.getState().allFriends[id]?.profile.name ?? '?').join(', ');
  const parts = [t('ping.delivered', { n: String(s.delivered), total: String(s.total) })];
  if (s.waiting) parts.push(t('ping.waiting', { n: String(s.waiting) }));
  if (s.old.length) parts.push(t('ping.old', { names: names(s.old) }));
  if (s.unreachable.length) parts.push(t('ping.unreach', { names: names(s.unreachable) }));
  return (
    <Text testID="crew-ping-summary" accessibilityLiveRegion="polite" style={[type.caption, { color: s.unreachable.length ? th.danger : th.textSoft }]}>
      {parts.join(' · ')}
    </Text>
  );
});
