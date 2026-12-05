import { memo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { destinationCards, incomingPrompts } from '@crewmap/shared/companions';
import { t } from '@crewmap/shared/i18n';
import { MEETUP, pendingInvites, placeCards, type MeetInvite } from '@crewmap/shared/meetup';
import { formatMinutes } from '@crewmap/shared/units';
import { useAsks } from '../../core/asksStore';
import { useDriveAlong } from '../../core/companions';
import { engine } from '../../core/engine';
import { useConverge } from '../../core/converge';
import { useMeetup } from '../../core/meetup';
import { ConvergeBlock, useMyPlanText } from '../meetup/ConvergeBlock';
import { useApp } from '../../core/store';
import { useNow } from '../friend/useNow';
import { Bouncy, Button, Icon } from '../kit';
import { useLayoutMode } from '../layout';
import { elevation, font, radius, type, useTheme } from '../theme';
import { useFriendContext } from './DriveHud';
import { noticePolicy } from './driveUx';

/**
 * Meet-up invitations (D86) on the home map: "<Name> wants to meet up" → Join / Decline (Join says "approximate" when
 * my policy toward them is coarse; a hidden policy offers Decline only), then "Waiting for <Name> to choose" during the
 * answer window, then "Meet <Name> at <place>" → Navigate / Dismiss. Browsing = a card; driving = a pill. Yields to
 * location asks and group-drive prompts, which share the slot.
 */
export const MeetupCard = memo(function MeetupCard({ inv, pill }: { inv: MeetInvite; pill: boolean }) {
  const th = useTheme();
  const router = useRouter();
  const name = useApp((s) => s.allFriends[inv.from]?.profile.name ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const pending = inv.state === 'pending';
  const placed = inv.state === 'placed' && !!inv.place;
  const prec = pending ? engine.meetups.joinPrecision(inv.id) : 'p';
  const title = placed ? t('meet.placeNotice', { name, place: inv.place!.name }) : pending ? t('meet.invited', { name }) : t('meet.waitingPick', { name });
  // Arrive together (D115): the pill leads with my own leave line.
  const myPlan = useMyPlanText(inv.id);
  const pillTitle = placed && myPlan ? `${myPlan.text} · ${inv.place!.name}` : title;

  const join = async () => {
    setBusy(true);
    setErr('');
    const r = await engine.meetups.join(inv.id);
    setBusy(false);
    if (r === 'noFix') setErr(t('ask.noFix'));
    else if (r === 'offline') setErr(t('meet.offline'));
    else if (r === 'hidden') setErr(t('meet.hidden', { name }));
    else if (r === 'late') setErr(t('meet.timeUp'));
  };
  const navigate = () => {
    const p = inv.place;
    if (!p) return;
    engine.meetups.dismiss(inv.id);
    router.push({ pathname: '/route', params: { name: p.name, lat: String(p.lat), lng: String(p.lng) } });
  };
  const close = () => (pending ? void engine.meetups.decline(inv.id) : engine.meetups.dismiss(inv.id));
  const canJoin = pending && prec !== 'hidden';
  const joinLabel = prec === 'a' || prec === 'c' ? t('meet.joinApprox') : t('meet.join');

  if (pill)
    return (
      <View testID="meet-pill" style={[styles.pill, { backgroundColor: th.glass, borderColor: th.separator }, elevation.low]}>
        <Icon name="pin" size={18} color={th.accent} />
        <Text style={[type.caption, font('bold'), { color: th.text, flex: 1 }]} numberOfLines={1}>
          {pillTitle}
        </Text>
        {(canJoin || placed) && (
          <Bouncy
            testID="meet-pill-primary"
            accessibilityLabel={placed ? t('ask.navigate') : joinLabel}
            onPress={() => (placed ? navigate() : void join())}
            style={[styles.pillBtn, { backgroundColor: th.accent }]}
          >
            <Text style={[type.caption, font('bold'), { color: th.onAccent }]}>{placed ? t('ask.navigate') : t('meet.join')}</Text>
          </Bouncy>
        )}
        <Bouncy testID="meet-pill-dismiss" accessibilityLabel={pending ? t('ask.decline') : t('ask.dismiss')} onPress={close} hitSlop={{ top: 4, bottom: 4, left: 6, right: 6 }} style={styles.pillX}>
          <Icon name="close" size={16} color={th.textSoft} />
        </Bouncy>
      </View>
    );

  return (
    <View testID={`meet-card-${inv.state}`} style={[styles.card, { backgroundColor: th.card, borderColor: th.separator }, elevation.high]}>
      <View style={styles.head}>
        <Icon name="pin" size={20} color={th.accent} />
        <Text style={[type.headline, { color: th.text, flex: 1 }]} numberOfLines={3}>
          {title}
        </Text>
      </View>
      {placed && inv.at !== undefined && <ConvergeBlock id={inv.id} others={inv.roster ?? []} />}
      {placed && inv.at === undefined && inv.place!.eta !== null && <Text style={[type.small, { color: th.textSoft }]}>{`${inv.place!.approx ? '~' : ''}${formatMinutes(inv.place!.eta)}`}</Text>}
      {pending && prec === 'hidden' && <Text style={[type.small, { color: th.textSoft }]}>{t('meet.hidden', { name })}</Text>}
      {!!err && <Text style={[type.small, { color: th.danger }]}>{err}</Text>}
      <View style={styles.actions}>
        {canJoin && <Button testID="meet-join" compact label={joinLabel} loading={busy} onPress={() => void join()} />}
        {pending && <Button testID="meet-decline" compact kind="secondary" label={t('ask.decline')} onPress={close} />}
        {placed && <Button testID="meet-navigate" compact label={t('ask.navigate')} onPress={navigate} />}
        {!pending && <Button testID="meet-dismiss" compact kind="ghost" label={t('ask.dismiss')} onPress={close} />}
      </View>
    </View>
  );
});

/** The meet-up I host with an arrival time (D115): my leave line, everyone's phase, Navigate / End. */
export const HostCard = memo(function HostCard({ pill }: { pill: boolean }) {
  const th = useTheme();
  const router = useRouter();
  const host = useConverge((s) => s.host);
  const myPlan = useMyPlanText(host?.id ?? '');
  if (!host) return null;
  const navigate = () => router.push({ pathname: '/route', params: { name: host.place.name, lat: String(host.place.lat), lng: String(host.place.lng) } });
  const end = () => void engine.meetups.converge.end();
  if (pill)
    return (
      <View testID="conv-host-pill" style={[styles.pill, { backgroundColor: th.glass, borderColor: th.separator }, elevation.low]}>
        <Icon name="pin" size={18} color={th.accent} />
        <Text style={[type.caption, font('bold'), { color: th.text, flex: 1 }]} numberOfLines={1}>
          {myPlan ? `${myPlan.text} · ${host.place.name}` : host.place.name}
        </Text>
        <Bouncy testID="conv-host-pill-nav" accessibilityLabel={t('ask.navigate')} onPress={navigate} style={[styles.pillBtn, { backgroundColor: th.accent }]}>
          <Text style={[type.caption, font('bold'), { color: th.onAccent }]}>{t('ask.navigate')}</Text>
        </Bouncy>
      </View>
    );
  return (
    <View testID="conv-host-card" style={[styles.card, { backgroundColor: th.card, borderColor: th.separator }, elevation.high]}>
      <View style={styles.head}>
        <Icon name="pin" size={20} color={th.accent} />
        <Text style={[type.headline, { color: th.text, flex: 1 }]} numberOfLines={2}>
          {host.place.name}
        </Text>
      </View>
      <ConvergeBlock id={host.id} others={host.members.map((m) => ({ who: m, s: host.statuses[m] ?? null }))} />
      <View style={styles.actions}>
        <Button testID="conv-host-navigate" compact label={t('ask.navigate')} onPress={navigate} />
        <Button testID="conv-host-end" compact kind="ghost" label={t('conv.end')} onPress={end} />
      </View>
    </View>
  );
});

/** Home overlay: the oldest open invitation, else my joined one during its window, else the newest place card. */
export const MeetupCards = memo(function MeetupCards({ top }: { top: number }) {
  const lay = useLayoutMode();
  const ctx = useFriendContext();
  const nextM = useApp((s) => {
    const d = s.nav?.progress?.next?.distanceM;
    return d != null && d < 250 ? 0 : null;
  });
  const invites = useMeetup((s) => s.invites);
  const hosting = useConverge((s) => !!s.host);
  // The organizer's meet-up screen shows the same plan: no second card behind it.
  const onMeetup = useMeetup((s) => s.org?.phase === 'chosen');
  const asksBusy = useAsks((s) => incomingPrompts(s.entries).length > 0 || destinationCards(s.entries).length > 0);
  const groupBusy = useDriveAlong((s) => s.invites.length > 0 || !!s.session?.pendingDest || !!s.summary);
  const now = useNow(15_000, invites.length > 0);
  const action = noticePolicy('ask', ctx, nextM);
  if (action === 'defer' || action === 'drop' || asksBusy || groupBusy) return null;
  const waiting = invites.find((e) => e.state === 'joined' && now <= e.until + MEETUP.skewMs);
  const inv = pendingInvites(invites)[0] ?? waiting ?? placeCards(invites).slice(-1)[0];
  if (!inv && hosting && !onMeetup)
    return (
      <View pointerEvents="box-none" style={[styles.wrap, { top: top + 8, left: lay.gutterL, right: lay.gutterR, maxWidth: lay.wide ? lay.panelW : undefined }]}>
        <HostCard pill={action === 'pill'} />
      </View>
    );
  if (!inv) return null;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: top + 8, left: lay.gutterL, right: lay.gutterR, maxWidth: lay.wide ? lay.panelW : undefined }]}>
      <MeetupCard inv={inv} pill={action === 'pill'} />
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { position: 'absolute', zIndex: 19 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.l, padding: 14, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 6, paddingVertical: 6, borderRadius: 26, borderWidth: StyleSheet.hairlineWidth },
  pillBtn: { minHeight: 36, paddingHorizontal: 14, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  pillX: { width: 32, height: 36, alignItems: 'center', justifyContent: 'center' },
});
