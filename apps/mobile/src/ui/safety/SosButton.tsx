import { useEffect, useRef } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { t } from '@crewmap/shared/i18n';
import { SOS } from '@crewmap/shared/safety';
import { cancelSos, startSos, useSos } from '../../core/sos';
import { Icon } from '../kit';
import { useTheme } from '../theme';

const SIZE = 48;

/**
 * SOS (D73, D77): a small round icon control, hold SOS.holdMs to send. The circle fills from the bottom while held;
 * releasing early cancels. Hidden while my SOS is on (the root banner then shows Stop).
 */
export function SosButton() {
  const mine = useSos((s) => s.mine);
  const th = useTheme();
  const fill = useSharedValue(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const bar = useAnimatedStyle(() => ({ height: `${fill.value * 100}%` }));
  if (mine) return null;
  const down = () => {
    fill.value = withTiming(1, { duration: SOS.holdMs, easing: Easing.linear });
    timer.current = setTimeout(() => {
      timer.current = null;
      fill.value = 0;
      void startSos();
    }, SOS.holdMs);
  };
  const up = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    cancelAnimation(fill);
    fill.value = withTiming(0, { duration: 150 });
  };
  return (
    <Pressable
      testID="sos-hold"
      accessibilityRole="button"
      accessibilityLabel={t('sos.hold')}
      accessibilityHint={t('sos.holdHint', { s: SOS.holdMs / 1000 })}
      onPressIn={down}
      onPressOut={up}
      hitSlop={4}
      style={[styles.box, { borderColor: th.danger, backgroundColor: `${th.danger}14` }]}
    >
      <Animated.View style={[styles.fill, { backgroundColor: `${th.danger}66` }, bar]} />
      <Icon name="shield" size={22} color={th.danger} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 1.5, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  tiny: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', opacity: 0.72 },
});

/**
 * Tiny discreet hold-to-send Silent SOS icon for the main screen (D109): hold SOS.holdMs to send an SOS to the crews
 * and crewmates permitted in SOS settings with zero sender-side sound, haptics or screen change. Hold again to cancel.
 */
export function SilentSosIcon() {
  const mine = useSos((s) => s.mine);
  const th = useTheme();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const down = () => {
    timer.current = setTimeout(() => {
      timer.current = null;
      if (useSos.getState().mine?.silent) void cancelSos();
      else void startSos({ silent: true });
    }, SOS.holdMs);
  };
  const up = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return (
    <Pressable
      testID="silent-sos-hold"
      accessibilityRole="button"
      accessibilityLabel={t('sos.silentHold')}
      accessibilityHint={t('sos.holdHint', { s: SOS.holdMs / 1000 })}
      onPressIn={down}
      onPressOut={up}
      hitSlop={8}
      style={[styles.tiny, { backgroundColor: th.glass }]}
    >
      <Icon name="shield" size={16} color={mine?.silent ? th.text : th.textSoft} />
    </Pressable>
  );
}
