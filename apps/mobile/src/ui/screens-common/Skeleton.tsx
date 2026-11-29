import { useEffect } from 'react';
import { type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useTheme } from '../theme';
import { useAppActive } from '../useActiveInterval';

/** Pulsing placeholder block. */
export function Skeleton({ width = '100%', height = 16, radius = 10, style }: { width?: DimensionValue; height?: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  const th = useTheme();
  const active = useAppActive();
  const o = useSharedValue(0.5);
  useEffect(() => {
    if (!active) return;
    o.value = withRepeat(withTiming(1, { duration: 800 }), -1, true);
    return () => cancelAnimation(o);
  }, [o, active]);
  const a = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[{ width, height, borderRadius: radius, backgroundColor: th.cardAlt }, a, style]} />;
}
