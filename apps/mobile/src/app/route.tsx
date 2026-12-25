import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown } from 'react-native-reanimated';
import Svg, { Rect } from 'react-native-svg';
import { DEFAULT_ROUTE_OPTIONS, type Congestion, type NavRoute, type RouteCandidate, type RouteOptions } from '@crewmap/shared/navigation';
import { formatClock, formatDistance, formatMinutes } from '@crewmap/shared/units';
import { lang, t } from '@crewmap/shared/i18n';
import { corridorBoxes } from '@crewmap/shared/offline';
import { engine } from '../core/engine';
import { useDriveAlong } from '../core/companions';
import { finite } from '../core/errorScrub';
import { addRegion, checkRegion, loadOffline, offlineRefusal } from '../core/offlineMaps';
import { loadRouteOptions, setRouteOptions } from '../core/nav';
import { useApp } from '../core/store';
import { computeTripInsight, type DoorToDoorInsight } from '../core/tripInsights';
import { useBackClose } from '../ui/useBackClose';
import { CrewMapView } from '../ui/map/CrewMapView';
import { useLayoutMode } from '../ui/layout';
import { Badge, Bouncy, Button, Chip, EmptyState, Icon, IconButton, Sheet, Toast } from '../ui/kit';
import { font, palette, radius, type, useTheme } from '../ui/theme';
import { ExternalNavButtons } from '../ui/nav/ExternalNavButtons';
import { RouteHazards } from '../ui/nav/RouteHazards';
import { RouteOptionsPanel } from '../ui/nav/RouteOptionsPanel';
import { ShareEta } from '../ui/nav/ShareEta';
import { routeColor } from '../ui/map/routeColors';
import { appear } from '../ui/motion';

const TRAFFIC: Record<Congestion, string | null> = {
  unknown: null,
  low: palette.trafficFree,
  moderate: palette.trafficModerate,
  heavy: palette.trafficHeavy,
  severe: palette.trafficSevere,
};

/** Congestion strip along the route, segments weighted by length. */
function TrafficBar({ r, fallback }: { r: NavRoute; fallback: string }) {
  const n = r.congestion.length;
  if (n === 0 || r.cum.length < 2 || r.distanceM <= 0) return <View style={[styles.bar, { backgroundColor: fallback }]} />;
  const runs: { from: number; to: number; c: string }[] = [];
  for (let i = 0; i < n; i++) {
    const c = TRAFFIC[r.congestion[i]!] ?? fallback;
    const from = (r.cum[i] ?? 0) / r.distanceM;
    const to = (r.cum[i + 1] ?? r.distanceM) / r.distanceM;
    const last = runs[runs.length - 1];
    if (last && last.c === c) last.to = to;
    else runs.push({ from, to, c });
  }
  return (
    <View style={[styles.bar, { overflow: 'hidden' }]}>
      <Svg width="100%" height="100%" viewBox="0 0 1000 6" preserveAspectRatio="none">
        {runs.map((s, i) => (
          <Rect key={i} x={s.from * 1000} y={0} width={Math.max(1, (s.to - s.from) * 1000)} height={6} fill={s.c} />
        ))}
      </Svg>
    </View>
  );
}

/** Route preview with alternatives (traffic-aware ETAs), editable origin + swap, then Go → turn-by-turn. */
export default function RoutePreview() {
  const { name, lat, lng, fromName, fromLat, fromLng, with: withIds, share, friend } = useLocalSearchParams<{
    name: string;
    lat: string;
    lng: string;
    fromName?: string;
    fromLat?: string;
    fromLng?: string;
    with?: string;
    share?: string;
    /** The destination is this crewmate (D140): offers Live, the route follows them. */
    friend?: string;
  }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const wide = lay.wide;
  const th = useTheme();
  const navRoute = useApp((s) => s.nav?.route);
  const session = useDriveAlong((s) => s.session);
  const [routes, setRoutes] = useState<RouteCandidate[] | null>(null);
  // Live crewmate destination (D140): on by default; a re-search keeps the choice.
  const [liveOn, setLiveOn] = useState(true);
  const liveRef = useRef(liveOn);
  const liveArea = useApp((s) => (friend ? (s.allFriends[friend]?.presence?.prec ?? 'p') !== 'p' : false));
  const toggleLive = () => {
    const v = !liveRef.current;
    liveRef.current = v;
    setLiveOn(v);
    engine.nav.setLiveOn(v);
  };
  const dest = useMemo(() => ({ name: name ?? '', lat: Number(lat), lng: Number(lng) }), [name, lat, lng]);
  const customOrigin = useMemo(
    () => (fromLat && fromLng && finite(Number(fromLat)) && finite(Number(fromLng)) ? { name: fromName ?? '', lat: Number(fromLat), lng: Number(fromLng) } : null),
    [fromName, fromLat, fromLng],
  );
  const sameDest = !!session?.dest && Math.abs(session.dest.lat - dest.lat) < 1e-4 && Math.abs(session.dest.lng - dest.lng) < 1e-4;
  const selected = navRoute ?? routes?.[0]?.route ?? null;
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [opts, setOpts] = useState<RouteOptions>(DEFAULT_ROUTE_OPTIONS);
  const [optsOpen, setOptsOpen] = useState(false);
  const [optsReady, setOptsReady] = useState(false);
  const [insight, setInsight] = useState<DoorToDoorInsight | null>(null);
  // Offline map along the selected route (D79): estimate on the button; the download waits for Wi-Fi + charger.
  const [offlineReady, setOfflineReady] = useState(false);
  const [savedOffline, setSavedOffline] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!toastMsg) return;
    const id = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(id);
  }, [toastMsg]);
  useEffect(() => void loadOffline().then(() => setOfflineReady(true)), []);
  const corridor = useMemo(() => (selected && offlineReady ? corridorBoxes(selected.geometry) : null), [selected, offlineReady]);
  const corridorCheck = useMemo(() => (corridor ? checkRegion(corridor) : null), [corridor]);
  const saveCorridor = () => {
    if (!corridor || !selected) return;
    const temporary = !useApp.getState().settings.keepRouteMaps;
    void addRegion(name ?? '', 'route', corridor, false, temporary).then((c) => {
      if (c.ok) setSavedOffline(selected.id);
      setToastMsg(c.ok ? t('offline.queued') : offlineRefusal(c));
    });
  };

  const routinesOn = useApp((s) => s.settings.routines);
  const hazardAlerts = useApp((s) => s.settings.hazardAlerts);
  useEffect(() => {
    const origin = customOrigin ?? useApp.getState().fix;
    if (!routinesOn || !origin || !finite(dest.lat) || !finite(dest.lng)) {
      setInsight(null);
      return;
    }
    let live = true;
    computeTripInsight(origin, dest, useApp.getState().places).then(
      (res) => live && setInsight(res),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [dest, customOrigin, routinesOn]);

  useEffect(() => {
    void loadRouteOptions().then((o) => {
      setOpts(o);
      setOptsReady(true);
    });
  }, []);

  const changeOpts = (o: RouteOptions) => {
    setOpts(o);
    // Persist, then re-request: preview() reads the stored options.
    void setRouteOptions(o).then(() => setAttempt((n) => n + 1));
  };

  useEffect(() => {
    if (!optsReady) return;
    // Deep link or restored screen without a usable destination: nothing to route to.
    if (!finite(dest.lat) || !finite(dest.lng)) {
      setError(t('err.title'));
      return;
    }
    let live = true;
    setError(null);
    setRoutes(null);
    // The screen can be restored (process restart, reload) before the engine has booted.
    engine
      .boot()
      .then(() => engine.nav.preview(dest, customOrigin, friend ? { id: friend, on: liveRef.current } : null))
      .then((r) => {
        if (!live) return;
        // A Live toggle tapped while the routes were loading.
        engine.nav.setLiveOn(liveRef.current);
        setRoutes(r);
      })
      // Offline (D79): Directions has no on-device fallback; say so instead of a raw fetch error.
      .catch((e: Error) => live && setError(useApp.getState().online ? e.message : t('offline.noRoute')));
    return () => {
      live = false;
      if (!useApp.getState().nav?.active) useApp.getState().set({ nav: null });
    };
  }, [dest, customOrigin, attempt, optsReady, friend]);

  const swapEndpoints = () => {
    const cur = customOrigin ?? (useApp.getState().fix ? { name: t('route.currentLoc'), lat: useApp.getState().fix!.lat, lng: useApp.getState().fix!.lng } : null);
    if (!cur) return;
    router.setParams({
      name: cur.name,
      lat: String(cur.lat),
      lng: String(cur.lng),
      fromName: dest.name,
      fromLat: String(dest.lat),
      fromLng: String(dest.lng),
      // The crewmate becomes the start: a fixed point, no longer a live destination.
      friend: '',
    });
  };

  // Incidents on the selected route come from its Mapbox response: republish so their markers show on the preview map.
  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId) engine.hazards.refresh();
  }, [selectedId]);

  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
  useBackClose(close);

  return (
    <View style={{ flex: 1 }}>
      <CrewMapView initialFollow={false} onHazardPress={(h) => router.push({ pathname: '/hazard/[id]', params: { id: h.id } })} />
      {/* Wide screens: the list becomes a left panel (Google Maps style) and the map stays visible on the right. */}
      <View style={[styles.topBar, { top: insets.top + 8, left: wide ? lay.panelW + insets.left + 12 + 8 : Math.max(14, insets.left + 8) }]}>
        <IconButton testID="route-back" icon="back" label={t('common.back')} onPress={close} />
      </View>
      <View style={[styles.topBarRight, { top: insets.top + 8, right: Math.max(14, insets.right + 8) }]}>
        <IconButton testID="route-options" icon="sliders" label={t('route.options')} active={optsOpen} onPress={() => setOptsOpen((o) => !o)} />
      </View>
      {toastMsg && (
        <View style={{ position: 'absolute', top: insets.top + 64, left: 16, right: 16, alignItems: 'center', zIndex: 20 }}>
          <Toast message={toastMsg} icon="download" onPress={() => setToastMsg(null)} />
        </View>
      )}
      <Sheet style={[styles.sheet, wide ? [styles.panel, { width: lay.panelW + insets.left, paddingLeft: insets.left + 16, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }] : { paddingBottom: insets.bottom + 16, maxHeight: lay.height - insets.top - 64 }]}>
        <View style={styles.odWrap}>
          <View style={{ flex: 1, gap: 6 }}>
            <View style={styles.originRow}>
              <Bouncy
                testID="route-origin"
                accessibilityRole="button"
                accessibilityLabel={t('route.pickStart')}
                onPress={() =>
                  router.push({
                    pathname: '/search',
                    params: { pickOrigin: '1', destName: dest.name, destLat: String(dest.lat), destLng: String(dest.lng), ...(friend ? { destFriend: friend } : {}), ...(withIds ? { with: withIds } : {}) },
                  })
                }
                style={[styles.originBtn, { backgroundColor: th.cardAlt, borderColor: th.border }]}
              >
                <Icon name="locate" size={16} color={th.accent} />
                <Text style={[type.small, font('semibold'), { color: customOrigin ? th.text : th.textSoft, flex: 1 }]} numberOfLines={1}>
                  {`${t('route.from')}: ${customOrigin ? customOrigin.name : t('route.currentLoc')}`}
                </Text>
              </Bouncy>
              {customOrigin && (
                <IconButton
                  testID="route-origin-clear"
                  icon="close"
                  tone="plain"
                  size={34}
                  label={t('common.clear')}
                  onPress={() => router.setParams({ fromName: '', fromLat: '', fromLng: '' })}
                />
              )}
            </View>
            <Bouncy
              testID="route-dest"
              accessibilityRole="button"
              accessibilityLabel={t('gd.changeDest')}
              onPress={() =>
                router.push({
                  pathname: '/search',
                  params: {
                    ...(customOrigin ? { fromName: customOrigin.name, fromLat: String(customOrigin.lat), fromLng: String(customOrigin.lng) } : {}),
                    ...(withIds ? { with: withIds } : {}),
                  },
                })
              }
              style={styles.destRow}
            >
              <View style={[styles.destIcon, { backgroundColor: `${palette.pop}22` }]}>
                <Icon name="pin" size={20} color={palette.pop} />
              </View>
              <Text style={[type.title, { color: th.text, flex: 1 }]} numberOfLines={1}>
                {name}
              </Text>
            </Bouncy>
          </View>
          <IconButton testID="route-swap" icon="shuffle" tone="plain" size={42} label={t('route.swap')} onPress={swapEndpoints} />
        </View>
        {!!friend && (
          <View style={styles.liveRow}>
            <Chip testID="route-live" icon="locate" label={t('nav.live')} active={liveOn} onPress={toggleLive} />
            {liveArea && (
              <Text testID="route-live-area" style={[type.caption, font('medium'), { color: th.textSoft }]} numberOfLines={1}>
                {t('nav.live.area')}
              </Text>
            )}
          </View>
        )}

        {/* Everything but Go scrolls: large text or a landscape phone would push buttons off the screen (D159). */}
        <ScrollView nestedScrollEnabled style={wide ? styles.panelList : styles.body} contentContainerStyle={styles.bodyIn} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {optsOpen && <RouteOptionsPanel value={opts} onChange={changeOpts} />}
        {insight && !optsOpen && (
          <Text testID="route-insight" style={[type.caption, font('medium'), { color: th.textSoft }]} numberOfLines={2}>
            {insight.advice
              ? `${t('insight.typicalDrive', { min: Math.max(1, Math.round(insight.typicalS / 60)), n: insight.trips })} · ${t('insight.leaveBy', { arrive: formatClock(insight.arriveAt), leave: formatClock(insight.advice.leaveAt) })}`
              : t('insight.typicalDrive', { min: Math.max(1, Math.round(insight.typicalS / 60)), n: insight.trips })}
          </Text>
        )}
        {error ? (
          <EmptyState icon="alert" title={error} action={{ label: t('common.retry'), onPress: () => setAttempt((n) => n + 1) }} />
        ) : routes === null ? (
          <ActivityIndicator style={{ marginVertical: 24 }} color={th.accent} size="large" />
        ) : routes.length === 0 ? (
          <EmptyState icon="route" title={t('nav.noRoute')} action={{ label: t('common.retry'), onPress: () => setAttempt((n) => n + 1) }} />
        ) : (
          <ScrollView nestedScrollEnabled scrollEnabled={!wide} style={wide ? undefined : { maxHeight: 240 }} contentContainerStyle={{ gap: 10 }} showsVerticalScrollIndicator={false}>
            {routes.map((c, i) => {
              const r = c.route;
              const label = c.label.kind === 'road' ? t('nav.via', { road: c.label.road }) : t('nav.routeLetter', { letter: c.label.letter });
              const active = selected?.id === r.id;
              // Green = the recommended route; "+N min vs usual" carries the traffic so colour never contradicts the badge.
              const delay = c.overUsualMin ?? 0;
              const etaColor = c.badge === 'recommended' ? palette.trafficFree : th.text;
              const delayColor = delay > 10 ? palette.trafficHeavy : palette.trafficModerate;
              return (
                <Animated.View key={r.id} entering={appear(FadeInDown.delay(i * 60).springify().damping(16))}>
                  <Bouncy
                    testID={`route-alt-${i}`}
                    accessibilityLabel={`${formatMinutes(r.durationS)} ${label}`}
                    accessibilityState={{ selected: active }}
                    onPress={() => engine.nav.choose(r)}
                    style={[styles.alt, { borderColor: active ? th.accent : th.border, backgroundColor: active ? th.accentSoft : th.card }]}
                  >
                    <View style={styles.altTop}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[type.num, { color: etaColor, fontSize: 24, lineHeight: 30 }]}>{formatMinutes(r.durationS)}</Text>
                        <Text style={[type.small, font('medium'), { color: th.textSoft }]} numberOfLines={1}>
                          {t('nav.arrive', { time: formatClock(Date.now() + r.durationS * 1000) })} · {formatDistance(r.distanceM, lang())}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 6 }}>
                        {c.badge === 'recommended' && <Badge tone="ok" label={t('nav.recommended')} />}
                        {c.badge === 'fastestNow' && <Badge tone="accent" label={t('nav.fastestNow')} />}
                        {delay > 0 && <Text style={[type.caption, font('bold'), { color: delayColor }]}>{t('nav.overUsual', { min: delay })}</Text>}
                        {hazardAlerts && r.incidents.length > 0 && (
                          <View style={styles.inc}>
                            <Icon name="alert" size={14} color={th.warn} />
                            <Text style={[type.caption, font('bold'), { color: th.warn }]}>{r.incidents.length}</Text>
                          </View>
                        )}
                      </View>
                    </View>
                    <View style={styles.labelRow}>
                      <View testID={`route-alt-${i}-color`} style={[styles.chip, { backgroundColor: routeColor(i) }]} />
                      <Text style={[type.headline, { color: th.text, flex: 1 }]} numberOfLines={1}>
                        {label}
                      </Text>
                      {(c.deltaS ?? 0) >= 60 && <Text style={[type.small, font('bold'), { color: th.textSoft }]}>{t('nav.delta', { min: Math.round((c.deltaS ?? 0) / 60) })}</Text>}
                    </View>
                    {(c.tags?.length ?? 0) > 0 && (
                      <View style={styles.tags}>
                        {c.tags!.map((tg) => (
                          <Text key={tg} testID={`route-alt-${i}-tag-${tg}`} style={[type.caption, font('bold'), styles.tag, { color: th.textSoft, borderColor: th.border }]}>
                            {t(`nav.tag.${tg}`)}
                          </Text>
                        ))}
                      </View>
                    )}
                    <TrafficBar r={r} fallback={routeColor(i)} />
                  </Bouncy>
                </Animated.View>
              );
            })}
          </ScrollView>
        )}

        {selected && routes !== null && routes.length > 0 && <RouteHazards route={selected} />}
        {selected && routes !== null && routes.length > 0 && <ShareEta route={selected} destName={name} />}
        {selected && corridorCheck && routes !== null && routes.length > 0 && savedOffline !== selected.id && (
          <Button testID="route-save-offline" kind="secondary" icon="download" label={t('offline.saveRoute', { mb: Math.max(1, Math.round(corridorCheck.estimate.bytes / 1e6)) })} onPress={saveCorridor} />
        )}
        {selected && <ExternalNavButtons route={selected} destination={dest} others={(routes ?? []).map((c) => c.route).filter((r) => r.id !== selected.id)} />}
        {session?.owner === engine.me.deviceId && Object.keys(session.members).length > 1 && (
          <Text testID="route-invite-status" style={[type.small, font('medium'), { color: th.textSoft }]}>
            {Object.entries(session.members)
              .filter(([id]) => id !== engine.me.deviceId)
              .map(([, m]) => `${m.name} · ${t(`da.${m.state}`)}`)
              .join('   ')}
          </Text>
        )}
        {routes !== null && routes.length > 0 && (!session || session.owner === engine.me.deviceId) && (
          <Button testID="route-drive-along" kind="secondary" icon="users" label={t('gd.invitePeople')} onPress={() => router.push({ pathname: '/drive-along', params: { name: dest.name, lat: String(dest.lat), lng: String(dest.lng), ...(withIds ? { with: withIds } : {}) } })} />
        )}
        {routes !== null && routes.length > 0 && session?.owner === engine.me.deviceId && !sameDest && (
          <Button
            testID="route-group-dest"
            kind="secondary"
            icon="users"
            label={t('gd.useDest')}
            onPress={() => {
              void engine.companions.changeDestination(dest);
              engine.nav.start();
              router.replace('/');
            }}
          />
        )}
        </ScrollView>
        {routes !== null && routes.length > 0 && (
          <Button
            testID="nav-go"
            icon="compass"
            label={t('nav.go')}
            onPress={() => {
              engine.nav.start();
              if (share === '1') void engine.companions.shareToRemembered();
              router.replace('/');
            }}
          />
        )}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: { position: 'absolute', left: 14 },
  topBarRight: { position: 'absolute', right: 14 },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  panel: { top: 0, right: 'auto', borderTopLeftRadius: 0, borderTopRightRadius: radius.xl, borderBottomRightRadius: radius.xl, gap: 10 },
  panelList: { flex: 1 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyIn: { gap: 12 },
  odWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  originRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  originBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, minHeight: 44, borderRadius: radius.s, borderWidth: StyleSheet.hairlineWidth },
  destRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  destIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  alt: { borderWidth: 1.5, borderRadius: radius.l - 4, padding: 14, gap: 8 },
  altTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  inc: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: { width: 12, height: 12, borderRadius: 6 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 1 },
  bar: { height: 6, borderRadius: 3 },
});
