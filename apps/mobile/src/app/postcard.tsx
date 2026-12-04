import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Share, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DEFAULT_AVATAR, DEFAULT_CAR } from '@crewmap/shared/avatar';
import type { PostcardScene } from '@crewmap/shared/trips';
import { formatKm, formatMinutes } from '@crewmap/shared/units';
import { lang, t } from '@crewmap/shared/i18n';
import { loadPostcard, type PostcardSource } from '../core/postcard';
import { useMemories } from '../core/memories';
import { afterTransition } from '../ui/afterTransition';
import { Bouncy, EmptyState, Icon, ScreenHeader, Toast } from '../ui/kit';
import { Glyph } from '../ui/charts';
import { memoryDate, usePeople } from '../ui/memories/memoryUi';
import { PostcardDiorama3D } from '../ui/trips/PostcardDiorama3D';
import { useAppActive } from '../ui/useActiveInterval';
import { useReduceMotion } from '../ui/useReduceMotion';
import { elevation, font, radius, type, useTheme } from '../ui/theme';

/** 3D postcard trip replay (D112): a 10 s 3D tabletop diorama with each crewmate's actual 3D ride model. */
export default function Postcard() {
  const p = useLocalSearchParams<{ trip?: string; from?: string; with?: string }>();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const l = lang();
  const reduce = useReduceMotion();
  const active = useAppActive();
  const [scene, setScene] = useState<PostcardScene | null | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [done, setDone] = useState(false);
  const [restartSeq, setRestartSeq] = useState(0);
  const [focused, setFocused] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const src = useMemo<PostcardSource | null>(() => {
    if (p.trip) return { trip: p.trip };
    const from = Number(p.from);
    return Number.isFinite(from) && from > 0 ? { from, with: (p.with ?? '').split(',').filter(Boolean) } : null;
  }, [p.trip, p.from, p.with]);

  // A convoy can end before my drive is saved: retry when memories rebuild after a drive ends (only while empty).
  const memRev = useMemories((s) => s.rev);
  const waitRev = scene === null ? memRev : 0;
  useEffect(() => {
    if (!src) {
      setScene(null);
      return;
    }
    let live = true;
    const cancel = afterTransition(() => {
      void loadPostcard(src, memoryDate).then(
        (s) => {
          if (!live) return;
          setScene(s);
          setDone(!!(s && reduce));
          setPlaying(!!(s && !reduce));
          setRestartSeq((n) => n + 1);
        },
        () => live && setScene(null),
      );
    });
    return () => {
      live = false;
      cancel();
    };
  }, [src, reduce, waitRev]);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => {
        setFocused(false);
        setPlaying(false);
      };
    }, []),
  );

  const trackIds = useMemo(() => scene?.tracks.map((tr) => tr.id) ?? [], [scene]);
  const people = usePeople(trackIds);
  const cars = useMemo(
    () =>
      (scene?.tracks ?? []).map((tr) => ({
        id: tr.id,
        avatar: people[tr.id]?.avatar ?? DEFAULT_AVATAR,
        car: people[tr.id]?.car ?? DEFAULT_CAR,
      })),
    [scene, people],
  );

  const onFinish = useCallback(() => {
    setDone(true);
    setPlaying(false);
  }, []);

  const share = async () => {
    if (!scene || busy) return;
    setBusy(true);
    setPlaying(false);
    try {
      const summary = `${scene.title} · ${formatKm(scene.stats.distM / 1000, l)} · ${formatMinutes(scene.stats.durS)}${
        scene.stats.topTrack ? ` · 🎵 ${scene.stats.topTrack}` : ''
      }`;
      await Share.share({ message: summary, title: scene.title });
    } catch {
      setToast(t('mem.shareFailed'));
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <View style={{ paddingHorizontal: 16 }}>
      <ScreenHeader title={t('postcard.title')} />
    </View>
  );
  if (scene === undefined) return <ActivityIndicator color={th.accent} style={{ flex: 1, backgroundColor: th.bg }} />;
  if (!scene)
    return (
      <View style={{ flex: 1, backgroundColor: th.bg, paddingTop: insets.top + 8 }}>
        {header}
        <EmptyState testID="postcard-empty" icon="car" title={t('postcard.notReady')} />
      </View>
    );

  return (
    <View style={{ flex: 1, backgroundColor: th.bg, paddingTop: insets.top + 8 }}>
      {header}
      <View style={[styles.frame, { marginBottom: insets.bottom + 16, backgroundColor: th.card }, elevation.high]}>
        <View style={styles.clip}>
          <PostcardDiorama3D
            scene={scene}
            cars={cars}
            playing={playing && active}
            focused={focused && active}
            initialProgress={reduce ? 1 : 0}
            restartSeq={restartSeq}
            onFinish={onFinish}
          />
        </View>
        <View style={[styles.pill, { backgroundColor: th.glass, borderColor: th.separator }]} testID="postcard-pill">
          <Bouncy
            testID="postcard-play"
            accessibilityRole="button"
            accessibilityLabel={playing ? t('trip.pause') : t('trip.play')}
            haptic="select"
            onPress={() => {
              if (!playing && done) {
                setDone(false);
                setRestartSeq((n) => n + 1);
              }
              setPlaying(!playing);
            }}
            style={[styles.play, { backgroundColor: th.accent }]}
          >
            <Glyph kind={playing ? 'pause' : 'play'} color={th.onAccent} size={20} />
          </Bouncy>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[type.body, font('bold'), { color: th.text }]} numberOfLines={1}>
              {scene.title}
            </Text>
            <Text style={[type.small, { color: th.textSoft, fontVariant: ['tabular-nums'] }]} numberOfLines={1}>
              {formatKm(scene.stats.distM / 1000, l)} · {formatMinutes(scene.stats.durS)}
            </Text>
            {scene.stats.topTrack && (
              <View style={[styles.song, { backgroundColor: th.bg }]} testID="postcard-song">
                <Icon name="volume" size={12} color={th.accent} />
                <Text style={[type.caption, { color: th.text, flexShrink: 1 }]} numberOfLines={1}>
                  {scene.stats.topTrack}
                </Text>
              </View>
            )}
          </View>
          <Bouncy testID="postcard-share" accessibilityRole="button" accessibilityLabel={t('postcard.share')} disabled={busy} onPress={() => void share()} style={styles.share}>
            <Icon name="share" size={22} color={th.text} />
          </Bouncy>
        </View>
      </View>
      {toast && <Toast testID="postcard-toast" message={toast} onPress={() => setToast(null)} style={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 24 }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, marginHorizontal: 16, marginTop: 8, borderRadius: radius.xl },
  clip: { flex: 1, borderRadius: radius.xl, overflow: 'hidden' },
  pill: { position: 'absolute', left: 12, right: 12, bottom: 12, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 8, paddingRight: 14, paddingVertical: 8 },
  play: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  song: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, maxWidth: '100%' },
  share: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
