import { memo, useRef } from 'react';
import { StyleSheet, Text } from 'react-native';
import { formatGhostDelta } from '@crewmap/shared/navigation';
import { t } from '@crewmap/shared/i18n';
import { ghostEnable, useGhost } from '../../core/ghost';
import { useApp } from '../../core/store';
import { Bouncy, Icon } from '../kit';
import { font, radius, type, useTheme } from '../theme';

/** Beside the ETA (D111): the one-tap "Ghost PB available" offer, then the ahead/behind pill while the ghost runs. */
export const GhostChip = memo(function GhostChip() {
  const th = useTheme();
  const enabled = useApp((s) => s.settings.ghostRider);
  const stage = useGhost((s) => s.stage);
  const deltaS = useGhost((s) => s.deltaS);
  const busy = useRef(false);
  if (!enabled) return null;
  if (stage === 'offer') {
    return (
      <Bouncy
        testID="ghost-enable-pill"
        accessibilityLabel={t('ghost.available')}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        onPress={() => {
          if (busy.current) return;
          busy.current = true;
          void ghostEnable().finally(() => {
            busy.current = false;
          });
        }}
        style={[styles.pill, { backgroundColor: th.accentSoft, borderColor: th.border }]}
      >
        <Icon name="ghost" size={18} color={th.accent} />
        <Text style={[type.caption, font('semibold'), { color: th.accent }]} numberOfLines={1}>
          {t('ghost.available')}
        </Text>
      </Bouncy>
    );
  }
  if (stage !== 'armed' || deltaS === null) return null;
  const color = deltaS >= 0 ? th.accent : th.warn;
  const text = formatGhostDelta(deltaS);
  return (
    <Bouncy
      testID="ghost-delta-pill"
      accessibilityLabel={t('ghost.delta', { delta: text })}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
      disabled
      style={[styles.pill, { backgroundColor: th.card, borderColor: color }]}
    >
      <Icon name="ghost" size={18} color={color} />
      <Text style={[type.caption, font('bold'), styles.num, { color }]}>{text}</Text>
    </Bouncy>
  );
});

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  num: { fontVariant: ['tabular-nums'] },
});
