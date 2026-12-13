import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { MarkerView } from '@rnmapbox/maps';
import { t } from '@crewmap/shared/i18n';
import { useGhost } from '../../core/ghost';
import { useApp } from '../../core/store';
import { radius, useTheme } from '../theme';
import { useFrameHeading } from './mapBearing';
import { ParkedSprite } from './Sprites';

const ANCHOR = { x: 0.5, y: 0.6 };
const SIZE = 44;
/** The ghost reads as a faded copy of your own ride (D111). */
const GHOST_OPACITY = 0.45;

/** Personal-best ghost car, moved once a second by the navigation tick. */
export const GhostCar = memo(function GhostCar() {
  const enabled = useApp((s) => s.settings.ghostRider);
  const pos = useGhost((s) => (s.stage === 'armed' ? s.pos : null));
  const car = useApp((s) => s.me?.car ?? null);
  if (!enabled || !pos || !car) return null;
  return <GhostCarVisible lat={pos[0]} lng={pos[1]} heading={pos[2]} car={car} />;
});

const GhostCarVisible = memo(function GhostCarVisible({
  lat,
  lng,
  heading,
  car,
}: {
  lat: number;
  lng: number;
  heading: number;
  car: NonNullable<ReturnType<typeof useApp.getState>['me']>['car'];
}) {
  const th = useTheme();
  const frameHeading = useFrameHeading(heading);
  return (
    <MarkerView coordinate={[lng, lat]} allowOverlap allowOverlapWithPuck anchor={ANCHOR}>
      <View
        testID="ghost-car"
        collapsable={false}
        accessibilityLabel={t('ghost.marker')}
        pointerEvents="none"
        style={[styles.wrap, { backgroundColor: th.accentSoft, opacity: GHOST_OPACITY }]}
      >
        <ParkedSprite car={car} heading={frameHeading} bearing={0} size={SIZE} />
      </View>
    </MarkerView>
  );
});

const styles = StyleSheet.create({ wrap: { alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill } });
