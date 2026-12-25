import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Modal, Pressable, RefreshControl, ScrollView, SectionList, Share, StyleSheet, Text, View } from 'react-native';
import { afterModal, MODAL_ORIENTATIONS } from '../../ui/afterModal';
import { afterTransition } from '../../ui/afterTransition';
import Animated, { cancelAnimation, FadeInDown, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { groupByDay, monthStart, NO_FILTER, tripToGpx, tripWhere, type ScoreBand, type TripFilter } from '@crewmap/shared/driving';
import { formatClock, formatKm, formatMinutes, formatSpeed } from '@crewmap/shared/units';
import { lang, t } from '@crewmap/shared/i18n';
import * as db from '../../core/db';
import { useApp } from '../../core/store';
import { Bouncy, Button, Card, Chip, IconButton, Toast } from '../../ui/kit';
import { dateLocale, Glyph, RouteThumb, scoreColor } from '../../ui/charts';
import { useTheme } from '../../ui/theme';
import { useNotice } from '../../ui/useNotice';
import { useAppActive } from '../../ui/useActiveInterval';
import { EmptyState } from '../../ui/screens-common/Layout';
import { ScreenHeader } from '../../ui/kit';
import { Icon } from '../../ui/kitIcons';
import { appear } from '../../ui/motion';

const UNDO_MS = 5000;
/** Drives per page; older ones load with "Show more" (nothing is ever dropped). */
const PAGE = 40;
const BANDS: Exclude<ScoreBand, 'none'>[] = ['great', 'good', 'fair', 'poor'];

/** Draws the stored ~40-point polyline; no per-row database access. */
const Thumb = memo(function Thumb({ item, color }: { item: db.TripListItem; color: string }) {
  return <RouteThumb points={item.thumb} color={color} size={60} />;
});

function Skeleton() {
  const th = useTheme();
  const active = useAppActive();
  const o = useSharedValue(0.4);
  useEffect(() => {
    if (!active) return;
    o.value = withRepeat(withTiming(1, { duration: 700 }), -1, true);
    return () => cancelAnimation(o);
  }, [o, active]);
  const style = useAnimatedStyle(() => ({ opacity: o.value }));
  return (
    <View style={{ gap: 10, padding: 16 }} testID="trips-skeleton">
      {[0, 1, 2, 3, 4].map((i) => (
        <Animated.View key={i} style={[styles.row, { backgroundColor: th.card, borderColor: th.border }, style]}>
          <View style={{ width: 60, height: 60, borderRadius: 14, backgroundColor: th.cardAlt }} />
          <View style={{ flex: 1, gap: 8 }}>
            <View style={{ height: 14, width: '60%', borderRadius: 7, backgroundColor: th.cardAlt }} />
            <View style={{ height: 12, width: '85%', borderRadius: 6, backgroundColor: th.cardAlt }} />
          </View>
          <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: th.cardAlt }} />
        </Animated.View>
      ))}
    </View>
  );
}

export default function Trips() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const l = lang();
  const [trips, setTrips] = useState<db.TripListItem[] | null>(null);
  const [totals, setTotals] = useState({ count: 0, distanceM: 0 });
  const [anyTrips, setAnyTrips] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Bumped per filter load: an older load or "Show more" that resolves late is dropped. */
  const gen = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const { notice, show, attempt } = useNotice();
  const [filter, setFilter] = useState<TripFilter>(NO_FILTER);
  const [menu, setMenu] = useState<db.TripListItem | null>(null);
  const [more, setMore] = useState(false);
  const [undo, setUndo] = useState<db.DeletedTrip | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tripStartedAt = useApp((s) => s.tripStartedAt);

  const rows = useRef(0);
  rows.current = trips?.length ?? 0;

  // First page + totals for the current filter, all in SQL (a long history never loads at once).
  const load = useCallback(async () => {
    const my = ++gen.current;
    try {
      const where = tripWhere(filter, Date.now());
      const [page, tot, all] = await Promise.all([db.tripList({ where, limit: PAGE }), db.tripTotals(where), db.tripTotals(tripWhere(NO_FILTER, 0))]);
      if (my !== gen.current) return;
      setTrips(page);
      setTotals(tot);
      setAnyTrips(all.count > 0);
      setFailed(false);
    } catch {
      if (my !== gen.current) return;
      setFailed(true);
      if (rows.current > 0) show(t('err.title'), 'danger');
      setTrips((p) => p ?? []);
    }
  }, [filter, show]);
  useEffect(() => afterTransition(() => void load()), [load, tripStartedAt]);
  const loadMore = async () => {
    if (!trips || loadingMore) return;
    setLoadingMore(true);
    const my = gen.current;
    try {
      const more = await db.tripList({ where: tripWhere(filter, Date.now()), limit: PAGE, offset: trips.length });
      if (my !== gen.current) return;
      setTrips((p) => [...(p ?? []), ...more.filter((x) => !p?.some((y) => y.id === x.id))]);
    } catch {
      // keep what is shown; the button stays for a retry
    } finally {
      setLoadingMore(false);
    }
  };
  useEffect(() => {
    let live = true;
    const cancel = afterTransition(() => {
      if (!live) return;
      void db.backfillTripPolys().then((n) => { if (live && n > 0) void load(); }, () => undefined);
    });
    return () => {
      live = false;
      cancel();
    };
  }, [load]);
  useEffect(() => () => void (undoTimer.current && clearTimeout(undoTimer.current)), []);

  const shown = useMemo(() => trips ?? [], [trips]);
  const sections = useMemo(
    () => groupByDay(shown).map((g) => ({ key: g.key, t: g.t, distanceM: g.distanceM, data: g.trips })),
    [shown],
  );

  const remove = async (item: db.TripListItem) => {
    setMenu(null);
    const d = await db.deleteTrip(item.id).catch(() => null);
    if (!d) return show(t('err.title'), 'danger');
    setTrips((p) => (p ? p.filter((x) => x.id !== item.id) : p));
    setTotals((x) => ({ count: Math.max(0, x.count - 1), distanceM: Math.max(0, x.distanceM - item.distanceM) }));
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(d);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };
  const restore = async () => {
    const d = undo;
    if (!d) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(null);
    await attempt(() => db.restoreTrip(d));
    await load();
  };
  const exportGpx = async (item: db.TripListItem) => {
    setMenu(null);
    const tr = await db.loadTrip(item.id).catch(() => null);
    if (!tr) return show(t('err.title'), 'danger');
    const name = `${new Date(tr.startedAt).toLocaleDateString(dateLocale(l))} ${formatClock(tr.startedAt)}`;
    await new Promise<void>((r) => afterModal(r)); // the menu it was tapped in is still closing
    await Share.share({ title: `${name}.gpx`, message: tripToGpx(tr, name) }).catch(() => show(t('mem.shareFailed'), 'danger'));
  };

  const chip = (label: string, active: boolean, onPress: () => void, id: string) => <Chip key={id} testID={`trips-f-${id}`} label={label} active={active} onPress={onPress} />;

  /** Role and score filters stay open while one is on, so the list never looks short for no visible reason. */
  const narrowed = filter.role !== 'all' || filter.band !== null;

  const header = (
    <View style={{ gap: 12, paddingBottom: 6 }}>
      <Card style={styles.summary}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.meta, { color: th.textSoft }]}>{t('trips.total')}</Text>
          <Text testID="trips-total" style={[styles.big, { color: th.text }]}>{formatKm(totals.distanceM / 1000, l)}</Text>
        </View>
        <Text style={[styles.big, { color: th.accent }]}>{totals.count}</Text>
      </Card>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {(['week', 'month', 'all'] as const).map((p) => chip(t(`trips.${p}`), filter.month === null && filter.period === p, () => setFilter({ ...filter, period: p, month: null }), p))}
        {chip(t('trips.date'), filter.month !== null, () => setFilter({ ...filter, month: filter.month === null ? monthStart(Date.now()) : null }), 'date')}
        <Chip testID="trips-filter" icon="sliders" label={t('trips.filter')} active={narrowed} onPress={() => setMore((v) => !v)} />
      </ScrollView>
      {(more || narrowed) && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {(['all', 'driver', 'passenger'] as const).map((r) =>
            chip(r === 'all' ? t('trips.roleAll') : t(`trips.${r}`), filter.role === r, () => setFilter({ ...filter, role: r }), `r-${r}`),
          )}
          <View style={{ width: 8 }} />
          {BANDS.map((b) => chip(t(`band.${b}`), filter.band === b, () => setFilter({ ...filter, band: filter.band === b ? null : b }), `b-${b}`))}
        </ScrollView>
      )}
      {filter.month !== null && (
        <View style={styles.monthRow}>
          <IconButton testID="trips-month-prev" icon="chevronLeft" tone="plain" label={t('trips.prevMonth')} onPress={() => setFilter({ ...filter, month: monthStart(filter.month!, -1) })} />
          <Text testID="trips-month" style={[styles.title, { color: th.text, textTransform: 'capitalize' }]}>
            {new Date(filter.month).toLocaleDateString(dateLocale(l), { month: 'long', year: 'numeric' })}
          </Text>
          {filter.month < monthStart(Date.now()) ? (
            <IconButton testID="trips-month-next" icon="chevronRight" tone="plain" label={t('trips.nextMonth')} onPress={() => setFilter({ ...filter, month: monthStart(filter.month!, 1) })} />
          ) : (
            <View style={styles.monthSpacer} />
          )}
        </View>
      )}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: th.bg, paddingTop: insets.top + 8 }}>
      <View style={{ ...pageX(lay) }}>
        <ScreenHeader title={t('trips.title')} right={<IconButton testID="trips-memories" icon="heart" tone="plain" label={t('mem.title')} onPress={() => router.push('/memories')} />} />
      </View>
      {trips === null ? (
        <Skeleton />
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(x) => x.id}
          stickySectionHeadersEnabled={false}
          refreshControl={<RefreshControl refreshing={refreshing} tintColor={th.accent} colors={[th.accent]} onRefresh={() => {
            setRefreshing(true);
            void load().finally(() => setRefreshing(false));
          }} />}
          contentContainerStyle={{ ...pageX(lay), gap: 10, paddingTop: 16, paddingBottom: insets.bottom + 96, flexGrow: 1 }}
          ListHeaderComponent={anyTrips ? header : undefined}
          ListEmptyComponent={failed ? <EmptyState testID="trips-failed" icon="warning" title={t('err.title')} action={{ label: t('common.retry'), onPress: () => void load() }} /> : <EmptyState icon="car" title={anyTrips ? t('trips.noMatch') : t('trips.empty')} />}
          ListFooterComponent={
            trips.length < totals.count ? (
              <Button testID="trips-more" kind="secondary" label={t('trips.more')} disabled={loadingMore} onPress={() => void loadMore()} />
            ) : undefined
          }
          renderSectionHeader={({ section }) => (
            <View style={styles.day}>
              <Text style={[styles.dayText, { color: th.textSoft }]}>{new Date(section.t).toLocaleDateString(dateLocale(l), { weekday: 'long', day: 'numeric', month: 'long' })}</Text>
              <Text style={[styles.dayText, { color: th.textSoft, textTransform: 'none' }]}>{formatKm(section.distanceM / 1000, l)}</Text>
            </View>
          )}
          renderItem={({ item, index }) => {
            const col = item.score === null ? th.textSoft : scoreColor(item.score);
            const evs = Object.values(item.events).reduce<number>((a, b) => a + (b ?? 0), 0);
            return (
              <Animated.View entering={appear(FadeInDown.delay(Math.min(index, 8) * 35).duration(260))}>
                <Bouncy
                  testID={`trip-row-${index}`}
                  accessibilityLabel={[formatClock(item.startedAt), formatKm(item.distanceM / 1000, l), formatMinutes(item.durationS), item.passenger ? t('trips.passenger') : item.score !== null ? `${t('trip.score')} ${item.score}` : null].filter(Boolean).join(', ')}
                  onPress={() => router.push({ pathname: '/trips/[id]', params: { id: item.id } })}
                  onLongPress={() => setMenu(item)}
                  style={[styles.row, { backgroundColor: th.card, borderColor: th.border }]}
                >
                  <Thumb item={item} color={item.passenger ? th.textSoft : th.accent} />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={[styles.title, { color: th.text }]} numberOfLines={1}>
                      {formatClock(item.startedAt)}
                    </Text>
                    <Text style={[styles.meta, { color: th.textSoft }]} numberOfLines={1}>
                      {formatKm(item.distanceM / 1000, l)} · {formatMinutes(item.durationS)} · {formatSpeed(item.topSpeedKph, l)}
                    </Text>
                    {evs > 0 && (
                      <View style={styles.evs}>
                        <Icon name="warning" size={13} color="#FFB224" strokeWidth={2.2} />
                        <Text style={[styles.meta, { color: th.textSoft, fontSize: 12 }]}>{evs}</Text>
                      </View>
                    )}
                  </View>
                  <View style={[styles.score, { borderColor: col }]}>
                    <Text style={[styles.scoreText, { color: col }]}>{item.score ?? '—'}</Text>
                  </View>
                  <Pressable testID={`trip-more-${index}`} accessibilityRole="button" accessibilityLabel={t('trip.menu')} hitSlop={8} onPress={() => setMenu(item)} style={styles.more}>
                    <Glyph kind="more" color={th.textSoft} size={20} />
                  </Pressable>
                </Bouncy>
              </Animated.View>
            );
          }}
        />
      )}
      <Modal supportedOrientations={MODAL_ORIENTATIONS} transparent visible={menu !== null} animationType="fade" onRequestClose={() => setMenu(null)}>
        <Pressable style={styles.scrim} onPress={() => setMenu(null)} accessibilityLabel={t('common.close')}>
          <View style={[styles.menu, { backgroundColor: th.card, borderColor: th.border, marginBottom: insets.bottom + 16 }]}>
            <Bouncy testID="trip-menu-export" accessibilityRole="button" style={styles.menuRow} onPress={() => menu && void exportGpx(menu)}>
              <Icon name="download" color={th.text} size={22} />
              <Text style={[styles.title, { color: th.text }]}>{t('trips.exportGpx')}</Text>
            </Bouncy>
            <Bouncy testID="trip-menu-delete" accessibilityRole="button" style={styles.menuRow} onPress={() => menu && void remove(menu)}>
              <Icon name="trash" color={th.danger} size={22} />
              <Text style={[styles.title, { color: th.danger }]}>{t('trips.delete')}</Text>
            </Bouncy>
          </View>
        </Pressable>
      </Modal>
      {undo && <Toast testID="trip-undo" message={`${t('trips.deleted')} · ${t('trips.undo')}`} onPress={() => void restore()} style={{ position: 'absolute', alignSelf: 'center', bottom: insets.bottom + 24 }} />}
      {notice}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 20, padding: 10, paddingRight: 8, borderWidth: StyleSheet.hairlineWidth, minHeight: 80 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 },
  big: { fontSize: 26, fontWeight: '800', fontVariant: ['tabular-nums'] },
  day: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 10, paddingHorizontal: 4 },
  dayText: { fontSize: 13, fontWeight: '700', textTransform: 'capitalize' },
  more: { width: 36, height: 48, alignItems: 'center', justifyContent: 'center' },
  score: { width: 48, height: 48, borderRadius: 24, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  scoreText: { fontWeight: '800', fontSize: 17, fontVariant: ['tabular-nums'] },
  title: { fontSize: 16, fontWeight: '700' },
  meta: { fontWeight: '600', fontSize: 13.5 },
  evs: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  monthSpacer: { width: 44 },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end', paddingHorizontal: 16 },
  menu: { borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingHorizontal: 20 },
});
