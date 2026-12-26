import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { type MediaOpenResult } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { elevation, useTheme } from '../theme';
import { useNowPlaying } from './MusicCard';
import { MusicIcon } from './MusicIcons';
import { useMusicUi } from './musicState';

export interface MusicButtonProps {
  /** Player to target; default: preferred → active session → first installed. */
  pkg?: string;
  /** Diameter in dp (≥ 64 while driving). */
  size?: number;
  onResult?: (r: MediaOpenResult) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** The music card is showing its title (stopped), so it already opens the drawer. */
  besideCard?: boolean;
}

/** Toggles the comfortable in-app slide-in music player & playlist drawer (never splits the screen 50/50!). */
export function MusicButton({ size = 64, style, testID = 'music-split', besideCard }: MusicButtonProps) {
  const th = useTheme();
  const drawerOpen = useMusicUi((st) => st.drawerOpen);
  const cardMode = useMusicUi((st) => st.cardMode);
  const toggleDrawer = useMusicUi((st) => st.toggleDrawer);
  const restoreCard = useMusicUi((st) => st.restoreCard);
  const playing = !!useNowPlaying();
  // The full card opens the drawer too: one music control at a time (D152).
  if (cardMode === 'hidden' || (besideCard && playing && cardMode === 'full' && !drawerOpen)) return null;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t('music.open')}
      accessibilityState={{ expanded: drawerOpen }}
      hitSlop={8}
      onPress={() => {
        restoreCard();
        toggleDrawer();
      }}
      style={({ pressed }) => [
        s.btn,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: drawerOpen ? th.accent : th.glass,
          borderColor: th.separator,
          opacity: pressed ? 0.75 : 1,
        },
        elevation.mid,
        style,
      ]}
    >
      <MusicIcon name="note" size={size * 0.44} color={drawerOpen ? th.onAccent : th.text} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  btn: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
