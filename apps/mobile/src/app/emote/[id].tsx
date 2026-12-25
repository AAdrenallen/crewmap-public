import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withSpring, withTiming } from 'react-native-reanimated';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DRIVING_SAFE, EMOTE_EMOJI, EMOTE_LIMITS, HOLIDAY_PRESETS, type EmoteMessage, type EmotePreset } from '@crewmap/shared/emotes';
import { EMOTE_SUGGEST, emoteStreakDays, orderGrid, rankFavourites, recentChips, suggestEmotes, type FriendNow } from '@crewmap/shared/emoteSuggest';
import { agoParts, formatCountdown, startOfDay, type FriendEvent } from '@crewmap/shared/friend';
import { t } from '@crewmap/shared/i18n';
import { platform } from '@crewmap/platform';
import { engine } from '../../core/engine';
import { goBack } from '../../ui/goBack';
import { loadFriendLogs, logEmote, useFriendPrefs, type EmoteLogEntry } from '../../core/friendPrefs';
import { loadPins, togglePin, useEmotePins } from '../../core/emotePins';
import { muteForRide, setMuteAllForRide } from '../../core/rideMutes';
import { useApp } from '../../core/store';
import { Bouncy, Button, EmptyState, SectionLabel } from '../../ui/kit';
import { EmoteArt } from '../../ui/emotes/EmoteArt';
import { QuipSection } from '../../ui/emotes/QuipSection';
import { createHold } from '../../ui/emotes/holdRecord';
import { useNow } from '../../ui/friend/useNow';
import { useNotice } from '../../ui/useNotice';
import { useActiveInterval, useAppActive } from '../../ui/useActiveInterval';
import { font, palette, type, useTheme } from '../../ui/theme';
import { ScreenHeader } from '../../ui/screens-common/Layout';
import { Icon } from '../../ui/screens-common/Icon';

const NO_LOG: EmoteLogEntry[] = [];
const NO_EVENTS: FriendEvent[] = [];
const NO_PINS: string[] = [];
const CHIP_W = 124;
const HOME = /home|maison|дом/i;

interface SidePopItem {
  key: number;
  emoji: string;
  side: 'left' | 'right';
  yFrac: number;
  tilt: number;
  scale: number;
  soft: boolean;
}

/** Life360-style buoyant side-popping emoji that springs in from the left/right edge and fades out. */
function SidePopBubble({ item, screenH, onDone }: { item: SidePopItem; screenH: number; onDone: (k: number) => void }) {
  const prog = useSharedValue(0);
  useEffect(() => {
    const dur = item.soft ? 950 : 1250;
    prog.value = withTiming(1, { duration: dur, easing: Easing.linear });
    const tmr = setTimeout(() => onDone(item.key), dur + 40);
    return () => {
      clearTimeout(tmr);
      cancelAnimation(prog);
    };
  }, [item.key, item.soft, onDone, prog]);

  const style = useAnimatedStyle(() => {
    const tt = prog.value;
    const k = Math.min(1, tt / 0.24);
    const c = item.soft ? 0.3 : 1.7;
    const inK = 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2);
    const outK = tt > 0.72 ? (tt - 0.72) / 0.28 : 0;
    const travel = item.soft ? 46 : 74;
    const offset = travel * (1 - inK + outK * 0.85);
    const dx = item.side === 'left' ? -offset : offset;
    const dy = (item.soft ? 0 : Math.sin(tt * 10) * 5) - outK * 14;
    const opacity = Math.min(1, tt / 0.14) * (1 - outK) * (item.soft ? 0.82 : 1);
    const sc = item.scale * (item.soft ? 0.95 : 0.65 + 0.35 * inK);
    return {
      opacity,
      transform: [{ translateX: dx }, { translateY: dy }, { rotate: `${item.tilt * (1 - k * 0.4)}deg` }, { scale: sc }],
    };
  });

  const top = Math.round(screenH * item.yFrac);
  const edgeStyle = item.side === 'left' ? { left: 10 } : { right: 10 };
  return (
    <Animated.Text style={[styles.sidePop, edgeStyle, { top }, style]} allowFontScaling={false}>
      {item.emoji}
    </Animated.Text>
  );
}

/**
 * Emote wheel (also opened by tapping a friend's moving avatar). Custom clip: hold to record ≤ 5 s.
 * One vertical ScrollView is the sheet's only scroller (nestedScrollEnabled), so a drag anywhere scrolls the screen and
 * the formSheet expands instead of eating the gesture; rows inside scroll horizontally only.
 */
export default function EmotePicker() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const { width, height } = useWindowDimensions();
  const selfDriving = useApp((s) => s.driving || s.nav?.active === true);
  const [sidePops, setSidePops] = useState<SidePopItem[]>([]);
  const popSeq = useRef(0);
  const tapStreak = useRef<{ preset: EmotePreset | null; count: number; at: number }>({ preset: null, count: 0, at: 0 });
  const removeSidePop = useCallback((k: number) => {
    setSidePops((prev) => prev.filter((p) => p.key !== k));
  }, []);
  const spawnSidePops = useCallback(
    (emoji: string, streakCount: number, friendDriving: boolean) => {
      const reduced = selfDriving || friendDriving;
      const howMany = reduced ? 1 : Math.min(4, 1 + Math.floor(streakCount / 2));
      const added: SidePopItem[] = [];
      for (let i = 0; i < howMany; i++) {
        const key = ++popSeq.current;
        const side: 'left' | 'right' = (key + i) % 2 === 0 ? 'left' : 'right';
        const yFrac = 0.22 + ((key * 37 + i * 19) % 48) / 100;
        const tilt = (side === 'left' ? 1 : -1) * (8 + ((key * 13) % 14));
        const scale = reduced ? 0.85 : Math.min(1.25, 0.92 + streakCount * 0.04 + (i % 2) * 0.08);
        added.push({ key, emoji, side, yFrac, tilt, scale, soft: reduced });
      }
      setSidePops((prev) => [...prev.slice(-14), ...added]);
    },
    [selfDriving],
  );
  const friend = useApp((s) => s.allFriends[id]);
  const name = friend?.profile.name ?? '';
  const mutedUser = useApp((s) => s.rideMutes.users.includes(id));
  const mutedAll = useApp((s) => s.rideMutes.all);
  const history = useFriendPrefs((s) => s.emotes[id] ?? NO_LOG);
  const events = useFriendPrefs((s) => s.events[id] ?? NO_EVENTS);
  const pins = useEmotePins((s) => s.pins[id] ?? NO_PINS);
  const [cooldown, setCooldown] = useState(() => engine.emotes.cooldown(id));
  const [recording, setRecording] = useState(false);
  const [leftMs, setLeftMs] = useState<number>(EMOTE_LIMITS.maxClipMs);
  const [micT0, setMicT0] = useState<number | null>(null);
  useActiveInterval(() => setLeftMs(Math.max(0, EMOTE_LIMITS.maxClipMs - (Date.now() - (micT0 ?? Date.now())))), 100, micT0 !== null);
  const [failed, setFailed] = useState<EmoteMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [burst, setBurst] = useState<number>(1);
  const { notice, show } = useNotice('top');
  const now = useNow(60_000);
  const pulse = useSharedValue(1);
  const press = useSharedValue(1);
  const hold = useRef(createHold(() => engine.emotes.stopRecording()));
  const pulseStyle = useAnimatedStyle(() => ({ transform: [{ scale: pulse.value * press.value }] }));

  useActiveInterval(() => setCooldown(engine.emotes.cooldown(id)), 1000, cooldown > 0);
  const active = useAppActive();
  useEffect(() => {
    if (!active) {
      cancelAnimation(pulse);
      return;
    }
    pulse.value = recording ? withRepeat(withTiming(1.05, { duration: 450 }), -1, true) : withTiming(1, { duration: 150 });
    return () => cancelAnimation(pulse);
  }, [recording, pulse, active]);
  useEffect(() => {
    void loadFriendLogs(id).catch(() => undefined);
    void loadPins().catch(() => undefined);
  }, [id]);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack(router);
      return true;
    });
    return () => sub.remove();
  }, [router]);

  const driving = !!friend && engine.emotes.isDriving(id);
  const ctx = useMemo<FriendNow>(() => {
    const p = friend?.presence;
    const last = events[events.length - 1];
    const got = [...history].reverse().find((h) => !h.mine);
    return {
      driving,
      ...(p ? { battery: p.bat, charging: p.chg } : {}),
      moment: last ? { kind: last.kind, t: last.t, home: HOME.test(last.placeName) } : null,
      lastReceived: got ? { preset: got.preset, t: got.t } : null,
    };
  }, [friend?.presence, events, history, driving]);
  const suggested = useMemo(() => suggestEmotes(ctx, now), [ctx, now]);
  const favs = useMemo(() => rankFavourites(history, pins, now), [history, pins, now]);
  // Freeze grid order on screen open (only re-order when pins change) so buttons NEVER swap places under your finger!
  const pinsKey = pins.join(',');
  const [grid, setGrid] = useState<EmotePreset[]>(() => orderGrid(rankFavourites(history, pins, now)));
  const gridInit = useRef<string>(`${id}|${pinsKey}`);
  useEffect(() => {
    const nextKey = `${id}|${pinsKey}`;
    if (gridInit.current !== nextKey) {
      gridInit.current = nextKey;
      setGrid(orderGrid(rankFavourites(history, pins, Date.now())));
    }
  }, [id, pinsKey]);
  const recent = useMemo(() => recentChips(history), [history]);
  const streak = useMemo(() => emoteStreakDays(history, now, startOfDay), [history, now]);

  const deliverCustom = async (msg: EmoteMessage) => {
    setBusy(true);
    try {
      const ok = await engine.emotes.send(id, msg);
      void logEmote(id, { preset: msg.preset, mine: true, t: Date.now(), ok }).catch(() => undefined);
      setCooldown(engine.emotes.cooldown(id));
      setFailed(ok ? null : msg);
    } catch {
      setFailed(msg);
      void logEmote(id, { preset: msg.preset, mine: true, t: Date.now(), ok: false }).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  // Instant, zero-lag optimistic send: immediate haptic, Life360 gradual stacked sound, and side-popping emojis!
  const send = (preset: EmotePreset) => {
    if (cooldown > 0) return;
    const nowMs = Date.now();
    const cur = tapStreak.current;
    const nextCount = cur.preset === preset && nowMs - cur.at < 2000 ? cur.count + 1 : 1;
    tapStreak.current = { preset, count: nextCount, at: nowMs };
    const times = driving ? 1 : burst;
    platform.haptics.play('bounce');
    engine.emotes.playSendPreview(preset, nextCount);
    spawnSidePops(EMOTE_EMOJI[preset], nextCount, driving);
    void (async () => {
      try {
        let ok = true;
        for (let i = 0; i < times && ok; i++) {
          ok = await engine.emotes.send(id, { preset });
          void logEmote(id, { preset, mine: true, t: Date.now(), ok }).catch(() => undefined);
        }
        setCooldown(engine.emotes.cooldown(id));
        setFailed(ok ? null : { preset });
      } catch {
        setFailed({ preset });
        void logEmote(id, { preset, mine: true, t: Date.now(), ok: false }).catch(() => undefined);
      }
    })();
  };

  // Bouncy owns onPressIn/onPressOut for its spring, so the hold-to-record button uses a plain Pressable.
  const recordStart = async () => {
    press.value = withSpring(0.95);
    hold.current.press();
    setRecording(true);
    setLeftMs(EMOTE_LIMITS.maxClipMs);
    try {
      const clip = await engine.emotes.recordClip(() => {
        hold.current.started();
        // The countdown starts when the microphone really does.
        const t0 = Date.now();
        setMicT0(t0);
      });
      if (clip) await deliverCustom({ preset: 'custom', ...clip });
      else if ((await platform.audio.micPermission()) !== 'granted') show(t('emote.noMic'), 'danger');
    } catch {
      show(t('emote.noMic'), 'danger');
    } finally {
      setMicT0(null);
      setRecording(false);
    }
  };

  if (!friend) {
    return (
      <View style={{ flex: 1, backgroundColor: th.bg }}>
        <EmptyState testID="emote-gone" icon="person" title={t('friend.gone')} action={{ label: t('common.close'), onPress: () => goBack(router) }} />
      </View>
    );
  }

  const off = cooldown > 0;
  const recOff = cooldown > 0 || busy;
  const label = (p: EmoteLogEntry['preset']) => (p === 'custom' ? t('emote.custom') : t(`emote.${p}`));
  // Four columns in portrait, more when wide (landscape / tablets), never below ~76 dp per cell.
  const cols = Math.max(4, Math.min(8, Math.floor((width - 32) / 86)));
  const cellW = `${100 / cols - 1.5}%` as const;
  return (
    <View style={{ flex: 1, backgroundColor: th.bg }}>
    <ScrollView
      testID="emote-scroll"
      style={{ flex: 1, backgroundColor: th.bg }}
      contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24, gap: 14 }}
      nestedScrollEnabled
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
    >
      <ScreenHeader title={name} />
      {/* Ride mutes: last until the ride ends (shared/rideMutes). */}
      <View style={styles.mutes}>
        <MuteChip testID="emote-mute-user" on={mutedUser} label={t('emote.muteUser', { name })} onPress={() => muteForRide(id, !mutedUser)} />
        <MuteChip testID="emote-mute-all" on={mutedAll} label={t('emote.muteAll')} onPress={() => setMuteAllForRide(!mutedAll)} />
        {streak >= 2 && (
          <View testID="emote-streak" style={[styles.muteChip, { backgroundColor: th.cardAlt }]}>
            <Text style={[type.caption, font('bold'), { color: th.text }]} numberOfLines={1}>{`🔥 ${t('catchUp.streak', { count: String(streak) })}`}</Text>
          </View>
        )}
      </View>
      {cooldown > 0 && (
        <View testID="emote-cooldown" style={[styles.banner, { backgroundColor: th.cardAlt }]}>
          <Icon name="clock" color={th.textSoft} size={18} />
          <Text style={[type.body, font('bold'), { color: th.textSoft, fontVariant: ['tabular-nums'] }]}>{t('emote.wait', { time: formatCountdown(cooldown) })}</Text>
        </View>
      )}
      {failed && (
        <View testID="emote-failed" style={[styles.banner, { backgroundColor: th.card, borderColor: palette.danger, borderWidth: 1.5 }]}>
          <Icon name="alert" color={palette.danger} size={18} />
          <Text style={[type.body, font('bold'), { color: palette.danger, flex: 1 }]}>{t('emote.failed')}</Text>
          <Button
            kind="secondary"
            compact
            testID="emote-retry"
            label={t('common.retry')}
            onPress={() => (failed.preset === 'custom' ? void deliverCustom(failed) : send(failed.preset))}
          />
        </View>
      )}
      <SectionLabel>{t('emote.holidayPack')}</SectionLabel>
      <View style={styles.holidayRow}>
        {(driving ? HOLIDAY_PRESETS.filter((p) => DRIVING_SAFE.includes(p)) : HOLIDAY_PRESETS).map((p) => (
          <Bouncy
            key={p}
            testID={`emote-holiday-${p}`}
            accessibilityLabel={t(`emote.${p}`)}
            disabled={off}
            onPress={() => send(p)}
            style={[
              styles.holidayCard,
              {
                backgroundColor: p === 'snowball' ? (th.dark ? '#0C2438' : '#E0F2FE') : p === 'sleigh' ? (th.dark ? '#2D1116' : '#FEE2E2') : th.dark ? '#2B1911' : '#FEF3C7',
                borderColor: p === 'snowball' ? '#38BDF8' : p === 'sleigh' ? '#F87171' : '#F59E0B',
                opacity: off ? 0.4 : 1,
              },
            ]}
          >
            <EmoteArt preset={p} size={32} />
            <Text style={[styles.holidayLabel, { color: th.text }]} numberOfLines={1}>
              {t(`emote.${p}`)}
            </Text>
          </Bouncy>
        ))}
      </View>
      <SectionLabel>{driving ? t('emote.drivingSet') : t('emote.quick')}</SectionLabel>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} snapToInterval={CHIP_W + 8} decelerationRate="fast">
        {suggested.map((p) => (
          <Bouncy
            key={p}
            testID={`emote-quick-${p}`}
            accessibilityLabel={t(`emote.${p}`)}
            disabled={off}
            onPress={() => send(p)}
            style={[styles.chip, { backgroundColor: th.card, borderColor: th.border, opacity: off ? 0.4 : 1 }]}
          >
            <View style={[styles.chipOrb, { backgroundColor: th.accentSoft }]}>
              <Text style={styles.chipEmoji}>{EMOTE_EMOJI[p]}</Text>
            </View>
            <Text style={[styles.chipLabel, { color: th.text }]} numberOfLines={2}>
              {t(`emote.${p}`)}
            </Text>
          </Bouncy>
        ))}
      </ScrollView>
      {!driving && (
        <View style={styles.bursts} accessibilityRole="radiogroup">
          {EMOTE_SUGGEST.bursts.map((n) => (
            <Pressable
              key={n}
              testID={`emote-burst-${n}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: burst === n }}
              accessibilityLabel={`×${n}`}
              onPress={() => setBurst(n)}
              style={[styles.burst, { backgroundColor: burst === n ? th.text : th.cardAlt }]}
            >
              <Text style={[type.caption, font('bold'), { color: burst === n ? th.bg : th.textSoft }]}>{`×${n}`}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.grid}>
        {grid.map((p) => {
          const pinned = pins.includes(p);
          return (
            <View key={p} style={{ width: cellW }}>
              <Bouncy
                testID={`emote-${p}`}
                accessibilityLabel={t(`emote.${p}`)}
                accessibilityHint={t('emote.pinHint')}
                disabled={off}
                onPress={() => send(p)}
                onLongPress={() => void togglePin(id, p)}
                style={[styles.cell, { opacity: off ? 0.4 : 1 }]}
              >
                <View style={[styles.orb, { backgroundColor: th.card, borderColor: pinned ? th.accent : th.border }]}>
                  <Text style={styles.emoji}>{EMOTE_EMOJI[p]}</Text>
                </View>
                <Text style={[styles.label, { color: th.text }]} numberOfLines={2}>
                  {t(`emote.${p}`)}
                </Text>
                {(pinned || favs.includes(p)) && <View style={[styles.favDot, { backgroundColor: pinned ? th.accent : th.textFaint }]} />}
              </Bouncy>
            </View>
          );
        })}
      </View>
      {recent.length > 0 && (
        <>
          <SectionLabel>{t('emote.recent')}</SectionLabel>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} snapToInterval={CHIP_W + 8} decelerationRate="fast">
            {recent.map((h) => {
              const ago = agoParts(h.t, now);
              const resend = h.preset !== 'custom';
              return (
                <Bouncy
                  key={h.key}
                  testID="emote-history-item"
                  accessibilityLabel={`${h.mine ? t('emote.sentBy') : name} · ${label(h.preset)}`}
                  disabled={!resend || off}
                  onPress={() => resend && send(h.preset as EmotePreset)}
                  style={[styles.chip, { backgroundColor: th.card, borderColor: h.ok ? th.border : palette.danger, borderWidth: StyleSheet.hairlineWidth * 2, opacity: resend && off ? 0.5 : 1 }]}
                >
                  <Text style={styles.chipEmoji}>{`${EMOTE_EMOJI[h.preset]}${h.count > 1 ? ` ×${h.count}` : ''}`}</Text>
                  <Text style={[styles.chipLabel, { color: h.ok ? th.text : palette.danger }]} numberOfLines={1}>
                    {label(h.preset)}
                  </Text>
                  <Text style={[type.caption, { color: th.textSoft }]} numberOfLines={1}>
                    {`${h.mine ? t('emote.sentBy') : name} · ${t(`friend.ago.${ago.unit}`, { n: ago.n })}`}
                  </Text>
                </Bouncy>
              );
            })}
          </ScrollView>
        </>
      )}
      <QuipSection friendId={id} friendName={name} disabled={off} />
      <Animated.View style={pulseStyle}>
        <Pressable
          testID="emote-record"
          accessibilityRole="button"
          accessibilityLabel={t('emote.record')}
          disabled={recOff}
          onPressIn={() => void recordStart()}
          onPressOut={() => {
            press.value = withSpring(1);
            hold.current.release();
          }}
          style={[styles.record, { backgroundColor: recording ? palette.danger : th.card, borderColor: recording ? palette.danger : th.border, opacity: recOff ? 0.4 : 1 }]}
        >
          <EmoteArt preset="custom" size={36} />
          <Text style={[styles.recLabel, { color: recording ? '#FFFFFF' : th.text }]}>{recording ? `${(leftMs / 1000).toFixed(1)} s` : t('emote.record')}</Text>
        </Pressable>
      </Animated.View>
    </ScrollView>
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {sidePops.map((item) => (
        <SidePopBubble key={item.key} item={item} screenH={height} onDone={removeSidePop} />
      ))}
    </View>
    {notice}
    </View>
  );
}

function MuteChip({ on, label, onPress, testID }: { on: boolean; label: string; onPress: () => void; testID: string }) {
  const th = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      onPress={onPress}
      style={[styles.muteChip, { backgroundColor: on ? th.text : th.cardAlt }]}
    >
      <Icon name={on ? 'bellOff' : 'bell'} size={15} color={on ? th.bg : th.textSoft} />
      <Text style={[type.caption, font('bold'), { color: on ? th.bg : th.textSoft }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mutes: { flexDirection: 'row', gap: 8 },
  muteChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, minHeight: 44, borderRadius: 22, flexShrink: 1 },
  row: { gap: 10, paddingRight: 16 },
  chip: { width: CHIP_W, minHeight: 96, borderRadius: 26, borderWidth: 1, padding: 10, gap: 6, alignItems: 'center', justifyContent: 'center' },
  chipOrb: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  chipEmoji: { fontSize: 24, lineHeight: 28 },
  chipLabel: { fontSize: 12.5, fontWeight: '700', textAlign: 'center' },
  bursts: { flexDirection: 'row', gap: 8 },
  burst: { minWidth: 48, minHeight: 44, borderRadius: 999, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 16, columnGap: '1.5%' },
  // Soft Life360-style circular bubble medallions instead of blocky rectangles.
  cell: { minHeight: 94, alignItems: 'center', justifyContent: 'flex-start', padding: 2, gap: 6 },
  orb: { width: 62, height: 62, borderRadius: 31, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 34, lineHeight: 40 },
  label: { fontSize: 11.5, fontWeight: '700', textAlign: 'center' },
  favDot: { position: 'absolute', top: 2, right: 10, width: 9, height: 9, borderRadius: 4.5 },
  sidePop: { position: 'absolute', fontSize: 44, lineHeight: 50 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, minHeight: 48, borderRadius: 24 },
  holidayRow: { flexDirection: 'row', gap: 8 },
  holidayCard: { flex: 1, minHeight: 72, borderRadius: 20, borderWidth: 1.5, paddingVertical: 8, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', gap: 4 },
  holidayLabel: { fontSize: 12, fontWeight: '800', textAlign: 'center' },
  record: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, borderRadius: 999, minHeight: 62, borderWidth: 1.5 },
  recLabel: { fontSize: 16, fontWeight: '700' },
});
