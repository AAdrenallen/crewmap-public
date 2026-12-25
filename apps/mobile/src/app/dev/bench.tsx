import { lazy, Suspense } from 'react';
import { useLocalSearchParams } from 'expo-router';

/** Also on in a production-mode bundle served to the dev client (`EXPO_PUBLIC_KIT_BENCH=1`), for real JS timings. */
const KitBench = __DEV__ || process.env.EXPO_PUBLIC_KIT_BENCH === '1' ? lazy(() => import('../../dev/kitBench').then((m) => ({ default: m.KitBench }))) : null;

/** Dev-only deep link: crewmapdev://dev/bench (?quick=1). Works without onboarding; release builds show nothing. */
export default function DevBench() {
  const { quick } = useLocalSearchParams<{ quick?: string }>();
  return (
    KitBench && (
      <Suspense fallback={null}>
        <KitBench quick={quick === '1'} />
      </Suspense>
    )
  );
}
