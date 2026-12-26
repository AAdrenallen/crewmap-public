import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  Image,
  Keyboard,
  Linking,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrowseError, platform, type MediaAction, type MediaBrowseItem } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { MUSIC, PROVIDERS, parseSongInput, parseSongLink, pickMatch, type TrackRef } from '@crewmap/shared/music';
import { engine } from '../../core/engine';
import { resolveSongLink, searchCatalog, useMusic } from '../../core/musicQueue';
import { useApp } from '../../core/store';
import { Icon } from '../kitIcons';
import { useLayoutMode } from '../layout';
import { elevation, font, radius, type, useTheme } from '../theme';
import { useNowPlaying } from './MusicCard';
import { MusicIcon, type MusicGlyph } from './MusicIcons';
import { useMusicUi } from './musicState';

/**
 * In-app music drawer for Spotify, YouTube Music, Apple Music, Tidal, Deezer, and Crew/Convoy Sync:
 * - Real Now Playing transport controls (CrewMap's own audio is never captured as a music player).
 * - Direct Play / Queue search bar (no fake hardcoded playlists).
 * - Real MediaBrowserService playlists & session queue when exposed by the player.
 * - One-tap Crew Queue & Convoy Cross-Car Playback Match.
 */
export function MusicDrawer() {
  const open = useMusicUi((s) => s.drawerOpen);
  if (!open) return null;
  return <MusicDrawerBody />;
}

function MusicDrawerBody() {
  const router = useRouter();
  const open = useMusicUi((s) => s.drawerOpen);
  const close = useMusicUi((s) => s.closeDrawer);
  const th = useTheme();
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const np = useNowPlaying();
  const host = useMusic((s) => s.host);
  const guests = useMusic((s) => s.guests);
  const syncHost = useMusic((s) => s.syncHost);
  // D148: the player must act (unsure match, one-tap open, different song): shown here so the queue never stalls unseen.
  const curId = useMusic((s) => s.host?.queue.current?.id ?? null);
  const choice = useMusic((s) => (s.choice?.id === curId ? s.choice : null));
  const prompt = useMusic((s) => (s.prompt?.id === curId ? s.prompt : null));
  const wrong = useMusic((s) => !!curId && s.wrong === curId);
  const [queueing, setQueueing] = useState(false);
  const crews = useApp((s) => s.crews);
  const allFriends = useApp((s) => s.allFriends);

  const am = platform.media.appleMusic;
  const [amAuth, setAmAuth] = useState<'granted' | 'denied' | 'undetermined'>(() => am?.auth() ?? 'denied');
  const [hasAccess, setHasAccess] = useState(() => platform.media.hasAccess());
  const [apps, setApps] = useState(() => platform.media.installed());
  const [selectedPkg, setSelectedPkg] = useState<string | null>(() => platform.media.preferred());
  const [kbHeight, setKbHeight] = useState(0);
  const [openErr, setOpenErr] = useState('');
  const browseGen = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => platform.media.onAppsChange?.(setApps), []);
  useEffect(() => {
    const showEv = platform.os === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEv = platform.os === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const sSub = Keyboard.addListener(showEv, (e) => setKbHeight(e.endCoordinates?.height ?? 0));
    const hSub = Keyboard.addListener(hideEv, () => setKbHeight(0));
    return () => {
      sSub.remove();
      hSub.remove();
    };
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      if (am) setAmAuth(am.auth());
      setHasAccess(platform.media.hasAccess());
    });
    return () => sub.remove();
  }, [am]);
  const [items, setItems] = useState<MediaBrowseItem[]>([]);
  const [folderStack, setFolderStack] = useState<{ id: string; title: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');

  const slide = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;

  const activePkg = selectedPkg ?? np?.pkg ?? apps[0]?.pkg ?? null;
  const activeLabel = useMemo(
    () => apps.find((a) => a.pkg === activePkg)?.label ?? np?.app ?? t('music.open'),
    [apps, activePkg, np?.app],
  );
  const currentParent = folderStack.length > 0 ? folderStack[folderStack.length - 1]!.id : null;
  const activeGuest = guests.find((g) => g.joined) ?? guests[0] ?? null;

  useEffect(() => {
    if (!open) return;
    if (am) setAmAuth(am.auth());
    setHasAccess(platform.media.hasAccess());
    dragY.setValue(0);
    slide.setValue(0);
    Animated.spring(slide, { toValue: 1, useNativeDriver: true, friction: 8, tension: 75 }).start();
  }, [open, slide, dragY, am]);

  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (folderStack.length > 0) {
        setFolderStack((st) => st.slice(0, -1));
        return true;
      }
      close();
      return true;
    });
    return () => sub.remove();
  }, [open, folderStack.length, close]);

  const loadBrowse = useCallback(async () => {
    const gen = ++browseGen.current;
    if (!open || !activePkg || !hasAccess) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    // A player that refuses browsing still has its queue here.
    const next = await platform.media.browse(activePkg, currentParent).catch((e: unknown) => (e instanceof BrowseError ? e.items : []));
    if (browseGen.current !== gen || !openRef.current) return;
    setItems(next);
    setLoading(false);
  }, [open, activePkg, currentParent, hasAccess]);

  useEffect(() => {
    void loadBrowse();
  }, [loadBrowse, np?.title]);

  const dismissAnimated = useCallback(() => {
    Animated.timing(slide, { toValue: 0, duration: 180, useNativeDriver: true }).start(() => close());
  }, [slide, close]);

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => g.dy > 12 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => dragY.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 72 || g.vy > 0.75) dismissAnimated();
        else Animated.spring(dragY, { toValue: 0, useNativeDriver: true, friction: 7 }).start();
      },
    }),
  ).current;

  const chooseApp = (pkg: string) => {
    engine.musicQueues.setPlayerApp(pkg);
    setSelectedPkg(pkg);
    if (am) setAmAuth(am.auth());
    setHasAccess(platform.media.hasAccess());
    setFolderStack([]);
    setItems([]);
  };

  const act = (a: MediaAction) => {
    if (!platform.media.control(a) && activePkg) {
      platform.media.playItem(activePkg, 'open', '');
    }
  };

  const playQuery = () => {
    const q = query.trim();
    if (!q) return;
    const parsed = parseSongInput(q);
    platform.media.playSearch(
      { query: q, title: parsed?.title ?? q, artist: parsed?.artist ?? '' },
      activePkg ?? undefined,
    );
    setQuery('');
  };

  /**
   * D148: a pasted song link from any service is read keylessly (ids, title, art); typed text gets the catalog's ids
   * only when the top hit clearly matches what was typed. A link without a readable title opens the queue screen.
   */
  const queueQueryForCrew = async () => {
    const q = query.trim();
    if (!q || queueing) return;
    if (!host && !activeGuest?.joined) return;
    setQueueing(true);
    let song: { title: string; artist: string; url: string | null; ref?: TrackRef } = parseSongInput(q);
    if (parseSongLink(q)) {
      const r = await resolveSongLink(q);
      if (typeof r === 'object' && r.title) song = { title: r.title, artist: r.artist, url: r.url, ref: r.ref };
    } else if (song.title) {
      const found = await searchCatalog(q, MUSIC.searchLimit);
      const m = pickMatch({ title: song.title, artist: song.artist }, found.hits);
      if (m.sure) song = { title: m.sure.title, artist: m.sure.artist, url: null, ref: m.sure.ref };
    }
    setQueueing(false);
    if (!song.title) {
      openCrewQueueScreen();
      return;
    }
    if (host) engine.musicQueues.hostQueue(song);
    else if (activeGuest?.joined) void engine.musicQueues.queueTo(activeGuest.host, song);
    setQuery('');
  };

  const onTapItem = (it: MediaBrowseItem) => {
    if (it.browsable || it.kind === 'folder') {
      setFolderStack((st) => [...st, { id: it.id, title: it.title }]);
      return;
    }
    const kind = it.kind === 'queue' ? 'queue' : it.kind === 'search' ? 'search' : 'media';
    platform.media.playItem(activePkg, kind, it.id);
  };

  const openCrewQueueScreen = () => {
    const crewId = crews[0]?.id;
    close();
    router.push(crewId ? { pathname: '/music', params: { crew: crewId } } : '/music');
  };

  const playlists = items.filter((i) => i.kind !== 'queue');
  const queue = items.filter((i) => i.kind === 'queue');

  const transportBtn = (glyph: MusicGlyph, label: string, onPress: () => void, primary = false, testID?: string) => (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.tBtn,
        primary ? { width: 64, height: 64, borderRadius: 32, backgroundColor: th.accent } : { width: 52, height: 52, borderRadius: 26, backgroundColor: th.cardAlt },
        pressed && { opacity: 0.75 },
      ]}
    >
      <MusicIcon name={glyph} size={primary ? 32 : 26} color={primary ? th.onAccent : th.text} />
    </Pressable>
  );

  const availH = Math.max(120, lay.height - insets.top - Math.max(insets.bottom + 24, kbHeight + 16));
  const drawerBottom = Math.max(insets.bottom + 12, kbHeight + 8);

  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, styles.layer]}>
      <Pressable testID="music-drawer-backdrop" accessibilityRole="button" accessibilityLabel={t('common.close')} style={styles.backdrop} onPress={dismissAnimated} />
      <Animated.View
        testID="music-drawer"
        style={[
          styles.drawer,
          lay.wide
            ? { right: insets.right + 12, bottom: drawerBottom, width: Math.min(390, lay.width * 0.48), maxHeight: availH }
            : { left: 10, right: 10, bottom: drawerBottom, maxHeight: Math.min(540, lay.height * 0.68, availH) },
          {
            backgroundColor: th.card,
            borderColor: th.border,
            opacity: slide,
            transform: [
              {
                translateY: Animated.add(
                  slide.interpolate({ inputRange: [0, 1], outputRange: [260, 0] }),
                  dragY,
                ),
              },
            ],
          },
          elevation.high,
        ]}
      >
        {/* Drag handle + header */}
        <View {...pan.panHandlers} style={[styles.headerArea, { borderBottomColor: th.separator }]}>
          <View style={[styles.grabber, { backgroundColor: th.border }]} />
          <View style={styles.headRow}>
            {folderStack.length > 0 ? (
              <Pressable testID="music-back" accessibilityRole="button" accessibilityLabel={t('common.back')} onPress={() => setFolderStack((st) => st.slice(0, -1))} hitSlop={8} style={styles.iconHit}>
                <Icon name="back" size={20} color={th.text} />
              </Pressable>
            ) : (
              <MusicIcon name="note" size={22} color={th.accent} />
            )}
            <Text style={[type.headline, font('bold'), { color: th.text, flex: 1 }]} numberOfLines={1}>
              {folderStack.length > 0 ? folderStack[folderStack.length - 1]!.title : activeLabel}
            </Text>
            {activePkg && (
              <Pressable
                testID="music-open-external"
                accessibilityRole="button"
                accessibilityLabel={t('music.openApp', { app: activeLabel })}
                onPress={() => {
                  setOpenErr('');
                  if (platform.os === 'ios') {
                    void platform.media.openSplit(activePkg).then((res) => {
                      if (!openRef.current) return;
                      if (res !== 'none') close();
                      else setOpenErr(t('mq.notInstalled', { app: activeLabel }));
                    });
                  } else if (platform.media.playItem(activePkg, 'open', '')) {
                    close();
                  } else {
                    setOpenErr(t('mq.notInstalled', { app: activeLabel }));
                  }
                }}
                style={[styles.openChip, { backgroundColor: th.cardAlt, borderColor: th.border }]}
              >
                <Text style={[type.caption, font('semibold'), { color: th.textSoft }]}>{t('music.openApp', { app: activeLabel })}</Text>
              </Pressable>
            )}
            <Pressable testID="music-drawer-close" accessibilityRole="button" accessibilityLabel={t('common.close')} hitSlop={8} onPress={dismissAnimated} style={styles.iconHit}>
              <Icon name="close" size={20} color={th.textSoft} />
            </Pressable>
          </View>

          {/* App switcher chips */}
          {apps.length > 1 && folderStack.length === 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.appChips}>
              {apps.map((a) => {
                const active = a.pkg === activePkg;
                return (
                  <Pressable
                    key={a.pkg}
                    testID={`music-app-${a.pkg}`}
                    onPress={() => chooseApp(a.pkg)}
                    style={[
                      styles.appChip,
                      { backgroundColor: active ? th.accentSoft : th.cardAlt, borderColor: active ? th.accent : th.border },
                    ]}
                  >
                    <Text style={[type.caption, font('bold'), { color: active ? th.accent : th.textSoft }]}>{a.label}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>

        {!hasAccess && platform.os === 'android' ? (
          <View style={styles.accessBox}>
            <Text style={[type.small, { color: th.textSoft, textAlign: 'center' }]}>{t('music.noAccess')}</Text>
            <Pressable
              testID="music-grant-access"
              onPress={() => void platform.externalNavStatus.requestAccess()}
              style={[styles.grantBtn, { backgroundColor: th.accent }]}
            >
              <Text style={[type.small, font('bold'), { color: th.onAccent }]}>{t('set.navStatus')}</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {/* Now Playing Hero + Transport */}
            {folderStack.length === 0 && (
              <View style={[styles.nowBox, { backgroundColor: th.cardAlt }]}>
                <View style={styles.nowRow}>
                  {np?.art ? (
                    <Image source={{ uri: np.art }} style={styles.cover} />
                  ) : (
                    <View style={[styles.cover, styles.coverPlaceholder, { backgroundColor: th.separator }]}>
                      <MusicIcon name="note" size={28} color={th.textSoft} />
                    </View>
                  )}
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[type.headline, font('bold'), { color: th.text }]} numberOfLines={1}>
                      {np?.title ?? activeLabel}
                    </Text>
                    {np?.artist ? (
                      <Text style={[type.small, { color: th.textSoft }]} numberOfLines={1}>
                        {np.artist}
                      </Text>
                    ) : null}
                  </View>
                </View>
                {platform.media.hasAccess() ? (
                  <View style={styles.transportRow}>
                    {transportBtn('prev', t('music.prev'), () => act('previous'), false, 'music-drawer-prev')}
                    {transportBtn(np?.playing ? 'pause' : 'play', t(np?.playing ? 'music.pause' : 'music.play'), () => act('toggle'), true, 'music-drawer-toggle')}
                    {transportBtn('next', t('music.next'), () => act('next'), false, 'music-drawer-next')}
                    {np?.canNextPlaylist && transportBtn('list', t('music.nextPlaylist'), () => act('nextPlaylist'), false, 'music-drawer-next-list')}
                  </View>
                ) : platform.os === 'ios' && am && activePkg === 'music' && amAuth !== 'granted' ? (
                  <View style={{ gap: 8, alignItems: 'center' }}>
                    {amAuth === 'denied' && (
                      <Text style={[type.caption, { color: th.textSoft, textAlign: 'center' }]}>{t('mq.amDenied')}</Text>
                    )}
                    <Pressable
                      testID="music-drawer-am-allow"
                      onPress={() => {
                        if (amAuth === 'denied') {
                          void Linking.openSettings().catch(() => undefined);
                          return;
                        }
                        void am.requestAuth().then((st) => {
                          setAmAuth(st);
                          setHasAccess(platform.media.hasAccess());
                          if (st === 'granted') void loadBrowse();
                        });
                      }}
                      style={[styles.grantBtn, { backgroundColor: th.accent }]}
                    >
                      <Text style={[type.small, font('bold'), { color: th.onAccent }]}>
                        {amAuth === 'denied' ? t('onb.openSettings') : t('mq.amAllow')}
                      </Text>
                    </Pressable>
                  </View>
                ) : platform.os === 'ios' && activePkg !== 'music' ? (
                  <Text style={[type.caption, { color: th.textSoft, textAlign: 'center' }]}>{t('music.iosThirdParty')}</Text>
                ) : null}
                {!!openErr && (
                  <Text style={[type.caption, { color: th.danger, textAlign: 'center' }]}>{openErr}</Text>
                )}
              </View>
            )}

            {/* Direct Song / Artist / Playlist Search & Crew Queue Input */}
            {folderStack.length === 0 && (
              <View style={styles.searchRow}>
                <TextInput
                  testID="music-search-input"
                  value={query}
                  onChangeText={setQuery}
                  onSubmitEditing={playQuery}
                  placeholder={t('music.searchPlaceholder')}
                  placeholderTextColor={th.textFaint}
                  returnKeyType="search"
                  style={[styles.searchInput, { backgroundColor: th.cardAlt, borderColor: th.border, color: th.text }]}
                />
                <Pressable
                  testID="music-search-play"
                  onPress={playQuery}
                  disabled={!query.trim()}
                  style={[styles.actionPill, { backgroundColor: th.accent, opacity: query.trim() ? 1 : 0.45 }]}
                >
                  <Text style={[type.caption, font('bold'), { color: th.onAccent }]}>{t('music.playNow')}</Text>
                </Pressable>
                {(host || activeGuest?.joined) && (
                  <Pressable
                    testID="music-search-queue"
                    onPress={() => void queueQueryForCrew()}
                    disabled={!query.trim() || queueing}
                    style={[styles.actionPill, { backgroundColor: th.accentSoft, borderWidth: 1, borderColor: th.accent, opacity: query.trim() ? 1 : 0.45 }]}
                  >
                    <Text style={[type.caption, font('bold'), { color: th.accent }]}>{t('music.queueForCrew')}</Text>
                  </Pressable>
                )}
              </View>
            )}

            {/* Crew & Convoy Shared Queue + Cross-Car Match */}
            {folderStack.length === 0 && (crews.length > 0 || host || activeGuest) && (
              <View style={[styles.convoyBox, { backgroundColor: th.cardAlt, borderColor: th.border }]}>
                <View style={styles.convoyHead}>
                  <Icon name="users" size={16} color={th.accent} />
                  <Text style={[type.small, font('bold'), { color: th.text, flex: 1 }]} numberOfLines={1}>
                    {host
                      ? `${t('mq.title')} · ${host.queue.items.length}`
                      : activeGuest
                        ? t('mq.hostOf', { name: allFriends[activeGuest.host]?.profile.name ?? t('mq.someone') })
                        : t('mq.title')}
                  </Text>
                  <Pressable testID="music-open-crew-queue" onPress={openCrewQueueScreen} style={[styles.openChip, { borderColor: th.accent }]}>
                    <Text style={[type.caption, font('bold'), { color: th.accent }]}>{t('mq.openQueue')}</Text>
                  </Pressable>
                </View>
                {host && (choice || prompt || wrong) && (
                  <Pressable
                    testID="music-drawer-attention"
                    accessibilityRole="button"
                    onPress={() => (prompt ? engine.musicQueues.openPrompt(prompt) : openCrewQueueScreen())}
                    style={[styles.actionPill, { backgroundColor: th.accent, alignSelf: 'flex-start' }]}
                  >
                    <Text style={[type.caption, font('bold'), { color: th.onAccent }]}>
                      {prompt ? t('mq.openIn', { app: PROVIDERS.find((p) => p.id === prompt.app)?.label ?? t('mq.playerApp') }) : wrong ? t('mq.wrongSong') : t('mq.pickOne')}
                    </Text>
                  </Pressable>
                )}
                {activeGuest?.joined && (
                  <View style={styles.convoyActions}>
                    <Pressable
                      testID="music-drawer-match-toggle"
                      onPress={() => engine.musicQueues.setConvoySync(syncHost === activeGuest.host ? null : activeGuest.host)}
                      style={[
                        styles.actionPill,
                        {
                          backgroundColor: syncHost === activeGuest.host ? th.accent : th.card,
                          borderWidth: 1,
                          borderColor: th.accent,
                        },
                      ]}
                    >
                      <Text style={[type.caption, font('bold'), { color: syncHost === activeGuest.host ? th.onAccent : th.accent }]}>
                        {syncHost === activeGuest.host ? t('mq.matching') : t('mq.matchCar')}
                      </Text>
                    </Pressable>
                    {activeGuest.cur && (
                      <Pressable
                        testID="music-drawer-match-now"
                        onPress={() => engine.musicQueues.matchHostNow(activeGuest.host)}
                        style={[styles.actionPill, { backgroundColor: th.card, borderWidth: 1, borderColor: th.border }]}
                      >
                        <Text style={[type.caption, font('semibold'), { color: th.text }]}>{t('mq.matchNow')}</Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            )}

            {/* Real MediaBrowser Playlists/Folders (only shown when the player exposes real items) */}
            {loading && <ActivityIndicator size="small" color={th.accent} style={{ marginVertical: 6 }} />}

            {playlists.length > 0 && (
              <View style={{ gap: 8 }}>
                <Text style={[type.caption, font('bold'), { color: th.textSoft, textTransform: 'uppercase', letterSpacing: 0.5 }]}>
                  {t('music.playlists')}
                </Text>
                {playlists.map((it) => (
                  <Pressable
                    key={`pl-${it.id}`}
                    testID={`music-item-${it.id}`}
                    onPress={() => onTapItem(it)}
                    style={({ pressed }) => [
                      styles.itemRow,
                      { backgroundColor: pressed ? th.cardAlt : 'transparent', borderColor: th.separator },
                    ]}
                  >
                    {it.art ? (
                      <Image source={{ uri: it.art }} style={styles.itemArt} />
                    ) : (
                      <View style={[styles.itemArt, styles.coverPlaceholder, { backgroundColor: th.cardAlt }]}>
                        <MusicIcon name={it.browsable ? 'list' : 'play'} size={18} color={th.accent} />
                      </View>
                    )}
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={[type.body, font('semibold'), { color: th.text }]} numberOfLines={1}>
                        {it.title}
                      </Text>
                      {it.subtitle ? (
                        <Text style={[type.caption, { color: th.textSoft }]} numberOfLines={1}>
                          {it.subtitle}
                        </Text>
                      ) : null}
                    </View>
                    <Icon name={it.browsable ? 'chevronRight' : 'chevron'} size={16} color={th.textSoft} />
                  </Pressable>
                ))}
              </View>
            )}

            {/* Active Session Queue ("Up next") */}
            {folderStack.length === 0 && queue.length > 0 && (
              <View style={{ gap: 6 }}>
                <Text style={[type.caption, font('bold'), { color: th.textSoft, textTransform: 'uppercase', letterSpacing: 0.5 }]}>
                  {t('music.queue')}
                </Text>
                {queue.map((q) => (
                  <Pressable
                    key={`q-${q.id}`}
                    testID={`music-queue-${q.id}`}
                    onPress={() => onTapItem(q)}
                    style={({ pressed }) => [
                      styles.itemRow,
                      { backgroundColor: pressed ? th.cardAlt : 'transparent', borderColor: th.separator },
                    ]}
                  >
                    <View style={[styles.itemArt, styles.coverPlaceholder, { backgroundColor: th.cardAlt }]}>
                      <MusicIcon name="play" size={16} color={th.textSoft} />
                    </View>
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={[type.small, font('semibold'), { color: th.text }]} numberOfLines={1}>
                        {q.title}
                      </Text>
                      {q.subtitle ? (
                        <Text style={[type.caption, { color: th.textSoft }]} numberOfLines={1}>
                          {q.subtitle}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                ))}
              </View>
            )}
          </ScrollView>
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { zIndex: 28 },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.22)' },
  drawer: {
    position: 'absolute',
    borderRadius: radius.xl,
    borderWidth: 1,
    overflow: 'hidden',
  },
  headerArea: { paddingTop: 8, paddingBottom: 10, paddingHorizontal: 14, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  grabber: { width: 40, height: 4, borderRadius: 2, alignSelf: 'center' },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconHit: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  openChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  appChips: { gap: 6, paddingTop: 2 },
  appChip: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, borderWidth: 1 },
  accessBox: { padding: 20, alignItems: 'center', gap: 12 },
  grantBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999 },
  body: { padding: 14, gap: 14 },
  nowBox: { borderRadius: radius.l, padding: 12, gap: 12 },
  nowRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cover: { width: 56, height: 56, borderRadius: 14 },
  coverPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  transportRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 },
  tBtn: { alignItems: 'center', justifyContent: 'center' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  searchInput: { flex: 1, height: 40, borderRadius: radius.m, borderWidth: 1, paddingHorizontal: 12, fontSize: 14 },
  actionPill: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: radius.m, alignItems: 'center', justifyContent: 'center' },
  convoyBox: { borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, padding: 10, gap: 8 },
  convoyHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  convoyActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: radius.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  itemArt: { width: 38, height: 38, borderRadius: 8 },
});
