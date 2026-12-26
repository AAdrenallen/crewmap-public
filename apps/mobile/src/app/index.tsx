import { frameClock } from '../ui/map/frameClock';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, BackHandler, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type LayoutRectangle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useLocalSearchParams, useRouter, useSegments } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Rect } from '@crewmap/shared/emotes';
import { lang, t } from '@crewmap/shared/i18n';
import { formatDistance } from '@crewmap/shared/units';
import { useDriveAlong } from '../core/companions';
import { engine } from '../core/engine';
import { finite } from '../core/errorScrub';
import { useRoutineSuggestion } from '../core/routines';
import { useApp, type FriendView } from '../core/store';
import { CrewMapView, type CrewMapHandle } from '../ui/map/CrewMapView';
import { FollowBanner } from '../ui/drive/FollowBanner';
import { FreeDriveBar } from '../ui/drive/FreeDriveBar';
import { LiveCard } from '../ui/home/FriendCard';
import { CrewDeck } from '../ui/home/CrewDeck';
import { FriendActions } from '../ui/home/FriendActions';
import { LocatePill } from '../ui/home/LocatePill';
import { LOCATE_UX, locateTarget, pillBottom } from '../ui/home/locateLogic';
import { locateFriend, useLocate } from '../core/locate';
import { useOrderedRows } from '../ui/home/useOrderedRows';
import { moveFriend } from '../core/crewOrder';
import type { MoveKind } from '../ui/home/orderLogic';
import { DECK_VIEW_H } from '../ui/home/deckLogic';
import { CrewFilterMenu } from '../ui/home/CrewFilterMenu';
import { CrewmateSheet } from '../ui/home/CrewmateSheet';
import { needsSheet, snapHeights } from '../ui/home/sheetLogic';
import { NavBanners } from '../ui/drive/NavBanners';
import { ReportBar, SpeedBadge, StillThere } from '../ui/drive/DrivingHud';
import { WeatherCorner } from '../ui/drive/WeatherCorner';
import { GhostChip } from '../ui/drive/GhostChip';
import { LiveDestChip, LiveMovedNotice } from '../ui/nav/LiveDest';
import { RouteNoticeBanner } from '../ui/drive/RouteNoticeBanner';
import { RoadWarnBanner } from '../ui/drive/RoadWarnBanner';
import { EmoteOverlay } from '../ui/drive/EmoteOverlay';
import { MsgBlips } from '../ui/chat/MsgBlips';
import { CompanionOverlay } from '../ui/drive/Companions';
import { GroupDriveCards } from '../ui/drive/GroupDrive';
import { NavSummarySheet } from '../ui/nav/NavSummarySheet';
import { AskCards } from '../ui/drive/AskCards';
import { MeetupCards } from '../ui/drive/MeetupCards';
import { RegroupCards } from '../ui/drive/RegroupCards';
import {
  EtaPill,
  FasterOffer,
  QueueChip,
  TripEndCard,
  useDriveQueue,
  useMomentNotice,
  useMotion,
} from '../ui/drive/DriveHud';
import { BestStopButton } from '../ui/drive/BestStopButton';
import { CopilotBar, CopilotPrompt } from '../ui/drive/CopilotBar';
import { MusicButton, MusicCard, MusicDrawer } from '../ui/drive/Music';
import { useMusicUi } from '../ui/drive/musicState';
import { friendContext, hudPlan } from '../ui/drive/driveUx';
import { Bouncy, ControlGroup, Icon, IconButton, Toast } from '../ui/kit';
import { useLayoutMode } from '../ui/layout';
import { SyncChip } from '../ui/shell/SyncChip';
import { AvatarStill } from '../ui/map/Sprites';
import { SilentSosIcon } from '../ui/safety/SosButton';
import { useAppActive } from '../ui/useActiveInterval';
import { elevation, radius, type, useTheme } from '../ui/theme';

const EMPTY_ROUTE_PTS: { x: number; y: number }[] = [];

const NavTopSlot = memo(function NavTopSlot({ compact, fallback }: { compact: boolean; fallback: ReactNode }) {
  const active = useAppActive();
  const progress = useApp((s) => (active && s.nav?.active ? s.nav.progress : null));
  return progress ? <NavBanners p={progress} compact={compact} /> : <>{fallback}</>;
});

const NavFooterSlot = memo(function NavFooterSlot({
  endDp,
  dangerBg,
  onShare,
}: {
  endDp: number;
  dangerBg: string;
  onShare: () => void;
}) {
  const hasProgress = useApp((s) => s.nav?.active === true && s.nav.progress !== null);
  const remS = useApp((s) => (s.nav?.active && s.nav.progress ? Math.round(s.nav.progress.remainingS / 15) * 15 : 0));
  const remM = useApp((s) => (s.nav?.active && s.nav.progress ? Math.round(s.nav.progress.remainingM / 50) * 50 : 0));
  if (hasProgress) {
    return (
      <EtaPill
        remainingS={remS}
        remainingM={remM}
        endDp={endDp}
        onEnd={() => engine.nav.end()}
        onShare={onShare}
      >
        <LiveDestChip />
        <GhostChip />
      </EtaPill>
    );
  }
  return (
    <Bouncy
      accessibilityLabel={t('nav.end')}
      testID="nav-end"
      onPress={() => engine.nav.end()}
      style={[styles.endBtn, { backgroundColor: dangerBg, minHeight: endDp }]}
    >
      <Text style={[type.headline, { color: '#FFFFFF' }]}>{t('nav.end')}</Text>
    </Bouncy>
  );
});

/** Routes presented as form sheets over the home map (_layout.tsx): the map stays visible behind them. */
const MAP_SHEETS = new Set(['friend', 'emote', 'hazard', 'poi', 'place', 'parked', 'menu', 'layers']);

export default function Home() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const wide = lay.wide;
  const th = useTheme();
  const map = useRef<CrewMapHandle>(null);
  const { focusLat, focusLng, pinFor, pinNote } = useLocalSearchParams<{ focusLat?: string; focusLng?: string; pinFor?: string; pinNote?: string }>();
  const pinRef = useRef({ pinFor, pinNote });
  pinRef.current = { pinFor, pinNote };
  useEffect(() => {
    if (!focusLat || !focusLng || !finite(Number(focusLat)) || !finite(Number(focusLng))) return;
    const task = setTimeout(() => map.current?.flyTo(Number(focusLat), Number(focusLng), 15), 400);
    return () => clearTimeout(task);
  }, [focusLat, focusLng]);
  const friendCount = useApp((s) => Object.keys(s.friends).length);
  const navActive = useApp((s) => s.nav?.active === true);
  const [routine, clearRoutine] = useRoutineSuggestion();
  const [routineShare, setRoutineShare] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    setRoutineShare([]);
    if (routine) void engine.companions.rememberedEtaTargets(routine).then((r) => live && setRoutineShare(r.map((x) => x.name))).catch(() => undefined);
    return () => { live = false; };
  }, [routine]);
  const driving = useApp((s) => s.driving || s.nav?.active === true);
  // Restore hidden/shrunk music bubble when a drive ends so the next drive starts fresh.
  useEffect(() => {
    if (!driving) useMusicUi.getState().restoreCard();
  }, [driving]);
  const ghost = useApp((s) => s.settings.ghost);
  const myAvatar = useApp((s) => s.me?.avatar);
  const mapboxKeyTrouble = useApp((s) => s.mapboxKeyTrouble);
  const pickup = useDriveAlong((s) => s.pickup);
  const [troubleDismissed, setTroubleDismissed] = useState<'invalid' | 'quota' | null>(null);
  useEffect(() => {
    if (!mapboxKeyTrouble) setTroubleDismissed(null);
  }, [mapboxKeyTrouble]);
  useApp((s) => s.settings.lang);
  // Speed-aware HUD: moving hides secondary controls and enlarges the primary ones; a stop reveals more.
  const motion = useMotion();
  const plan = hudPlan(driving ? motion : 'stopped');
  const queue = useDriveQueue(driving ? motion : 'stopped');
  const notice = useMomentNotice(friendContext(driving, motion));
  const chatUnread = useApp((s) => s.chatUnread);
  const crewUnread = useMemo(
    () => Object.entries(chatUnread).reduce((n, [k, v]) => (k.startsWith('crew:') ? n + v : n), 0),
    [chatUnread],
  );
  const [layout, setLayout] = useState<Record<string, LayoutRectangle>>({});
  const onLayout = useMemo(() => {
    const setRect = (k: string) => (e: LayoutChangeEvent) => {
      const r = e.nativeEvent.layout;
      setLayout((l) => {
        const prev = l[k];
        if (prev && prev.x === r.x && prev.y === r.y && prev.width === r.width && prev.height === r.height) return l;
        return { ...l, [k]: r };
      });
    };
    return {
      top: setRect('top'),
      speed: setRect('speed'),
      report: setRect('report'),
      footer: setRect('footer'),
      carousel: setRect('carousel'),
    };
  }, []);
  const ordered = useOrderedRows();
  const deckIds = useMemo(() => ordered.rows.map((r) => r.id), [ordered.rows]);
  const [actionsFor, setActionsFor] = useState<FriendView | null>(null);
  const moveDeck = useCallback(
    (id: string, kind: MoveKind) => void moveFriend(ordered.key, deckIds, id, kind).catch(() => undefined),
    [ordered.key, deckIds],
  );
  const openFriend = useCallback(
    (id: string) => {
      const f = useApp.getState().friends[id];
      if (f?.presence) map.current?.flyTo(f.presence.lat, f.presence.lng);
      router.push({ pathname: '/friend/[id]', params: { id } });
    },
    [router],
  );
  const openFriendView = useCallback((f: FriendView) => openFriend(f.profile.deviceId), [openFriend]);
  const renderDeckCard = useCallback(
    (id: string) => <LiveCard id={id} fill onOpen={openFriendView} onActions={setActionsFor} />,
    [openFriendView],
  );
  // Locate (friend screen / long-press): fly to their exact or last-known position; the pill offers the actions.
  const locating = useLocate((s) => s.id);
  const locateAt = useLocate((s) => s.at);
  useEffect(() => {
    if (!locating) return;
    const f = useApp.getState().allFriends[locating];
    const target = f ? locateTarget(f, Date.now()) : null;
    if (target && target.kind !== 'hidden') {
      // After the friend sheet has closed, so the camera move is not cut short by the transition.
      const task = setTimeout(() => map.current?.flyTo(target.lat, target.lng, LOCATE_UX.zoom), 300);
      return () => clearTimeout(task);
    }
  }, [locating, locateAt]);
  // The map centres on the crewmate that settles in the focused slot.
  const focusFriend = useCallback((id: string) => {
    const p = useApp.getState().friends[id]?.presence;
    if (p) map.current?.flyTo(p.lat, p.lng);
  }, []);
  const showSheet = friendCount > 0 && needsSheet(friendCount, wide);
  // The sheet sits below the search / chips column (portrait: below the top stack; landscape: below the left column).
  const topReserved = layout.top ? layout.top.y + layout.top.height + 8 : insets.top + 150;
  // Mapbox wordmark + (i): tucked into the top-right corner (portrait: just under the top chrome; landscape: the
  // chrome is a left column, so right under the status bar). Mapbox only allows moving them, not hiding or resizing.
  const chromeBottom = layout.top ? layout.top.y + layout.top.height : insets.top + 64;
  const ornaments = useMemo(
    // Browsing: the row under the search bar is empty on the right (the crew filter sits left), so tuck it there.
    () => ({ top: wide ? insets.top + 4 : !driving ? insets.top + 66 : chromeBottom + 2, right: insets.right + 4 }),
    [wide, driving, insets.top, insets.right, chromeBottom],
  );
  // Side controls start below the wordmark row (~24 dp) so nothing covers it.
  const sideTop = wide ? insets.top + 34 : ornaments.top + 28;
  const collapsedH = snapHeights(lay.height - topReserved - insets.bottom).collapsed + insets.bottom;
  const sheetH = useSharedValue(collapsedH);
  const recenterSheet = useAnimatedStyle(() => ({ bottom: sheetH.value + 12 }));
  const aboveCarousel = showSheet ? collapsedH + 8 : insets.bottom + (friendCount ? DECK_VIEW_H : 24);
  // Wide screens: banners, search and the ETA footer share one left column so the map stays visible on the right.
  const colW = lay.panelW + 28;

  // Layout map of occupied regions for the driver-safe emote overlay.
  const occupied: Rect[] = useMemo(
    () => [
      ...Object.values(layout).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })),
      // MsgBlips column (left edge under the top chrome): up to 3 bubbles + the +N chip.
      { x: lay.gutterL, y: chromeBottom + 60, w: 56, h: 3 * 56 + 28 },
    ],
    [layout, lay.gutterL, chromeBottom],
  );
  // Hardware back while guiding on Home asks before ending; when a child screen (like /drive-along) is open, back closes that screen instead.
  const segments = useSegments();
  const homeFocused = (segments as string[]).length === 0;
  // The map stays mounted under pushed screens: only a visible map counts as "map open" for the hazard cycle (30 s vs 5 min).
  // Form sheets (see _layout.tsx) leave it visible behind them.
  const mapVisible = homeFocused || MAP_SHEETS.has((segments as string[])[0] ?? '');
  const lastViewport = useRef<Parameters<NonNullable<Parameters<typeof CrewMapView>[0]['onViewport']>>[0] | null>(null);
  const mapVisibleRef = useRef(mapVisible);
  mapVisibleRef.current = mapVisible;
  const onViewport = useCallback(
    (b: Parameters<NonNullable<Parameters<typeof CrewMapView>[0]['onViewport']>>[0]) => {
      lastViewport.current = b;
      if (engine.hazards && mapVisibleRef.current) engine.hazards.viewport = b;
    },
    [],
  );
  useEffect(() => {
    if (engine.hazards) engine.hazards.viewport = mapVisible ? lastViewport.current : null;
  }, [mapVisible]);
  // Map covered by a screen without a map of its own: no marker or puck redraws at all (/route renders its own map).
  const anyMap = mapVisible || (segments as string[])[0] === 'route';
  useEffect(() => {
    frameClock.pause('map', !anyMap);
    return () => frameClock.pause('map', false);
  }, [anyMap]);
  useEffect(() => {
    if (!navActive || !homeFocused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      Alert.alert(t('nav.endConfirm'), '', [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('nav.end'), style: 'destructive', onPress: () => engine.nav.end() },
      ]);
      return true;
    });
    return () => sub.remove();
  }, [navActive, homeFocused]);

  const moment = notice.moment;
  const wazeNotice = useApp((s) => s.wazeNotice);
  const parkWarn = useApp((s) => s.parkWarn);
  const pill = notice.action === 'pill';
  const momentText = (() => {
    if (!moment) return '';
    const curFriends = useApp.getState().friends;
    if (moment.kind === 'passPlace') {
      const place = useApp.getState().places.find((p) => p.id === moment.placeId);
      return t('notif.passPlace', {
        name: curFriends[moment.owner]?.profile.name ?? '',
        place: place?.name ?? '',
      });
    }
    const name = (id: string) => curFriends[id]?.profile.name ?? useApp.getState().me?.name ?? '';
    return t('notif.friendsNear', { a: name(moment.a), b: name(moment.b), dist: `${moment.distanceM} m` });
  })();

  /** The crew in view, as the Crew screen would have offered. */
  const inviteToCrew = () => router.push({ pathname: '/invite', params: { crew: useApp.getState().circle?.id } });

  return (
    <View style={{ flex: 1 }}>
      <CrewMapView
        ref={map}
        visible={mapVisible}
        onViewport={onViewport}
        ornaments={ornaments}
        onFriendPress={openFriend}
        onSelfPress={() => router.push('/avatar')}
        onHazardPress={(h) => router.push({ pathname: '/hazard/[id]', params: { id: h.id } })}
        onPlacePress={(p) => router.push({ pathname: '/place/[id]', params: { id: p.id } })}
        onLongPress={(lat, lng) => {
          // Answering "where do you want me?" with a dropped pin (D47): read latest params via ref because CrewMapView is memoized.
          const { pinFor: pf, pinNote: pn } = pinRef.current;
          if (pf) {
            void engine.asks.answerWhere(pf, { name: t('ask.pinName'), lat, lng }, pn ?? '');
            router.setParams({ pinFor: '', pinNote: '' });
            return;
          }
          router.push({ pathname: '/places/edit', params: { lat: String(lat), lng: String(lng) } });
        }}
      />

      {/* Top: navigation banners while guiding, otherwise search + settings */}
      <View
        style={[
          styles.top,
          {
            top: insets.top + 8,
            left: insets.left,
            right: wide ? 'auto' : insets.right,
            width: wide ? colW : undefined,
          },
        ]}
        onLayout={onLayout.top}
      >
        <NavTopSlot
          compact={wide}
          fallback={
            !plan.secondary ? null : (
              <View style={styles.searchRow}>
                <Bouncy
                  testID="open-search"
                  accessibilityLabel={t('map.search')}
                  onPress={() => router.push('/search')}
                  style={[styles.search, { backgroundColor: th.glass, borderColor: th.separator }, elevation.mid]}
                >
                  <Icon name="search" size={22} color={th.textSoft} />
                  <Text style={[type.body, { color: th.textSoft, flex: 1 }]}>{t('map.search')}</Text>
                  {ghost && (
                    <View
                      testID="map-ghost"
                      accessibilityLabel={t('map.ghost')}
                      style={[styles.ghost, { backgroundColor: th.accentSoft }]}
                    >
                      <Icon name="ghost" size={18} color={th.accent} />
                    </View>
                  )}
                </Bouncy>
                {driving && (
                  <IconButton
                    testID="open-drive-along"
                    icon="users"
                    label={t('da.title')}
                    size={54}
                    onPress={() => router.push('/drive-along')}
                  />
                )}
                {!driving && (
                  <Bouncy
                    testID="open-menu"
                    accessibilityLabel={t('menu.title')}
                    scaleTo={0.9}
                    onPress={() => router.push('/menu')}
                    style={[styles.menu, { backgroundColor: th.glass, borderColor: th.separator }, elevation.mid]}
                  >
                    {myAvatar ? <AvatarStill avatar={myAvatar} size={46} /> : <Icon name="person" size={24} color={th.accent} />}
                  </Bouncy>
                )}
              </View>
            )
          }
        />
        <View style={[styles.syncRow, !driving && !wide && styles.besideWordmark]}>
          <SilentSosIcon />
          {!driving && <CrewFilterMenu />}
          <SyncChip />
          {driving && (queue.chip || notice.deferred > 0) && (
            <QueueChip count={(queue.chip?.count ?? 0) + notice.deferred} />
          )}
        </View>
        <FreeDriveBar motion={motion} />
        <FollowBanner />
        {pickup && (
          <View style={[styles.troubleBanner, !driving && !wide && styles.besideControls, { backgroundColor: pickup.sent ? th.ok : th.accent }]} testID="pickup-approach-banner">
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(`/friend/${encodeURIComponent(pickup.id)}`)}
              style={styles.troubleBody}
            >
              <Icon name="car" size={18} color={pickup.sent ? '#FFFFFF' : th.onAccent} />
              <Text style={[type.small, { color: pickup.sent ? '#FFFFFF' : th.onAccent, flexShrink: 1 }]} numberOfLines={1}>
                {pickup.sent
                  ? t('pickup.outsideSent', { name: pickup.name })
                  : t('pickup.approaching', { name: pickup.name, dist: formatDistance(pickup.distanceM, lang()) })}
              </Text>
            </Pressable>
            <Pressable
              testID="pickup-approach-dismiss"
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              hitSlop={8}
              onPress={() => engine.companions.dismissPickup()}
              style={styles.troubleClose}
            >
              <Icon name="close" size={16} color={pickup.sent ? '#FFFFFF' : th.onAccent} />
            </Pressable>
          </View>
        )}
        {mapboxKeyTrouble && troubleDismissed !== mapboxKeyTrouble && (
          <View style={[styles.troubleBanner, !driving && !wide && styles.besideControls, { backgroundColor: th.danger }]} testID="mapbox-key-trouble-banner">
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push('/settings/mapbox-key' as never)}
              style={styles.troubleBody}
            >
              <Icon name="warning" size={18} color="#FFFFFF" />
              <Text style={[type.small, { color: '#FFFFFF', flexShrink: 1 }]} numberOfLines={2}>
                {t(`mapboxKey.trouble.${mapboxKeyTrouble}`)}
              </Text>
            </Pressable>
            <Pressable
              testID="mapbox-key-trouble-dismiss"
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              hitSlop={8}
              onPress={() => setTroubleDismissed(mapboxKeyTrouble)}
              style={styles.troubleClose}
            >
              <Icon name="close" size={16} color="#FFFFFF" />
            </Pressable>
          </View>
        )}
      </View>

      {!driving && (
        <View style={[styles.side, { top: sideTop, right: lay.gutterR }]}>
          <ControlGroup
            items={[
              {
                testID: 'open-crew',
                icon: 'crew',
                label: t('circle.title'),
                badge: crewUnread,
                onPress: () => router.push('/crew'),
              },
              { testID: 'open-layers', icon: 'layers', label: t('layers.title'), onPress: () => router.push('/layers') },
            ]}
          />
        </View>
      )}
      {driving && !plan.secondary ? null : showSheet && !wide && !driving ? (
        <Animated.View style={[styles.recenter, { right: lay.gutterR }, recenterSheet]}>
          <IconButton
            testID="recenter"
            icon="locate"
            label={t('map.me')}
            size={52}
            onPress={() => map.current?.recenter()}
          />
        </Animated.View>
      ) : (
        <View
          style={[
            styles.recenter,
            wide && driving
              ? { top: insets.top + 8 }
              : {
                  bottom: driving
                    ? layout.report
                      ? Math.max(insets.bottom + 264, lay.height - layout.report.y + 12)
                      : insets.bottom + 264
                    : wide && showSheet
                      ? insets.bottom + 24
                      : aboveCarousel,
                },
            { right: lay.gutterR },
          ]}
        >
          <IconButton
            testID="recenter"
            icon="locate"
            label={t('map.me')}
            size={52}
            onPress={() => map.current?.recenter()}
          />
        </View>
      )}

      {driving ? (
        <>
          <View
            style={[
              styles.speed,
              {
                bottom: insets.bottom + (wide ? 12 : 20),
                left: wide ? lay.gutterL + lay.panelW + 12 : lay.gutterL,
              },
            ]}
            onLayout={onLayout.speed}
          >
            <MusicCard collapsed={!plan.secondary || undefined} />
            <SpeedBadge />
          </View>
          <View
            style={[styles.report, { bottom: insets.bottom + (wide ? 12 : 20), right: lay.gutterR }]}
            onLayout={onLayout.report}
          >
            <ReportBar size={plan.primaryDp} music={<MusicButton size={plan.primaryDp} besideCard={plan.secondary} />} />
          </View>
          {navActive && (
            <View
              style={[
                styles.navFooter,
                wide
                  ? { left: lay.gutterL, width: lay.panelW, right: 'auto', bottom: insets.bottom + 12 }
                  : { bottom: insets.bottom + 20 },
                { backgroundColor: th.card },
                elevation.high,
              ]}
              onLayout={onLayout.footer}
            >
              <NavFooterSlot endDp={plan.primaryDp} dangerBg={th.danger} onShare={() => router.push('/drive-along')} />
            </View>
          )}
          <View
            style={[
              styles.still,
              {
                // On phones the trip bar grows a chip line: stay above it.
                bottom: insets.bottom + (wide ? 112 : Math.max(140, navActive && layout.footer ? layout.footer.height + 28 : 0)),
                // Stay between the speed/limit-sign column and the report column: a wide banner must never cover either.
                left: layout.speed ? layout.speed.x + layout.speed.width + 8 : 14,
                right: layout.report ? Math.max(14, lay.width - layout.report.x + 8) : 14,
              },
            ]}
          >
            <FasterOffer motion={motion} />
            <LiveMovedNotice motion={motion} />
            {navActive && <BestStopButton />}
            <CopilotPrompt />
            <CopilotBar />
            <StillThere />
            <RouteNoticeBanner />
          </View>
          <View pointerEvents="box-none" style={[styles.roadWarn, { top: chromeBottom + 6, left: lay.gutterL + 60, right: lay.gutterR + 124 }]}>
            <RoadWarnBanner />
          </View>
          <WeatherCorner style={{ top: chromeBottom + (wide ? 4 : 30), right: lay.gutterR }} />
          <CompanionOverlay top={layout.top ? layout.top.y + layout.top.height : insets.top + 64} />
        </>
      ) : showSheet ? (
        <CrewmateSheet
          height={sheetH}
          bottomInset={insets.bottom}
          leftInset={insets.left}
          topReserved={topReserved}
          wide={wide}
          panelW={lay.panelW}
          onFocus={focusFriend}
          onInvite={inviteToCrew}
          onOpen={(f) => openFriend(f.profile.deviceId)}
        />
      ) : (
        <View
          style={[
            styles.carousel,
            { bottom: insets.bottom + 8, left: insets.left, height: DECK_VIEW_H },
            wide ? { width: lay.panelW + 28, right: 'auto' } : { right: insets.right },
          ]}
          onLayout={onLayout.carousel}
        >
          {friendCount === 0 ? null : (
            <CrewDeck
              ids={deckIds}
              renderCard={renderDeckCard}
              onFocus={focusFriend}
              onInvite={inviteToCrew}
            />
          )}
          <FriendActions
            friend={actionsFor}
            onClose={() => setActionsFor(null)}
            onLocate={locateFriend}
            order={actionsFor ? { index: deckIds.indexOf(actionsFor.profile.deviceId), count: deckIds.length, onMove: moveDeck } : undefined}
          />
        </View>
      )}

      <GroupDriveCards top={layout.top ? layout.top.y + layout.top.height : insets.top + 64} />
      <AskCards top={layout.top ? layout.top.y + layout.top.height : insets.top + 64} />
      <MeetupCards top={layout.top ? layout.top.y + layout.top.height : insets.top + 64} />
      <RegroupCards top={layout.top ? layout.top.y + layout.top.height : insets.top + 64} />
      {routine && (
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            top: (layout.top ? layout.top.y + layout.top.height : insets.top + 64) + 4,
            left: lay.gutterL,
            maxWidth: wide ? lay.panelW : '80%',
            gap: 6,
          }}
        >
          <Toast
            testID="routine-suggestion"
            icon="pin"
            message={t('routine.heading', { place: routine.name })}
            onPress={() => {
              clearRoutine();
              router.push({ pathname: '/route', params: { name: routine.name, lat: String(routine.lat), lng: String(routine.lng) } });
            }}
          />
          {routineShare.length > 0 && (
            <Toast
              testID="routine-share-eta"
              icon="share"
              message={t('routine.shareWith', { names: routineShare.join(', ') })}
              onPress={() => {
                clearRoutine();
                router.push({ pathname: '/route', params: { name: routine.name, lat: String(routine.lat), lng: String(routine.lng), share: '1' } });
              }}
            />
          )}
        </View>
      )}
      {!!pinFor && (
        <Toast
          testID="ask-pin-hint"
          tone="sun"
          icon="pin"
          message={t('ask.pinHint')}
          onPress={() => router.setParams({ pinFor: '', pinNote: '' })}
          style={{ position: 'absolute', top: insets.top + 12, left: 16, right: 16 }}
        />
      )}
      {wazeNotice && (
        <Toast
          key={wazeNotice.at}
          testID="waze-notice"
          icon={wazeNotice.kind === 'down' ? 'bellOff' : 'bell'}
          message={t(wazeNotice.kind === 'down' ? 'hz.sourceDown' : 'hz.wazeUp')}
          // Brief pill under the top stack (clear of the route, next turn and speed); dismisses itself (D76).
          style={[styles.moment, { top: (layout.top ? layout.top.y + layout.top.height : insets.top + 64) + 4, left: lay.gutterL, maxWidth: wide ? lay.panelW : '60%' }]}
        />
      )}
      {parkWarn && (
        <Toast
          key={parkWarn.at}
          testID="park-warn"
          tone="sun"
          icon="pin"
          message={parkWarn.text}
          style={[styles.moment, { top: (layout.top ? layout.top.y + layout.top.height : insets.top + 64) + 4, left: lay.gutterL, maxWidth: wide ? lay.panelW : '60%' }]}
        />
      )}
      {moment && (
        <Toast
          testID="moment-toast"
          tone="sun"
          icon={moment.kind === 'passPlace' ? 'pin' : 'wave'}
          message={momentText}
          // While driving: a brief pill under the top stack (clear of the route, next turn and speed); browsing: above the carousel.
          style={
            pill
              ? [
                  styles.moment,
                  {
                    top: (layout.top ? layout.top.y + layout.top.height : insets.top + 64) + 4,
                    left: lay.gutterL,
                    maxWidth: wide ? lay.panelW : '60%',
                  },
                ]
              : [
                  styles.moment,
                  { bottom: aboveCarousel + 4, left: lay.gutterL, maxWidth: wide ? lay.panelW + 80 : '76%' },
                ]
          }
          onPress={notice.dismiss}
        />
      )}

      {!driving && (
        <View style={[styles.still, { bottom: aboveCarousel + 56 }]}>
          <TripEndCard />
        </View>
      )}


      {/* Chat bubbles: left edge, below the top chrome and the driving pill row; the side controls sit on the right. */}
      <MsgBlips top={chromeBottom + 60} left={lay.gutterL} />
      {driving && <MusicDrawer />}
      {locating && (
        <LocatePill
          id={locating}
          driving={driving}
          style={{
            left: wide ? lay.gutterL : insets.left + 12,
            width: wide ? lay.panelW : undefined,
            right: wide ? undefined : insets.right + 12,
            // Above the crew sheet / deck when browsing; above the speed, report and ETA boxes while driving.
            bottom: pillBottom(
              (driving ? [layout.speed, layout.report, layout.footer] : []).filter((r): r is LayoutRectangle => !!r),
              lay.height,
              driving ? insets.bottom + 20 : showSheet ? collapsedH + 8 : aboveCarousel,
              wide ? { x: lay.gutterL, width: lay.panelW } : { x: 0, width: lay.width },
            ),
          }}
        />
      )}
      <EmoteOverlay occupied={occupied} routePoints={EMPTY_ROUTE_PTS} />
      <NavSummarySheet />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { position: 'absolute', left: 0, right: 0 },
  syncRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginHorizontal: 14, marginTop: 6 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 14 },
  search: {
    flex: 1,
    height: 54,
    borderRadius: 27,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  menu: { width: 54, height: 54, borderRadius: 27, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  ghost: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  side: { position: 'absolute', right: 14 },
  recenter: { position: 'absolute', right: 14 },
  carousel: { position: 'absolute', left: 0, right: 0 },
  speed: { position: 'absolute', left: 14, gap: 10, alignItems: 'flex-start' },
  report: { position: 'absolute', right: 14 },
  still: { position: 'absolute', alignItems: 'center' },
  roadWarn: { position: 'absolute', alignItems: 'flex-start' },
  navFooter: {
    position: 'absolute',
    left: 130,
    right: 100,
    minHeight: 80,
    borderRadius: radius.l,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  endBtn: { borderRadius: radius.m, paddingHorizontal: 18, minHeight: 48, justifyContent: 'center' },
  moment: { position: 'absolute', left: 14, maxWidth: '76%' },
  /** The Mapbox wordmark sits at the right end of this row. */
  besideWordmark: { marginRight: 126 },
  /** Leaves the two map buttons on the right uncovered. */
  besideControls: { marginRight: 78 },
  troubleBanner: {
    marginHorizontal: 14,
    marginTop: 6,
    borderRadius: radius.m,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    paddingRight: 6,
    minHeight: 44,
  },
  troubleBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  troubleClose: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
});
