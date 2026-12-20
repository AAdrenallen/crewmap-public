import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { t } from '@crewmap/shared/i18n';
import { formatAge } from '@crewmap/shared/units';
import { presenceFreshAt } from '@crewmap/shared/location';
import { seenCue, type SeenGlyph, type SeenLevel } from '@crewmap/shared/seenCue';
import { Icon, type IconName } from '../kitIcons';
import { type, useTheme } from '../theme';

const GLYPH_ICON: Record<Exclude<SeenGlyph, null>, IconName> = { car: 'car', walk: 'walk', run: 'walk', bike: 'motion' };
const COLOR: Record<SeenLevel, string> = { live: '#22A06B', recent: '#F5A524', stale: '#8A93A8', paused: '#8A93A8', never: '#8A93A8' };

/** D138: shape carries the level too (colour-blind safe): live = filled, recent = half, stale/never = hollow ring. */
function Dot({ level }: { level: SeenLevel }) {
  const c = COLOR[level];
  return (
    <Svg width={10} height={10} viewBox="0 0 10 10">
      <Circle cx={5} cy={5} r={4} fill={level === 'live' ? c : 'none'} stroke={c} strokeWidth={1.6} />
      {level === 'recent' && <Path d="M5 1a4 4 0 0 1 0 8z" fill={c} />}
    </Svg>
  );
}

type Props = {
  name: string;
  paused: boolean;
  pausedLabel: string;
  presence: { t: number; seen?: number; receivedAt?: number; act: string } | null | undefined;
  now: number;
};

/** Crew member row subtitle: dot + activity glyph + age (or paused). Re-renders only when its props change (parent ticks every 30 s via useNow). */
export const SeenCue = memo(function SeenCue({ name, paused, pausedLabel, presence, now }: Props) {
  const th = useTheme();
  const freshAt = presence ? presenceFreshAt(presence) : null;
  const cue = seenCue({ paused, freshAt, act: presence?.act ?? null, now });
  const text = cue.level === 'paused' ? pausedLabel : cue.showAge && freshAt !== null ? t('crew.seen', { age: formatAge(freshAt, now) }) : t('crew.neverSeen');
  const label = t('crew.cueA11y', { name, state: cue.level === 'paused' ? pausedLabel : t(`crew.cue.${cue.level}`), age: text });
  return (
    <View style={styles.row} accessible accessibilityLabel={label} testID={`seen-cue-${cue.level}`}>
      {cue.level === 'paused' ? <Icon name="ghost" size={12} color={th.textSoft} /> : <Dot level={cue.level} />}
      {cue.glyph && <Icon name={GLYPH_ICON[cue.glyph]} size={12} color={th.textSoft} />}
      <Text style={[type.caption, { color: th.textSoft }]} numberOfLines={1}>{text}</Text>
    </View>
  );
});

const styles = StyleSheet.create({ row: { flexDirection: 'row', alignItems: 'center', gap: 5 } });
