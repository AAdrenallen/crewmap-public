import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { BIXI_CREDIT, inMontrealArea, nearbyKind, pastWinter, SNOW_LOTS_CREDIT, snowSeason, type NearbyKind } from '@crewmap/hazards';
import type { LatLng } from '@crewmap/shared/geo';
import { lang, t } from '@crewmap/shared/i18n';
import { formatDistance } from '@crewmap/shared/units';
import { engine } from '../core/engine';
import { useApp } from '../core/store';
import { Chip, IconTile, ListItem } from './kit';
import { poiAge } from './nav/age';
import { palette, type, useTheme } from './theme';
import { useActiveInterval } from './useActiveInterval';
import { useCoarseFix } from './useCoarseFix';

/** Just over the feed's own one-minute limit, so each tick may ask again. */
const RELOAD_MS = 65_000;

type Pick = (name: string, lat: number, lng: number) => void;

interface Row {
  id: string;
  title: string;
  /** Shown in full, never cut off: a missed hour or limit can mean a tow. */
  lines: string[];
  lat: number;
  lng: number;
  distanceM: number;
}

function rowsFor(kind: NearbyKind, at: LatLng): { rows: Row[]; credit: string; warning?: string } | null {
  const data = engine.hazards?.openData;
  if (!data) return null;
  if (kind === 'bixi') {
    const now = Date.now();
    const b = data.bixiNear(at, now);
    if (!b) return null;
    return {
      credit: `${BIXI_CREDIT} · ${poiAge(b.at, now)}`,
      rows: b.hits.map(({ station: s, status: c, distanceM }) => ({
        id: s.id,
        title: s.name,
        lines: [[t('near.bikes', { n: c.bikes }), c.ebikes ? t('near.ebikes', { n: c.ebikes }) : null, t('near.docks', { n: c.docks })].filter(Boolean).join(' · ')],
        lat: s.lat,
        lng: s.lng,
        distanceM,
      })),
    };
  }
  const l = data.lotsNear(at);
  if (!l) return null;
  const fr = lang() === 'fr';
  return {
    ...(pastWinter(l.season, Date.now()) ? { warning: t('near.oldSeason') } : {}),
    credit: `${t('near.season', { season: l.season })} · ${SNOW_LOTS_CREDIT}`,
    rows: l.hits.map(({ lot, distanceM }) => {
      const hours = fr ? lot.hoursFr : lot.hoursEn;
      const note = fr ? lot.noteFr : lot.noteEn;
      return {
        id: lot.id,
        title: fr ? lot.nameFr : lot.nameEn,
        lines: [[t(lot.free ? 'near.free' : 'near.paid'), hours, lot.spaces ? t('near.spaces', { n: lot.spaces }) : null].filter(Boolean).join(' · '), ...(note && note !== hours ? [note] : [])],
        lat: lot.lat,
        lng: lot.lng,
        distanceM,
      };
    }),
  };
}

function NearbyList({ kind, at, onPick }: { kind: NearbyKind; at: LatLng; onPick: Pick }) {
  const th = useTheme();
  const online = useApp((s) => s.online);
  const [loading, setLoading] = useState(true);
  const [, bump] = useState(0);
  const mounted = useRef(true);
  const load = useCallback(() => {
    const data = engine.hazards?.openData;
    void (data ? (kind === 'bixi' ? data.loadBixi() : data.loadLots()) : Promise.resolve()).finally(() => {
      if (!mounted.current) return;
      setLoading(false);
      bump((n) => n + 1);
    });
  }, [kind]);
  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, [load, online]);
  // Counts move while the list is open, and a failed load is tried again (each feed holds its own pause).
  useActiveInterval(load, RELOAD_MS);
  const got = rowsFor(kind, at);
  const note = [type.small, { color: th.textSoft, paddingVertical: 8 }];
  return (
    <View testID={`near-${kind}`} style={{ paddingBottom: 8 }}>
      <Text style={[type.small, { color: th.textSoft, fontWeight: '700', paddingTop: 8 }]}>{t(kind === 'bixi' ? 'near.bixiTitle' : 'near.snowLots')}</Text>
      {got ? <Text testID="near-credit" style={[type.small, { color: th.textSoft }]}>{got.credit}</Text> : null}
      {got?.warning ? <Text testID="near-old-season" style={[type.small, { color: th.danger, fontWeight: '700', paddingVertical: 4 }]}>{got.warning}</Text> : null}
      {!got && loading ? <ActivityIndicator style={{ marginTop: 16 }} color={th.accent} /> : null}
      {!got && !loading ? <Text testID="near-down" style={note}>{t('near.down')}</Text> : null}
      {got && got.rows.length === 0 ? <Text testID="near-none" style={note}>{t('near.none')}</Text> : null}
      {got?.rows.map((r) => {
        const distance = formatDistance(r.distanceM, lang());
        return (
          <View key={r.id}>
            <ListItem
              testID={`near-hit-${r.id}`}
              title={r.title}
              accessibilityLabel={[r.title, distance, ...r.lines].join(', ')}
              onPress={() => onPick(r.title, r.lat, r.lng)}
              leading={<IconTile icon="pin" color={kind === 'bixi' ? palette.pop : palette.brand} />}
              trailing={<Text style={[type.small, { color: th.textSoft }]}>{distance}</Text>}
            />
            <View style={styles.lines} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
              {r.lines.map((l) => (
                <Text key={l} style={[type.small, { color: th.textSoft }]}>{l}</Text>
              ))}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** Search in Montréal (D158): BIXI and, in winter, snow-removal parking; shortcuts while the field is empty. */
export function NearbyData({ q, onQuery, onPick }: { q: string; onQuery: (q: string) => void; onPick: Pick }) {
  const fix = useCoarseFix();
  if (!fix || !inMontrealArea(fix)) return null;
  const kind = nearbyKind(q, fix);
  if (kind) return <NearbyList key={kind} kind={kind} at={fix} onPick={onPick} />;
  if (q.trim()) return null;
  return (
    <View style={styles.chips}>
      <Chip testID="near-chip-bixi" label={t('near.bixi')} onPress={() => onQuery('bixi')} />
      {snowSeason(Date.now()) ? <Chip testID="near-chip-snow" label={t('near.snowLots')} onPress={() => onQuery(lang() === 'fr' ? 'déneigement' : lang() === 'ru' ? 'уборка снега' : 'snow removal')} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  lines: { paddingLeft: 52, paddingBottom: 6, gap: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 6 },
});
