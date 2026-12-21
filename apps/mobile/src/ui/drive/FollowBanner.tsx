import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { followProgress, followStatus, type FollowStatus } from '@crewmap/shared/navigation';
import { t } from '@crewmap/shared/i18n';
import { formatClock } from '@crewmap/shared/units';
import { engine } from '../../core/engine';
import { useDriveAlong } from '../../core/companions';
import { useApp } from '../../core/store';
import { Bouncy, Icon } from '../kit';
import { elevation, font, radius, type, useTheme } from '../theme';
import { useActiveInterval } from '../useActiveInterval';

const statusText = (s: FollowStatus): string =>
  s.kind === 'stopped' ? t('follow.stopped', { min: s.min }) : t(`follow.${s.kind}`);

/** "Following <name>": progress, ETA and how the drive is going (D93). Refreshes on each ETA update and every 30 s. */
export function FollowBanner() {
  const th = useTheme();
  const id = useDriveAlong((s) => s.following);
  const fl = useDriveAlong((s) => (s.following ? s.followLines[s.following] : undefined));
  const eta = useDriveAlong((s) => (s.following ? s.etaIn[s.following] : undefined));
  const friend = useApp((s) => (id ? s.allFriends[id] : undefined));
  const [now, setNow] = useState(Date.now());
  useActiveInterval(() => setNow(Date.now()), 30_000, !!id && !!fl);
  if (!id || !fl) return null;
  const p = friend?.presence;
  const status = followStatus({
    now,
    end: fl.end,
    line: fl.line,
    reroutedAt: fl.reroutedAt,
    pos: p ? { lat: p.lat, lng: p.lng, t: p.t, spd: p.spd ?? null } : null,
    stillSince: engine.companions.stillSinceOf(id),
  });
  const pct = Math.round(100 * (fl.end === 'arrived' ? 1 : followProgress(fl.lenM, eta?.remainingM ?? fl.lenM)));
  return (
    <View testID="follow-banner" style={[styles.box, { backgroundColor: th.glass, borderColor: th.separator }, elevation.mid]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.body, font('bold'), { color: th.text }]} numberOfLines={1}>
          {t('follow.title', { name: friend?.profile.name ?? '' })}
        </Text>
        <Text testID="follow-status" style={[type.caption, { color: th.textSoft }]} numberOfLines={1}>
          {[statusText(status), `${pct}%`, eta && !fl.end ? t('card.eta', { time: formatClock(eta.eta) }) : ''].filter(Boolean).join(' · ')}
        </Text>
        <View style={[styles.track, { backgroundColor: th.cardAlt }]}>
          <View style={[styles.fill, { width: `${pct}%`, backgroundColor: th.accent }]} />
        </View>
      </View>
      <Bouncy testID="follow-stop" accessibilityRole="button" accessibilityLabel={t('follow.stop')} hitSlop={13} onPress={() => engine.companions.follow(null)}>
        <Icon name="close" size={22} color={th.textSoft} />
      </Bouncy>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: radius.l, borderWidth: StyleSheet.hairlineWidth, padding: 12 },
  track: { height: 4, borderRadius: 2, overflow: 'hidden', marginTop: 4 },
  fill: { height: 4 },
});
