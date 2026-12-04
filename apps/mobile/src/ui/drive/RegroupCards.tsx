import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { t } from '@crewmap/shared/i18n';
import { hereCount, regroupView, type Regroup } from '@crewmap/shared/regroup';
import { formatMinutes } from '@crewmap/shared/units';
import { engine } from '../../core/engine';
import { useRegroup } from '../../core/regroup';
import { useApp } from '../../core/store';
import { useNow } from '../friend/useNow';
import { Button, Icon } from '../kit';
import { useLayoutMode } from '../layout';
import { elevation, type, useTheme } from '../theme';
import { useFriendContext } from './DriveHud';
import { noticePolicy } from './driveUx';

/** Regroup gate card (D90): who is here, on the way (ETA when shared) or has not answered, with I'm here / On my way / Close. */
export const RegroupCard = memo(function RegroupCard({ r }: { r: Regroup }) {
  const th = useTheme();
  const router = useRouter();
  const me = useApp((s) => s.me?.deviceId);
  const friends = useApp((s) => s.allFriends);
  const now = useNow(15_000, !r.ended);
  const mine = r.members.find((m) => m.id === me);
  const nameOf = (id: string) => (id === me ? t('gd.you') : (friends[id]?.profile.name ?? ''));
  const starterMe = r.starter === me;
  const status = (m: ReturnType<typeof regroupView>[number]) =>
    m.state === 'here' ? t('rg.here') : m.state === 'onway' ? (m.etaShown !== null ? t('rg.onWayEta', { time: formatMinutes(m.etaShown) }) : t('rg.onWay')) : t('rg.silent');
  const endNote = r.ended === 'all-here' ? t('rg.allHere') : r.ended === 'closed' ? t('rg.closed') : r.ended === 'expired' ? t('rg.expired') : null;
  return (
    <View testID="regroup-card" style={[styles.card, { backgroundColor: th.card, borderColor: th.separator }, elevation.high]}>
      <View style={styles.head}>
        <Icon name="pin" size={20} color={th.accent} />
        <Text style={[type.headline, { color: th.text, flex: 1 }]} numberOfLines={2}>
          {t('rg.title', { place: r.spot.name || t('rg.spot') })}
        </Text>
        <Text testID="regroup-count" style={[type.small, { color: th.textSoft }]}>
          {t('rg.count', { here: hereCount(r), total: r.members.length })}
        </Text>
      </View>
      {regroupView(r, now).map((m) => (
        <View key={m.id} testID={`regroup-member-${m.state}`} style={styles.row}>
          <Text style={[type.body, { color: th.text, flex: 1 }]} numberOfLines={1}>
            {nameOf(m.id)}
          </Text>
          <Text style={[type.small, { color: m.state === 'here' ? th.accent : th.textSoft }]}>{status(m)}</Text>
        </View>
      ))}
      {!!endNote && <Text style={[type.small, { color: th.textSoft }]}>{endNote}</Text>}
      <View style={styles.actions}>
        {!r.ended && mine?.state !== 'here' && <Button testID="regroup-here" compact label={t('rg.imHere')} onPress={() => void engine.regroups.answer(r.id, 'here')} />}
        {!r.ended && mine?.state === 'silent' && <Button testID="regroup-onway" compact kind="secondary" label={t('rg.onWay')} onPress={() => void engine.regroups.answer(r.id, 'onway')} />}
        {!r.ended && mine?.state !== 'here' && (
          <Button testID="regroup-navigate" compact kind="secondary" label={t('ask.navigate')} onPress={() => router.push({ pathname: '/route', params: { name: r.spot.name, lat: String(r.spot.lat), lng: String(r.spot.lng) } })} />
        )}
        {!r.ended && starterMe && <Button testID="regroup-close" compact kind="ghost" label={t('rg.close')} onPress={() => void engine.regroups.close(r.id)} />}
        {!!r.ended && <Button testID="regroup-dismiss" compact kind="ghost" label={t('ask.dismiss')} onPress={() => engine.regroups.dismiss(r.id)} />}
      </View>
    </View>
  );
});

/** Home overlay: the newest regroup (active first). Sits under the meet-up slot. */
export const RegroupCards = memo(function RegroupCards({ top }: { top: number }) {
  const lay = useLayoutMode();
  const ctx = useFriendContext();
  const nextM = useApp((s) => {
    const d = s.nav?.progress?.next?.distanceM;
    return d != null && d < 250 ? 0 : null;
  });
  const list = useRegroup((s) => s.list);
  const action = noticePolicy('ask', ctx, nextM);
  if (action === 'defer' || action === 'drop') return null;
  const r = [...list].reverse().find((x) => !x.ended) ?? list[list.length - 1];
  if (!r) return null;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: top + 8, left: lay.gutterL, right: lay.gutterR, maxWidth: lay.wide ? lay.panelW : undefined }]}>
      <RegroupCard r={r} />
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { position: 'absolute', zIndex: 18 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14, gap: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 },
});
