import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown } from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { formatKm, formatMinutes, kph } from '@crewmap/shared/units';
import { lang, t } from '@crewmap/shared/i18n';
import { useApp } from '../../core/store';
import { Bouncy, Icon } from '../kit';
import { useNow } from '../friend/useNow';
import { useTheme } from '../theme';
import { engine } from '../../core/engine';
import { sayFaster } from '../../core/nav';
import type { ProximityMoment } from '@crewmap/shared/places';
import {
  DRIVE_UX,
  smoothStreakMin,
  enqueue,
  nextMotion,
  queueChip,
  release,
  routeInterrupt,
  allowRepeat,
  friendContext,
  momentNotice,
  noticeMs,
  noticePolicy,
  type FriendContext,
  type Interrupt,
  type Motion,
  type NoticeAction,
} from './driveUx';
import { appear } from '../motion';

/** Moving / stopped with hysteresis; subscribes only to the 3 speed bands so components never re-render at 1 Hz. */
export function useMotion(): Motion {
  const band = useApp((s) => {
    const v = kph(s.fix?.speed ?? null) ?? 0;
    return v >= DRIVE_UX.movingKph ? 2 : v >= DRIVE_UX.stoppedKph ? 1 : 0;
  });
  const [motion, setMotion] = useState<Motion>('stopped');
  const below = useRef<number | null>(null);
  useEffect(() => {
    const now = Date.now();
    const repV = band === 2 ? DRIVE_UX.movingKph : band === 1 ? DRIVE_UX.stoppedKph : 0;
    if (band >= 1) below.current = null;
    else below.current ??= now;
    setMotion((m) => nextMotion(m, repV, below.current, now));
    // A stop is only confirmed after the hold, even if no new fix arrives.
    if (below.current === null) return;
    const timer = setTimeout(
      () => setMotion((m) => nextMotion(m, 0, below.current, Date.now())),
      DRIVE_UX.stopHoldMs + 50,
    );
    return () => clearTimeout(timer);
  }, [band]);
  return motion;
}

/** The one driving-context selector for friend features: browsing the map vs driving / navigating (moving or stopped). */
export function useFriendContext(): FriendContext {
  const driving = useApp((s) => s.driving || s.nav?.active === true);
  const motion = useMotion();
  return friendContext(driving, motion);
}

const seenMoments = new Map<string, number>();

/**
 * Proximity / pass-place notices: never sticky (auto-close), rate-limited per pair, routed by `noticePolicy`: a brief
 * pill while driving, deferred to the next stop, or dropped (two other friends meeting while I'm moving).
 */
export function useMomentNotice(ctx: FriendContext): {
  moment: ProximityMoment | null;
  action: NoticeAction | null;
  deferred: number;
  dismiss: () => void;
} {
  const momentsOn = useApp((s) => s.settings.moments);
  const moments = useApp((s) => s.moments);
  const meId = useApp((s) => s.me?.deviceId ?? null);
  const handled = useRef(new WeakSet<ProximityMoment>());
  const [cur, setCur] = useState<{ m: ProximityMoment; action: NoticeAction } | null>(null);
  const [deferred, setDeferred] = useState<ProximityMoment[]>([]);
  useEffect(() => {
    if (!momentsOn) {
      setCur(null);
      setDeferred([]);
      return;
    }
    const next = useApp.getState().nav?.progress?.next?.distanceM ?? null;
    for (const m of moments) {
      if (handled.current.has(m)) continue;
      handled.current.add(m);
      const n = momentNotice(m, meId);
      if (!allowRepeat(seenMoments, n.key, Date.now())) continue;
      const action = noticePolicy(n.kind, ctx, next);
      if (action === 'drop') continue;
      if (action === 'defer') setDeferred((d) => [...d, m].slice(-3));
      else setCur({ m, action });
    }
  }, [moments, momentsOn]);
  // Leaving the moving state releases the newest deferred notice (re-checked against the current context).
  useEffect(() => {
    if (ctx === 'driveMoving' || deferred.length === 0) return;
    const fresh = deferred.filter((m) => Date.now() - m.t <= DRIVE_UX.queueMaxAgeMs);
    setDeferred([]);
    const m = fresh[fresh.length - 1];
    if (!m) return;
    const next = useApp.getState().nav?.progress?.next?.distanceM ?? null;
    const action = noticePolicy(momentNotice(m, meId).kind, ctx, next);
    if (action === 'toast' || action === 'pill') setCur({ m, action });
  }, [ctx]);
  useEffect(() => {
    if (!cur) return;
    const timer = setTimeout(() => setCur(null), noticeMs(cur.action));
    return () => clearTimeout(timer);
  }, [cur]);
  return {
    moment: momentsOn ? (cur?.m ?? null) : null,
    action: momentsOn ? (cur?.action ?? null) : null,
    deferred: momentsOn ? deferred.length : 0,
    dismiss: () => setCur(null),
  };
}

/**
 * Non-urgent items (crew chat; friend moments go through `useMomentNotice`) while driving: queued as one small chip while moving, released at the
 * next stop. Returns the chip plus `released` items for the stopped HUD.
 */
export function useDriveQueue(motion: Motion): {
  chip: ReturnType<typeof queueChip>;
  released: number;
  clear: () => void;
} {
  const chatUnread = useApp((s) => s.chatUnread);
  const chat = useMemo(() => Object.values(chatUnread).reduce((n, x) => n + x, 0), [chatUnread]);
  const next = useApp((s) => {
    const d = s.nav?.progress?.next?.distanceM;
    return d != null && d < DRIVE_UX.maneuverQuietM ? 0 : null;
  });
  const [q, setQ] = useState<Interrupt[]>([]);
  const [released, setReleased] = useState(0);
  const qRef = useRef(q);
  qRef.current = q;
  const prevChat = useRef(chat);
  useEffect(() => {
    if (chat > prevChat.current && noticePolicy('chat', friendContext(true, motion), next) === 'defer')
      setQ((x) => enqueue(x, { id: `chat:${chat}`, kind: 'chat', at: Date.now() }));
    prevChat.current = chat;
  }, [chat]);
  useEffect(() => {
    if (motion !== 'stopped') return;
    const r = release(qRef.current, motion, Date.now());
    if (r.show.length) setReleased((n) => n + r.show.length);
    if (r.keep.length !== qRef.current.length) setQ(r.keep);
  }, [motion]);
  return { chip: queueChip(q), released, clear: () => setReleased(0) };
}

/** The single small "n waiting" chip: never a modal, no touch needed (it clears itself at the next stop). */
export function QueueChip({ count, onPress }: { count: number; onPress?: (() => void) | undefined }) {
  if (count <= 0) return null;
  return (
    <Animated.View entering={appear(FadeIn.duration(200))} exiting={FadeOut.duration(150)}>
      <Bouncy
        testID="drive-queue-chip"
        accessibilityLabel={t('drive.queued', { n: count })}
        onPress={onPress}
        disabled={!onPress}
        style={styles.chip}
      >
        <Icon name="chat" size={18} color="#fff" />
        <Text style={styles.chipText}>{count}</Text>
      </Bouncy>
    </Animated.View>
  );
}

/** ETA pill: tap or swipe up opens trip details (arrival, share ETA, end) that close themselves. */
export function EtaPill({
  remainingS,
  remainingM,
  onEnd,
  onShare,
  endDp,
  children,
}: {
  remainingS: number;
  remainingM: number;
  onEnd: () => void;
  onShare: () => void;
  endDp: number;
  children?: ReactNode;
}) {
  const th = useTheme();
  // A narrow pill (phones, the landscape side panel) has no room for chips between the ETA and End: own line.
  const [width, setWidth] = useState(0);
  const stack = width < 360;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setOpen(false), DRIVE_UX.detailsAutoCloseMs);
    return () => clearTimeout(timer);
  }, [open]);
  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .activeOffsetY([-16, 16])
        .onEnd((e) => {
          if (e.translationY < -24) setOpen(true);
          else if (e.translationY > 24) setOpen(false);
        }),
    [],
  );
  const now = useNow(30_000);
  const arrival = new Date(now + remainingS * 1000).toLocaleTimeString(lang(), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return (
    <GestureDetector gesture={swipe}>
      <View style={styles.pillWrap}>
        {open && (
          <Animated.View
            entering={appear(FadeInDown.duration(180))}
            exiting={FadeOutDown.duration(150)}
            style={styles.details}
            testID="trip-details"
          >
            <Text style={styles.detailsArrive}>{arrival}</Text>
            <Text
              style={styles.detailsSub}
            >{`${formatMinutes(remainingS)} · ${formatKm(remainingM / 1000, lang())}`}</Text>
            <Bouncy
              testID="trip-share-eta"
              accessibilityLabel={t('drive.shareEta')}
              onPress={() => {
                setOpen(false);
                onShare();
              }}
              style={[styles.detailsBtn, { minHeight: DRIVE_UX.targetDp }]}
            >
              <Icon name="share" size={22} color="#fff" />
              <Text style={styles.detailsBtnText}>{t('drive.shareEta')}</Text>
            </Bouncy>
          </Animated.View>
        )}
        <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {stack && <View style={styles.pillChips}>{children}</View>}
        <View style={styles.pillRow}>
          <Bouncy
            testID="nav-eta"
            accessibilityLabel={t('drive.details')}
            onPress={() => setOpen((o) => !o)}
            style={styles.eta}
          >
            <Text style={[styles.etaMin, { color: th.ok }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{formatMinutes(remainingS)}</Text>
            <Text style={styles.etaSub} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{`${formatKm(remainingM / 1000, lang())} · ${arrival}`}</Text>
          </Bouncy>
          {!stack && children}
          <Bouncy
            accessibilityLabel={t('nav.end')}
            testID="nav-end"
            onPress={onEnd}
            style={[styles.endBtn, { flexGrow: 1, backgroundColor: th.danger, minHeight: endDp, minWidth: endDp }]}
          >
            <Text style={styles.endText}>{t('nav.end')}</Text>
          </Bouncy>
        </View>
        </View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    backgroundColor: 'rgba(17,22,36,0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  chipText: { color: '#fff', fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  pillWrap: { gap: 10 },
  pillChips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 8 },
  // Wraps End under the ETA when both do not fit (360 dp phones): the arrival time is never cut.
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  eta: { flexGrow: 100, flexShrink: 1, flexBasis: 80, justifyContent: 'center', minHeight: 64 },
  etaMin: { color: '#3DD68C', fontSize: 24, fontWeight: '800', fontVariant: ['tabular-nums'] },
  etaSub: { color: 'rgba(255,255,255,0.6)', fontSize: 13, fontWeight: '700' },
  endBtn: {
    borderRadius: 16,
    paddingHorizontal: 18,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#E5484D',
  },
  endText: { color: '#fff', fontSize: 18, fontWeight: '800' },
  details: { gap: 8, paddingTop: 6 },
  detailsArrive: { color: '#fff', fontSize: 34, fontWeight: '800', fontVariant: ['tabular-nums'] },
  detailsSub: { color: 'rgba(255,255,255,0.7)', fontSize: 15, fontWeight: '700' },
  detailsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  faster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    paddingLeft: 16,
    borderRadius: 22,
    backgroundColor: 'rgba(17,22,36,0.96)',
    borderWidth: 1,
    borderColor: 'rgba(61,214,140,0.45)',
    maxWidth: 420,
  },
  fasterText: { flexShrink: 1, color: '#fff', fontSize: 17, fontWeight: '800' },
  fasterBtn: {
    borderRadius: 16,
    paddingHorizontal: 20,
    justifyContent: 'center',
    backgroundColor: '#30A46C',
  },
  fasterBtnText: { color: '#fff', fontSize: 18, fontWeight: '800' },
  fasterX: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  streak: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: 'rgba(17,22,36,0.92)',
  },
  streakText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  potholeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: 'rgba(17,22,36,0.94)',
    borderWidth: 1,
    borderColor: 'rgba(255,200,69,0.45)',
  },
  detailsBtnText: { color: '#fff', fontSize: 17, fontWeight: '800' },
});

/** "Faster route · saves N min" (manual offer) or brief confirmation pill after `autoSwitchFaster`. */
export function FasterOffer({ motion }: { motion: Motion }) {
  const offer = useApp((s) => s.nav?.faster ?? null);
  const autoSwitched = useApp((s) => s.nav?.autoSwitched ?? null);
  const next = useApp((s) => {
    const d = s.nav?.progress?.next?.distanceM;
    return d != null && d < DRIVE_UX.maneuverQuietM ? 0 : null;
  });
  const visible = offer !== null && routeInterrupt('faster', motion, next) === 'show';
  const spoken = useRef<number | null>(null);
  useEffect(() => {
    if (!visible || !offer || spoken.current === offer.createdAt) return;
    spoken.current = offer.createdAt;
    sayFaster(offer.savesS);
    const timer = setTimeout(() => engine.nav.dismissFaster(), DRIVE_UX.fasterAutoCloseMs);
    return () => clearTimeout(timer);
  }, [visible, offer]);
  useEffect(() => {
    if (!autoSwitched) return;
    const timer = setTimeout(() => engine.nav.dismissAutoSwitched(), 6000);
    return () => clearTimeout(timer);
  }, [autoSwitched]);
  if (autoSwitched && !visible) {
    const min = Math.max(1, Math.round(autoSwitched.savesS / 60));
    return (
      <Animated.View entering={appear(FadeInDown.duration(200))} exiting={FadeOutDown.duration(150)} style={styles.streak} testID="faster-auto-switched">
        <Icon name="route" size={18} color="#3DD68C" />
        <Text style={styles.streakText}>{t('nav.autoSwitched', { min })}</Text>
      </Animated.View>
    );
  }
  if (!visible || !offer) return null;
  const min = Math.max(1, Math.round(offer.savesS / 60));
  return (
    <Animated.View
      entering={appear(FadeInDown.duration(200))}
      exiting={FadeOutDown.duration(150)}
      style={styles.faster}
      testID="faster-offer"
    >
      <Text style={styles.fasterText} numberOfLines={2}>
        {t('nav.faster', { min })}
      </Text>
      <Bouncy
        testID="faster-take"
        accessibilityLabel={t('nav.fasterTake')}
        onPress={() => engine.nav.acceptFaster()}
        style={[styles.fasterBtn, { minHeight: DRIVE_UX.targetDp }]}
      >
        <Text style={styles.fasterBtnText}>{t('nav.fasterTake')}</Text>
      </Bouncy>
      <Bouncy
        testID="faster-dismiss"
        accessibilityLabel={t('common.cancel')}
        onPress={() => engine.nav.dismissFaster()}
        style={styles.fasterX}
      >
        <Icon name="close" size={22} color="#fff" />
      </Bouncy>
    </Animated.View>
  );
}

/** Calm trip-end card ("smooth drive" + optional 1-tap pothole report from D63 roughness) after a driver trip. */
export function TripEndCard() {
  const last = useApp((s) => s.lastTripEnd);
  const navigating = useApp((s) => s.nav?.active === true);
  const hazardAlerts = useApp((s) => s.settings.hazardAlerts);
  const [shown, setShown] = useState<string | null>(null);
  const [roughDismissed, setRoughDismissed] = useState<string | null>(null);
  const min = last ? smoothStreakMin(last) : null;
  const recent = last !== null && !navigating && Date.now() - last.at < 60_000;
  const freshStreak = recent && min !== null && shown !== last.id;
  const freshRough = hazardAlerts && recent && !!last?.roughSpot && roughDismissed !== last.id;
  useEffect(() => {
    if (!freshStreak || !last) return;
    const timer = setTimeout(() => setShown(last.id), DRIVE_UX.celebrateMs);
    return () => clearTimeout(timer);
  }, [freshStreak, last]);
  useEffect(() => {
    if (!freshRough || !last) return;
    const timer = setTimeout(() => setRoughDismissed(last.id), DRIVE_UX.celebrateMs + 3500);
    return () => clearTimeout(timer);
  }, [freshRough, last]);
  if (!freshStreak && !freshRough) return null;
  return (
    <View style={{ alignItems: 'center', gap: 8 }}>
      {freshStreak && min !== null && (
        <Animated.View
          entering={appear(FadeIn.duration(300))}
          exiting={FadeOut.duration(250)}
          pointerEvents="none"
          style={styles.streak}
          testID="trip-streak"
        >
          <Icon name="sparkle" size={20} color="#FFC845" />
          <Text style={styles.streakText}>{t('drive.streak', { n: min })}</Text>
        </Animated.View>
      )}
      {freshRough && last?.roughSpot && (
        <Animated.View entering={appear(FadeIn.duration(250))} exiting={FadeOut.duration(200)}>
          <Bouncy
            testID="trip-pothole-ask"
            accessibilityRole="button"
            accessibilityLabel={t('insight.potholeAsk')}
            onPress={() => {
              engine.hazards.report('pothole', last.roughSpot!);
              setRoughDismissed(last.id);
            }}
            style={styles.potholeChip}
          >
            <Icon name="alert" size={18} color="#FFC845" />
            <Text style={styles.streakText}>{t('insight.potholeAsk')}</Text>
          </Bouncy>
        </Animated.View>
      )}
    </View>
  );
}
