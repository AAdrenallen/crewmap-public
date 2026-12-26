import 'react-native-get-random-values';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ErrorBoundaryProps } from 'expo-router';
import { installErrorCapture, recordError, setErrorRoute } from '../core/errorLog';
import { routeOf } from '../core/errorScrub';
import * as Notifications from 'expo-notifications';
import { Stack, router as rootRouter, useRouter, useSegments } from 'expo-router';
import { t } from '@crewmap/shared/i18n';
import { sosMuteFor } from '@crewmap/shared/safety';
import type { EmotePreset } from '@crewmap/shared/emotes';
import * as SplashScreen from 'expo-splash-screen';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { StatusBar } from 'expo-status-bar';
import { platform } from '@crewmap/platform';
import { useFonts } from '@expo-google-fonts/inter/useFonts';
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { Inter_800ExtraBold } from '@expo-google-fonts/inter/800ExtraBold';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { engine } from '../core/engine';
import { CatchUpFanfare } from '../ui/emotes/CatchUpFanfare';
import { RecapCard } from '../ui/memories/RecapCard';
import { CheckInCard } from '../ui/safety/CheckInCard';
import { SosBanner } from '../ui/safety/SosBanner';
import { CrashCountdown } from '../ui/safety/CrashCountdown';
import { RingBanner } from '../ui/safety/RingBanner';
import { answerCheckIn } from '../core/checkIn';
import { turnOffOverlay } from '../core/overlay';
import { getSosAlert, silenceSosAlarm } from '../core/sos';
import { commandFor, navigatePath, readData, type NotifCommand, type NotifData } from '../core/notifRoutes';
import { syncNotificationLocale } from '../core/notify';
import { useApp } from '../core/store';
import { Button, T } from '../ui/kit';
import { radius, space, useTheme } from '../ui/theme';

installErrorCapture();
void SplashScreen.preventAutoHideAsync();

/** Root error boundary (expo-router): friendly recover screen instead of the red screen; the error is logged. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const recorded = useRef(false);
  if (!recorded.current) {
    recorded.current = true;
    recordError('render', error);
  }
  return (
    <View testID="error-boundary" style={styles.errWrap}>
      <Text style={styles.errTitle}>{t('err.title')}</Text>
      <Button testID="error-reload" label={t('err.reload')} onPress={() => void retry()} />
    </View>
  );
}
// Boot at module load so background tasks (headless) find the engine initialising.
void engine.boot().catch((e: unknown) => {
  recordError('js', e);
  useApp.setState({ ready: true });
});

/** D142: an arrival/departure opens the place; a place not (or no longer) in my list opens the friend instead. */
function placeOrFriend(path: string, d: NotifData): string {
  if (!d.placeId || !d.friendId || !path.startsWith('/place/')) return path;
  return useApp.getState().places.some((p) => p.id === d.placeId) ? path : `/friend/${encodeURIComponent(d.friendId)}`;
}

async function execute(cmd: NotifCommand, data: NotifData): Promise<void> {
  switch (cmd.kind) {
    case 'open':
      rootRouter.push(placeOrFriend(cmd.path, data) as never);
      return;
    case 'reply':
      await engine.chat.send(cmd.chatId, cmd.text);
      await engine.chat.markRead(cmd.chatId);
      return;
    case 'markRead':
      await engine.chat.markRead(cmd.chatId);
      return;
    case 'sendBack':
      await engine.emotes.send(cmd.friendId, { preset: cmd.preset as EmotePreset });
      return;
    case 'overlayOff':
      turnOffOverlay();
      return;
    case 'checkInOk':
      answerCheckIn();
      return;
    case 'copilotFlag':
      await engine.copilot.flag(cmd.hazard);
      engine.copilot.refreshBubble();
      return;
    case 'sosRoute': {
      const a = getSosAlert(cmd.friendId);
      const name = useApp.getState().allFriends[cmd.friendId]?.profile.name ?? '';
      rootRouter.push((a && a.lat !== null && a.lng !== null ? navigatePath(name, a.lat, a.lng) : `/friend/${encodeURIComponent(cmd.friendId)}`) as never);
      return;
    }
    case 'sosMute': {
      const mutes = useApp.getState().settings.sosMutes ?? {};
      void engine.saveSettings({ sosMutes: { ...mutes, [cmd.friendId]: sosMuteFor('1h', Date.now()) } });
      silenceSosAlarm(cmd.friendId);
      return;
    }
    case 'sosDismiss':
      silenceSosAlarm(cmd.friendId);
      return;
    case 'navigate': {
      const f = useApp.getState().allFriends[cmd.friendId];
      const p = f?.presence;
      rootRouter.push((p ? navigatePath(cmd.placeName || f.profile.name, p.lat, p.lng) : `/friend/${encodeURIComponent(cmd.friendId)}`) as never);
    }
  }
}

function EngineBanner({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  const th = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View pointerEvents="box-none" style={[styles.bannerWrap, { top: insets.top + space(2) }]}>
      <View style={[styles.banner, { backgroundColor: th.card, borderColor: th.danger }]}>
        <View style={{ flex: 1 }}>
          <T numberOfLines={2}>{t('engine.failed')}</T>
        </View>
        <Button compact kind="secondary" label={t('common.retry')} loading={busy} onPress={onRetry} />
      </View>
    </View>
  );
}

export default function RootLayout() {
  const booted = useApp((s) => s.ready);
  const [fontsLoaded, fontError] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, Inter_800ExtraBold });
  const ready = booted && (fontsLoaded || fontError !== null);
  // Fail-safe: never leave the user stuck indefinitely on the splash screen if boot or fonts stall.
  useEffect(() => {
    const id = setTimeout(() => {
      void SplashScreen.hideAsync();
    }, 6000);
    return () => clearTimeout(id);
  }, []);
  const onboarded = useApp((s) => s.onboarded);
  const th = useTheme();
  const segments = useSegments();
  const router = useRouter();
  const routeKey = routeOf(segments);
  useEffect(() => setErrorRoute(routeKey), [routeKey]);

  const [engineFailed, setEngineFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const lang = useApp((s) => s.settings.lang);
  const navActive = useApp((s) => s.nav?.active === true || s.freeDrive === true);

  // Keep the display awake during active turn-by-turn navigation. On iOS, platform.screen owns the expo-keep-awake tag;
  // on Android keep expo-keep-awake as fallback for pre-rebuild binaries without native setKeepScreenOn.
  useEffect(() => {
    if (navActive) {
      if (platform.os === 'android') void activateKeepAwakeAsync('crewmap-nav').catch(() => undefined);
      platform.screen.setKeepAwake(true);
      return () => {
        if (platform.os === 'android') void deactivateKeepAwake('crewmap-nav');
        platform.screen.setKeepAwake(false);
      };
    }
    if (platform.os === 'android') void deactivateKeepAwake('crewmap-nav');
    platform.screen.setKeepAwake(false);
    return undefined;
  }, [navActive]);

  useEffect(() => {
    if (!ready) return;
    void SplashScreen.hideAsync();
    const inOnboarding = segments[0] === 'onboarding' || segments[0] === 'join' || segments[0] === 'scan' || ((__DEV__ || process.env.EXPO_PUBLIC_KIT_BENCH === '1') && routeKey === 'dev/bench');
    if (!onboarded && !inOnboarding) router.replace('/onboarding');
    else if (onboarded) {
      void engine.run().catch((e: unknown) => {
        if (__DEV__) console.warn('engine run failed', e);
        setEngineFailed(true);
      });
    }
  }, [ready, onboarded, segments, router]);

  const retry = useCallback(() => {
    setRetrying(true);
    engine
      .restartForBenchmark()
      .then(() => setEngineFailed(false))
      .catch((e: unknown) => {
        if (__DEV__) console.warn('engine retry failed', e);
      })
      .finally(() => setRetrying(false));
  }, []);

  // Notification channel and action-button names follow the app language.
  useEffect(() => {
    void Promise.resolve()
      .then(syncNotificationLocale)
      .catch(() => undefined);
  }, [lang]);

  // Notification taps and action buttons: queued until the store is ready and onboarded.
  const gate = useRef(false);
  const queue = useRef<Notifications.NotificationResponse[]>([]);
  const seen = useRef(new Set<string>());
  const flush = useCallback(() => {
    if (!gate.current) return;
    for (const r of queue.current.splice(0)) {
      const key = `${r.notification.request.identifier}|${r.actionIdentifier}|${r.notification.date}`;
      if (seen.current.has(key)) continue;
      seen.current.add(key);
      const data = readData(r.notification.request.content.data);
      const cmd = commandFor(r.actionIdentifier, data, (r as { userText?: string }).userText);
      if (!cmd) continue;
      // A background action button leaves its notification up; clear it once the emote is queued.
      const done = cmd.kind === 'sendBack' ? () => Notifications.dismissNotificationAsync(r.notification.request.identifier) : () => undefined;
      void execute(cmd, data).then(done).catch(() => undefined);
    }
  }, []);
  useEffect(() => {
    gate.current = ready && onboarded;
    flush();
  }, [ready, onboarded, flush]);
  useEffect(() => {
    const push = (r: Notifications.NotificationResponse | null) => {
      if (!r) return;
      queue.current.push(r);
      flush();
    };
    const sub = Notifications.addNotificationResponseReceivedListener(push);
    void Notifications.getLastNotificationResponseAsync().then(push).catch(() => undefined);
    return () => sub.remove();
  }, [flush]);

  if (!ready) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: th.bg }}>
      <SafeAreaProvider>
        <StatusBar style={th.dark ? 'light' : 'dark'} />
        <Stack screenOptions={{ headerShown: false, presentation: 'card', contentStyle: { backgroundColor: th.bg }, animation: 'slide_from_right' }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="onboarding" options={{ animation: 'fade' }} />
          <Stack.Screen name="friend/[id]" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.55, 0.95], sheetGrabberVisible: true }} />
          <Stack.Screen name="emote/[id]" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.7, 1], sheetGrabberVisible: true }} />
          <Stack.Screen name="hazard/[id]" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.35, 0.8], sheetGrabberVisible: true }} />
          <Stack.Screen name="poi/[id]" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.6, 0.92], sheetGrabberVisible: true }} />
          <Stack.Screen name="place/[id]" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.42, 0.9], sheetGrabberVisible: true }} />
          <Stack.Screen name="parked" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.5, 0.8], sheetGrabberVisible: true }} />
          <Stack.Screen name="menu" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.48, 0.92], sheetGrabberVisible: true }} />
          <Stack.Screen name="layers" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.52, 0.92], sheetGrabberVisible: true }} />
          <Stack.Screen name="search" options={{ animation: 'fade_from_bottom' }} />
          <Stack.Screen name="route" options={{ animation: 'fade' }} />
          <Stack.Screen name="scan" options={{ animation: 'slide_from_bottom' }} />
        </Stack>
        {onboarded && <RecapCard />}
        {onboarded && <CatchUpFanfare />}
        {onboarded && <CheckInCard />}
        {onboarded && <SosBanner />}
        {onboarded && <CrashCountdown />}
        {onboarded && <RingBanner />}
        {engineFailed && <EngineBanner onRetry={retry} busy={retrying} />}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  errWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space(4), padding: space(6), backgroundColor: '#0E1220' },
  errTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '700', textAlign: 'center' },
  bannerWrap: { position: 'absolute', left: space(3), right: space(3) },
  banner: { flexDirection: 'row', alignItems: 'center', gap: space(3), padding: space(3), borderRadius: radius.m, borderWidth: 1 },
});
