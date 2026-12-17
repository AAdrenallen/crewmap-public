import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { T } from '../../ui/kit';
import { useDevRouteGuard } from '../../ui/shell/devGate';
import { useTheme } from '../../ui/theme';

/**
 * Dev-only deep link for Maestro / emulator runs: crewmapdev://dev/replay?name=highway&speedup=20.
 * Renders nothing and does nothing in release builds.
 */
export default function DevReplay() {
  const { name, speedup } = useLocalSearchParams<{ name?: string; speedup?: string }>();
  const router = useRouter();
  const th = useTheme();
  const allowed = useDevRouteGuard();
  const [state, setState] = useState('');
  useEffect(() => {
    if (!__DEV__ || !name) return;
    if (name === 'ring') {
      router.replace('/');
      void import('../../core/ringPhone').then(({ startRing }) => startRing('dev', 'Alex'));
      return;
    }
    if (name === 'ghostOffer') {
      // Forces the ghost-PB offer chip into the ETA footer (layout checks).
      void import('../../core/ghost').then(({ useGhost }) => useGhost.setState({ stage: 'offer' }));
      return;
    }
    if (name === 'roadWarn') {
      // Fires one curve warning at the banner (flow 10): the real detector needs a specific road.
      router.replace('/');
      void import('../../core/roadWarnings').then(({ roadWarnings }) => {
        for (const l of roadWarnings.listeners) l({ id: 'dev-curve', kind: 'curve', alongM: 0, speedKph: 40, sharp: true, distanceM: 300 });
      });
      return;
    }
    setState(`replay ${name}`);
    router.replace('/');
    void import('../../core/devReplay').then(({ runReplay, stopReplay }) =>
      name === 'stop'
        ? stopReplay().then(() => setState('stopped'))
        : runReplay(name as Parameters<typeof runReplay>[0], Number(speedup ?? 20)).then(() => setState(`done ${name}`)),
    );
  }, [name, speedup, router]);
  if (!allowed) return null;
  return (
    <View style={{ flex: 1, backgroundColor: th.bg, padding: 24 }}>
      <T testID="dev-replay-state">{state}</T>
    </View>
  );
}
