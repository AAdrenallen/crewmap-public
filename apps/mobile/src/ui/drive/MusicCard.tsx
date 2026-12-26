import { useEffect, useRef, useState } from 'react';
import { Animated, AppState, Image, PanResponder, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { platform, type MediaAction, type NowPlaying } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { elevation, useTheme } from '../theme';
import { useApp } from '../../core/store';
import { MusicIcon, type MusicGlyph } from './MusicIcons';
import { useMusicUi } from './musicState';

/** Above this speed the pill drops art and text (icon-only); it expands again below it minus the hysteresis. */
export const MUSIC_COLLAPSE_KMH = 25;
export const MUSIC_EXPAND_HYSTERESIS_KMH = 5;
const TARGET = 60;

export interface MusicCardProps {
  /** Current speed; drives the auto-collapse (reads live GPS speed from store when omitted so Home stays calm). */
  speedKmh?: number;
  /** Force icon-only (e.g. tight landscape HUD). */
  collapsed?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Subscribes to the active media session while foregrounded (pauses in background so album art isn't decoded with screen off). */
export function useNowPlaying(): NowPlaying | null {
  const [np, setNp] = useState<NowPlaying | null>(null);
  useEffect(() => {
    let off: (() => void) | null = null;
    const start = () => {
      if (off) return;
      off = platform.media.onChange((next) => setNp(platform.media.hasAccess() ? next : null));
      setNp(platform.media.hasAccess() ? platform.media.current() : null);
    };
    const stop = () => {
      off?.();
      off = null;
    };
    if (AppState.currentState === 'active') start();
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        start();
        setNp(platform.media.hasAccess() ? platform.media.current() : null);
      } else stop();
    });
    return () => {
      sub.remove();
      stop();
    };
  }, []);
  return np;
}

/** Pure: collapse state with hysteresis. */
export function musicCollapsed(speedKmh: number, wasCollapsed: boolean): boolean {
  return wasCollapsed ? speedKmh > MUSIC_COLLAPSE_KMH - MUSIC_EXPAND_HYSTERESIS_KMH : speedKmh > MUSIC_COLLAPSE_KMH;
}

/**
 * Compact now-playing bubble in navigation:
 * - Tapping track info opens the comfortable in-app slide-in MusicDrawer (never 50/50 split-screen!).
 * - Swiping left shrinks the bubble into a compact floating circle (tap circle to expand back).
 * - Swiping right hides the music bubble (and music button) for the rest of the drive.
 * - Hidden while MusicDrawer is open so controls are never duplicated.
 */
export function MusicCard({ speedKmh: speedProp, collapsed, style, testID = 'music-card' }: MusicCardProps) {
  const th = useTheme();
  // 3-state speed hysteresis band so 1 km/h jitter doesn't re-render MusicCard at 1 Hz.
  const liveSpeedKmh = useApp((s) => {
    if (speedProp !== undefined) return 0;
    const v = (s.fix?.speed ?? 0) * 3.6;
    return v > MUSIC_COLLAPSE_KMH ? 30 : v > MUSIC_COLLAPSE_KMH - MUSIC_EXPAND_HYSTERESIS_KMH ? 23 : 0;
  });
  const speedKmh = speedProp ?? liveSpeedKmh;
  const np = useNowPlaying();
  const drawerOpen = useMusicUi((st) => st.drawerOpen);
  const cardMode = useMusicUi((st) => st.cardMode);
  const openDrawer = useMusicUi((st) => st.openDrawer);
  const shrinkCard = useMusicUi((st) => st.shrinkCard);
  const dismissCard = useMusicUi((st) => st.dismissCard);
  const restoreCard = useMusicUi((st) => st.restoreCard);
  const [auto, setAuto] = useState(false);

  const tx = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(1)).current;
  const modeRef = useRef(cardMode);
  modeRef.current = cardMode;

  useEffect(() => setAuto((c) => musicCollapsed(speedKmh, c)), [speedKmh]);
  useEffect(() => {
    if (cardMode !== 'hidden') {
      tx.setValue(0);
      scale.setValue(0.86);
      Animated.spring(scale, { toValue: 1, useNativeDriver: true, friction: 7, tension: 110 }).start();
    }
  }, [cardMode, tx, scale]);

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderMove: (_, g) => {
        // In circle mode only allow swiping right (to hide for drive) with slight rubber-band left.
        const dx = modeRef.current === 'circle' ? Math.max(-18, g.dx) : g.dx;
        tx.setValue(dx);
      },
      onPanResponderRelease: (_, g) => {
        // Swipe right → hide music for the rest of the drive (require positive displacement so lift-rebound on left swipe never dismisses).
        if (g.dx > 48 || (g.dx > 12 && g.vx > 0.58)) {
          platform.haptics.play('select');
          Animated.timing(tx, { toValue: 300, duration: 170, useNativeDriver: true }).start(({ finished }) => {
            if (finished) dismissCard();
          });
          return;
        }
        // Swipe left (from full pill) → shrink into small floating circle.
        if (modeRef.current === 'full' && (g.dx < -42 || (g.dx < -12 && g.vx < -0.52))) {
          platform.haptics.play('select');
          Animated.timing(tx, { toValue: -36, duration: 110, useNativeDriver: true }).start(({ finished }) => {
            if (finished) shrinkCard();
          });
          return;
        }
        Animated.spring(tx, { toValue: 0, useNativeDriver: true, friction: 7 }).start();
      },
      onPanResponderTerminate: () => {
        Animated.spring(tx, { toValue: 0, useNativeDriver: true, friction: 7 }).start();
      },
    }),
  ).current;

  if (!np || drawerOpen || cardMode === 'hidden') return null;

  if (cardMode === 'circle') {
    return (
      <Animated.View
        {...pan.panHandlers}
        testID={`${testID}-circle`}
        style={[
          s.circleWrap,
          {
            backgroundColor: th.glass,
            borderColor: np.playing ? th.accent : th.separator,
            transform: [{ translateX: tx }, { scale }],
          },
          elevation.mid,
          style,
        ]}
      >
        <View style={s.circleInner}>
        <Pressable
          testID="music-circle-expand"
          accessibilityRole="button"
          accessibilityLabel={t('music.open')}
          onPress={() => {
            platform.haptics.play('select');
            restoreCard();
          }}
          style={s.circleBtn}
        >
          {np.art ? (
            <Image source={{ uri: np.art }} style={s.circleArt} />
          ) : (
            <MusicIcon name="note" size={24} color={np.playing ? th.accent : th.text} />
          )}
        </Pressable>
        </View>
      </Animated.View>
    );
  }

  const small = collapsed ?? auto;
  const act = (a: MediaAction) => {
    if (!platform.media.control(a)) openDrawer();
  };
  const btn = (glyph: MusicGlyph, label: string, onPress: () => void, onLongPress?: () => void, id?: string) => (
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [s.btn, pressed && { backgroundColor: th.separator }]}
    >
      <MusicIcon name={glyph} size={30} color={th.text} />
    </Pressable>
  );

  return (
    <Animated.View
      {...pan.panHandlers}
      testID={testID}
      style={[
        s.pill,
        { backgroundColor: th.glass, borderColor: th.separator, transform: [{ translateX: tx }, { scale }] },
        elevation.mid,
        style,
      ]}
    >
      {!small && (
        <Pressable accessibilityRole="button" accessibilityLabel={t('music.open')} onPress={openDrawer} style={s.info}>
          {np.art ? (
            <Image source={{ uri: np.art }} style={s.art} />
          ) : (
            <View style={[s.art, s.artEmpty, { backgroundColor: th.separator }]}>
              <MusicIcon name="note" size={22} color={th.textSoft} />
            </View>
          )}
          <View style={s.text}>
            <Text numberOfLines={1} style={[s.title, { color: th.text }]}>
              {np.title ?? np.app ?? ''}
            </Text>
            {np.artist ? (
              <Text numberOfLines={1} style={[s.artist, { color: th.textSoft }]}>
                {np.artist}
              </Text>
            ) : null}
          </View>
        </Pressable>
      )}
      {btn(np.playing ? 'pause' : 'play', t(np.playing ? 'music.pause' : 'music.play'), () => act('toggle'), undefined, 'music-toggle')}
      {btn(
        'next',
        t('music.next'),
        () => act(np.canNext ? 'next' : 'toggle'),
        () => (np.canNextPlaylist ? act('nextPlaylist') : openDrawer()),
        'music-next',
      )}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: TARGET / 2 + 6,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 5,
    gap: 2,
    maxWidth: 340,
  },
  info: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minHeight: TARGET, paddingRight: 4 },
  art: { width: 46, height: 46, borderRadius: 23 },
  artEmpty: { alignItems: 'center', justifyContent: 'center' },
  text: { marginLeft: 9, flexShrink: 1, maxWidth: 155 },
  title: { fontSize: 15, fontWeight: '700' },
  artist: { fontSize: 12.5, marginTop: 1 },
  btn: { width: TARGET, height: TARGET, borderRadius: TARGET / 2, alignItems: 'center', justifyContent: 'center' },
  circleWrap: {
    width: 54,
    height: 54,
    borderRadius: 27,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleInner: { width: '100%', height: '100%', borderRadius: 25, overflow: 'hidden' },
  circleBtn: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  circleArt: { width: 46, height: 46, borderRadius: 23 },
});
