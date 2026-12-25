import { useCoarseFix } from '../../ui/useCoarseFix';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { destinationCards, incomingPrompts, minutesLeft } from '@crewmap/shared/companions';
import { agoParts } from '@crewmap/shared/friend';
import { t } from '@crewmap/shared/i18n';
import type { ArrivalSubscription } from '@crewmap/shared/places';
import { sosMuted } from '@crewmap/shared/safety';
import { formatClock, formatMinutes } from '@crewmap/shared/units';
import { peerSupports } from '@crewmap/p2p';
import { engine } from '../../core/engine';
import { goBack } from '../../ui/goBack';
import { useDriveAlong } from '../../core/companions';
import { locateFriend } from '../../core/locate';
import { useAsks } from '../../core/asksStore';
import { loadMuted, setAskMuted, setMuted, useFriendPrefs } from '../../core/friendPrefs';
import { useApp } from '../../core/store';
import { ActionTiles, BatteryIcon, EmptyState, H, PresenceDot, presenceState, Toast, type ActionTile } from '../../ui/kit';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { Fold, Group, ListRow, SwitchRow } from '../../ui/screens-common/Layout';
import { FriendInfo } from '../../ui/friend/FriendInfo';
import { useNow } from '../../ui/friend/useNow';
import { AvatarStill } from '../../ui/map/Sprites';
import { driveLabel } from '../../ui/friend/friendMetrics';
import { AskCard } from '../../ui/drive/AskCards';
import { MeetupCard } from '../../ui/drive/MeetupCards';
import { useMeetup } from '../../core/meetup';
import { MEETUP } from '@crewmap/shared/meetup';
import { ShareUserRow } from '../../ui/share/ShareUserRow';
import { succeeded } from '../../ui/succeeded';
import { useFriendContext } from '../../ui/drive/DriveHud';
import { DRIVE_UX } from '../../ui/drive/driveUx';
import { CheckInAlertBanner } from '../../ui/safety/CheckInAlertBanner';
import { promptSosMute, unmuteSos } from '../../ui/safety/sosMute';
import { font, palette, type, useTheme } from '../../ui/theme';

export default function FriendSheet() {
  const { id, sosMute } = useLocalSearchParams<{ id: string; sosMute?: string }>();
  const router = useRouter();
  const nav = useNavigation();
  const th = useTheme();
  const now = useNow();
  const f = useApp((s) => s.allFriends[id]);
  const me = useApp((s) => s.me);
  const places = useApp((s) => s.places);
  const navigating = useApp((s) => !!s.nav?.active && !!s.nav.progress);
  const digest = useApp((s) => s.emoteDigest[id]);
  const unread = useApp((s) => s.chatUnread[id] ?? 0);
  const muted = useFriendPrefs((s) => !!s.muted[id]);
  const sosMutes = useApp((s) => s.settings.sosMutes);
  const sosOff = sosMuted(sosMutes, id, now);
  // "Mute" on the full-screen SOS alert (D80) opens this screen with ?sosMute=1: offer the durations at once.
  useEffect(() => {
    if (sosMute === '1' && f) promptSosMute(id, f.profile.name);
  }, [sosMute, id, f?.profile.name]);
  const inDriveAlong = useDriveAlong(
    (s) => s.session?.members[id]?.state === 'joined' || s.session?.members[id]?.state === 'invited',
  );
  const liveEtaOn = useDriveAlong((s) => s.etaOut.includes(id));
  const etaIn = useDriveAlong((s) => s.etaIn[id]);
  const prefsLoaded = useFriendPrefs((s) => s.loaded);
  const askMuted = useFriendPrefs((s) => !!s.askMuted[id]);
  const asks = useAsks((s) => s.entries);
  const meetInvites = useMeetup((s) => s.invites);
  const [removeAsk, setRemoveAsk] = useState(false);
  const [rev, setRev] = useState(0);
  const [toast, setToast] = useState<{ message: string; tone: 'neutral' | 'danger' } | null>(null);
  const fix = useCoarseFix();
  // While moving: a compact card (drive-along, directions, emote) that closes itself when left alone.
  const compact = useFriendContext() === 'driveMoving';
  const [touch, setTouch] = useState(0);
  // Opened card: that friend's drive time refreshes now and stays focused while open (D45).
  useEffect(() => {
    engine.net.etaFocus = id;
    // After the sheet finishes opening, so the refresh never stalls the transition.
    const task = setTimeout(() => void engine.tracking?.refreshEtas(), 320);
    return () => {
      clearTimeout(task);
      if (engine.net.etaFocus === id) engine.net.etaFocus = null;
    };
  }, [id]);
  // Only while this card is on top: a chat / emote screen pushed over it must not be the one that gets popped.
  useFocusEffect(
    useCallback(() => {
      if (!compact) return;
      const timer = setTimeout(() => goBack(router), DRIVE_UX.detailsAutoCloseMs);
      return () => clearTimeout(timer);
    }, [compact, touch, router]),
  );

  useEffect(() => {
    if (!prefsLoaded) void loadMuted().catch(() => undefined);
  }, [prefsLoaded]);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack(router);
      return true;
    });
    return () => sub.remove();
  }, [router]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(timer);
  }, [toast]);

  // The subscriptions live in the Yjs doc (not in the store): `rev` re-reads them after each local change.
  const subs = useMemo(
    () =>
      me
        ? [...engine.net.doc.subscriptions.values()].filter(
            (s) => s.subscriber === me.deviceId && s.target === id,
          )
        : [],
    [me, id, rev],
  );

  const shareEta = useCallback(async () => {
    const nav = useApp.getState().nav;
    const pr = nav?.active ? nav.progress : null;
    if (!pr) return;
    const ok = await engine.chat.send(
      id,
      t('friend.etaMsg', { time: formatClock(pr.eta), min: formatMinutes(pr.remainingS) }),
    );
    setToast({ message: t(ok ? 'friend.etaSent' : 'friend.etaFailed'), tone: ok ? 'neutral' : 'danger' });
  }, [id]);

  // Before the early return: the friend can vanish while this sheet is open (removed, left), and hooks must not change.
  const followable = useDriveAlong((s) => !!s.followLines[id] && !s.followLines[id]?.end && s.etaIn[id]?.sid === s.followLines[id]?.sid && s.following !== id);

  if (!f || !me) {
    return (
      <View style={{ flexGrow: 1, backgroundColor: th.bg }}>
        <EmptyState
          testID="friend-gone"
          icon="person"
          title={t('friend.gone')}
          action={{ label: t('common.close'), onPress: () => goBack(router) }}
        />
      </View>
    );
  }
  const p = f.presence;
  const canLocate = !!p && !f.paused;
  const theirPlaces = places.filter((pl) => pl.owner === id && pl.visibility === 'shared');
  const subFor = (placeId: string) => subs.find((s) => s.placeId === placeId);
  const setSub = (placeId: string, patch: Partial<ArrivalSubscription>) => {
    const cur = subFor(placeId) ?? {
      id: `${me.deviceId.slice(0, 8)}-${id.slice(0, 8)}-${placeId}`,
      subscriber: me.deviceId,
      target: id,
      placeId,
      arrive: false,
      leave: false,
    };
    engine.net.doc.subscriptions.set(cur.id, { ...cur, ...patch });
    setRev((r) => r + 1);
  };
  const homeSub = subs.find((s) => s.drivingHome);
  // Ask location = "where do you want me?"; a crewmate whose policy shows me nothing still offers "ask to share once" (D47).
  const askWhere = engine.asks.availability(id, 'where');
  const askOnce = engine.asks.availability(id, 'once');
  const locHidden = !canLocate || p?.prec !== 'p';
  const askLabel = (a: typeof askWhere, ok: string) => (a === 'old' ? t('ask.needsUpdate') : a === 'ok' ? ok : t('fa.asked'));
  const askToast = (a: typeof askWhere) =>
    setToast({ message: a === 'ok' ? t('fa.asked') : a === 'old' ? t('ask.needsUpdate') : a === 'offline' ? t('friend.etaFailed') : t('ask.tooSoon'), tone: a === 'ok' ? 'neutral' : 'danger' });
  const myAsks = [...incomingPrompts(asks), ...destinationCards(asks)].filter((e) => e.peer === id);
  const myMeets = meetInvites.filter((e) => e.from === id && (e.state === 'pending' || e.state === 'placed' || (e.state === 'joined' && now <= e.until + MEETUP.skewMs)));
  const canLiveEta = navigating && engine.companions.availability(id, 'etaShare', 'eta-share') === 'ok';
  const canChat = peerSupports(p, 'chat') !== false;
  const hasStats = !!f.profile.stats;
  const ago = p ? agoParts(p.t, now) : null;
  const goTo = () => {
    if (p)
      router.push({
        pathname: '/route',
        params: { name: f.profile.name, lat: String(p.lat), lng: String(p.lng), friend: id },
      });
  };

  const meetable = engine.meetups.availability(id);
  const locate = () => {
    locateFriend(id);
    router.dismissTo('/');
  };
  const ring = () =>
    void engine.asks.ring(id).then((r) =>
      setToast({
        message: r === 'ok' ? t('ring.sent', { name: f.profile.name }) : r === 'wait' ? t('ask.tooSoon') : r === 'old' ? t('ask.needsUpdate') : t('friend.etaFailed'),
        tone: r === 'ok' ? 'neutral' : 'danger',
      }),
    );
  const setHomeSub = (v: boolean) => {
    const home = theirPlaces.find((pl) => pl.icon === 'home');
    const sid = `${me.deviceId.slice(0, 8)}-${id.slice(0, 8)}-home`;
    if (v) engine.net.doc.subscriptions.set(sid, { id: sid, subscriber: me.deviceId, target: id, placeId: home?.id ?? 'home', arrive: false, leave: false, drivingHome: true });
    else engine.net.doc.subscriptions.delete(homeSub?.id ?? sid);
    setRev((r) => r + 1);
  };
  const arrivalsOn = subs.reduce((n, x) => n + (x.arrive ? 1 : 0) + (x.leave ? 1 : 0) + (x.drivingHome ? 1 : 0), 0);
  // The four things people open a friend for (three while driving); the rest is a list below. Someone hidden offers "ask" instead of "locate".
  const tiles: ActionTile[] = [
    ...(compact
      ? []
      : [{ key: 'chat', testID: 'open-chat', icon: 'chat', label: t('friend.message'), badge: unread, disabled: !canChat, onPress: () => router.push({ pathname: '/chat/[id]', params: { id } }) } as const]),
    { key: 'emote', testID: 'friend-emote', icon: 'heart', label: t('friend.emote'), onPress: () => router.push({ pathname: '/emote/[id]', params: { id } }) },
    compact || canLocate
      ? { key: 'locate', testID: 'friend-locate', icon: 'locate', label: t('friend.locate'), onPress: locate }
      : { key: 'ask', testID: 'friend-ask-location', icon: 'locate', label: askLabel(askWhere, t('fa.askLocation')), disabled: askWhere !== 'ok', onPress: () => void engine.asks.ask(id, 'where').then(askToast) },
    { key: 'drive', testID: 'friend-drive-along', icon: 'car', label: t('gd.title'), onPress: () => router.push(inDriveAlong ? '/drive-along' : { pathname: '/search', params: { with: id } }) },
  ];

  // The ScrollView must be the screen's first view: an iOS form sheet sizes only that, and a flex:1 wrapper renders blank there.
  return (
    <>
      <ScrollView
        nestedScrollEnabled
        style={{ backgroundColor: th.bg }}
        onTouchStart={compact ? () => setTouch((n) => n + 1) : undefined}
        contentContainerStyle={{ padding: 20, paddingTop: 28, gap: 16 }}
      >
        <CheckInAlertBanner friendId={id} name={f.profile.name} />
        <View style={styles.head}>
          <View>
            <View style={[styles.avatar, { backgroundColor: th.cardAlt }]}>
              <AvatarStill avatar={f.profile.avatar} size={80} />
            </View>
            <View style={styles.dot}>
              <PresenceDot state={presenceState(f)} ring={th.bg} size={18} />
            </View>
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <H>{f.profile.name}</H>
            {f.paused ? (
              <Text style={[type.body, { color: th.textSoft }]}>{t(f.offTrip ? 'map.offTrip' : 'map.paused')}</Text>
            ) : p ? (
              <>
                {!!driveLabel(f, fix) && (
                  <Text style={[type.headline, font('bold'), { color: th.accent }]} testID="friend-eta">
                    {driveLabel(f, fix)}
                  </Text>
                )}
                {p.eta !== undefined && p.etaSrc && (
                  <Text style={[type.small, font('medium'), { color: th.textSoft }]} testID="friend-eta-via">
                    {t('friend.etaVia', { time: formatClock(p.eta), app: t(`friend.etaVia.${p.etaSrc}`) })}
                  </Text>
                )}
                {compact && <View style={styles.meta}>
                  {p.bat !== null && (
                    <>
                      <BatteryIcon pct={p.bat} charging={p.chg} size={12} color={th.textSoft} />
                      <Text style={[type.caption, { color: th.textSoft }]}>
                        {t('map.battery', { pct: p.bat })}
                      </Text>
                      <Text style={[type.caption, { color: th.textFaint }]}>·</Text>
                    </>
                  )}
                  {ago && (
                    <Text style={[type.caption, { color: th.textSoft }]}>
                      {t(`friend.ago.${ago.unit}`, { n: ago.n })}
                    </Text>
                  )}
                </View>}
                {!!f.once && (
                  <Text style={[type.small, font('bold'), { color: palette.sun }]} testID="friend-once-badge">
                    {t('ask.sharedOnce', { min: minutesLeft(f.once.until, now) })}
                  </Text>
                )}
                {digest && (
                  <Text style={[type.caption, { color: th.textSoft }]} testID="friend-emote-digest">
                    {t('emote.digest', { name: f.profile.name, count: digest.count })}
                  </Text>
                )}
              </>
            ) : (
              <Text style={[type.body, { color: th.textSoft }]} testID="friend-not-shared">
                {t('ask.notShared')}
              </Text>
            )}
          </View>
        </View>

        {myAsks.map((e) => (
          <AskCard key={e.id} entry={e} pill={false} />
        ))}
        {myMeets.map((e) => (
          <MeetupCard key={e.id} inv={e} pill={false} />
        ))}

        <ActionTiles items={tiles} large={compact} />

        {!!etaIn && (
          <Text testID="friend-live-eta" style={[type.small, font('bold'), { color: th.accent }]}>
            {t('fa.etaIn', { time: formatClock(etaIn.eta), dest: etaIn.dest })}
          </Text>
        )}

        {!compact && <FriendInfo id={id} f={f} />}

        {(!compact || canLocate || navigating || canLiveEta || liveEtaOn || followable) && (
          <Group>
            {(canLiveEta || liveEtaOn) && <SwitchRow testID="friend-live-eta-toggle" icon="clock" label={t('fa.liveEta')} value={liveEtaOn} onChange={(v) => void engine.companions.shareEta(id, v)} />}
            {(canLocate || navigating) && (
              <ListRow
                testID="friend-share-eta"
                icon="share"
                label={t('friend.shareEta')}
                onPress={() => {
                  if (navigating) void shareEta();
                  else goTo();
                }}
              />
            )}
            {canLiveEta && <ListRow testID="friend-send-route" icon="route" label={t('card.shareRoute')} onPress={() => void succeeded(() => engine.companions.shareRouteInChat(id, engine.chat)).then((ok) => setToast({ message: t(ok ? 'ns.sent' : 'ns.failed'), tone: ok ? 'neutral' : 'danger' }))} />}
            {followable && (
              <ListRow
                testID="friend-follow"
                icon="eye"
                label={t('card.follow')}
                onPress={() => {
                  engine.companions.follow(id);
                  router.replace('/');
                }}
              />
            )}
            {!compact && !canLocate && <ListRow testID="friend-locate" icon="locate" label={t('friend.locate')} onPress={locate} />}
            {!compact && locHidden && !f.once && (
              <ListRow testID="friend-ask-once" icon="clock" label={askLabel(askOnce, t('ask.askOnce'))} disabled={askOnce !== 'ok'} onPress={() => void engine.asks.ask(id, 'once').then(askToast)} />
            )}
            {!compact && (
              <ListRow
                testID="friend-meet-halfway"
                icon="pin"
                label={t('meet.halfway')}
                value={meetable === 'old' ? t('ask.needsUpdate') : undefined}
                disabled={meetable !== 'ok'}
                onPress={() => router.push({ pathname: '/meetup', params: { friend: id } })}
              />
            )}
            {!compact && <ListRow testID="friend-ring" icon="bell" label={t('ring.action')} onPress={ring} />}
            {!compact && (
              <ListRow testID="friend-stats" icon="trophy" label={t('friend.stats')} value={hasStats ? undefined : t('friend.noStats')} disabled={!hasStats} onPress={() => router.push({ pathname: '/stats', params: { who: id } })} />
            )}
          </Group>
        )}

        {!compact && (
          <>
            <Group title={t('friend.notify')}>
              <SwitchRow testID="friend-mute" label={t('friend.mute')} value={muted} onChange={(v) => void setMuted(id, v).catch(() => undefined)} />
              <SwitchRow testID="friend-ask-mute" label={t('ask.mute')} value={askMuted} onChange={(v) => void setAskMuted(id, v)} />
              <SwitchRow testID="friend-sos-mute" label={t('sos.muteRow')} value={sosOff} onChange={(v) => (v ? promptSosMute(id, f.profile.name) : unmuteSos(id))} />
              <Fold testID="friend-arrivals" label={t('friend.arrivals')} value={arrivalsOn > 0 ? String(arrivalsOn) : t('common.off')}>
                <SwitchRow testID="friend-driving-home" label={t('friend.drivingHome')} value={!!homeSub} onChange={setHomeSub} />
                {theirPlaces.flatMap((pl) => {
                  const sub = subFor(pl.id);
                  return [
                    <SwitchRow key={`${pl.id}-a`} label={t('friend.arrives', { place: pl.name })} value={sub?.arrive ?? false} onChange={(v) => setSub(pl.id, { arrive: v })} />,
                    <SwitchRow key={`${pl.id}-l`} label={t('friend.leaves', { place: pl.name })} value={sub?.leave ?? false} onChange={(v) => setSub(pl.id, { leave: v })} />,
                    sub?.arrive || sub?.leave ? <SwitchRow key={`${pl.id}-o`} label={t('fa.once')} value={sub.once ?? false} onChange={(v) => setSub(pl.id, { once: v })} /> : null,
                  ];
                })}
              </Fold>
            </Group>

            <ShareUserRow friendId={id} name={f.profile.name} />

            {engine.crews.canRemoveFriend(id) && (
              <Group>
                <ListRow testID="friend-remove" danger label={t('friend.remove')} onPress={() => setRemoveAsk(true)} />
              </Group>
            )}
          </>
        )}
      </ScrollView>
      <ConfirmSheet
        visible={removeAsk}
        title={f.profile.name}
        message={t('crew.removeFriendConfirm', { name: f.profile.name })}
        confirmLabel={t('circle.remove')}
        onConfirm={() => {
          setRemoveAsk(false);
          void engine.crews.removeFriend(id).then(
            (r) => {
              if (r.blocked === 0) {
                if (nav.isFocused()) goBack(router);
              } else if (r.removedFrom > 0) setToast({ message: t('crew.removeFriendPartial', { n: r.removedFrom }), tone: 'neutral' });
              else setToast({ message: t('err.title'), tone: 'danger' });
            },
            () => setToast({ message: t('err.title'), tone: 'danger' }),
          );
        }}
        onCancel={() => setRemoveAsk(false)}
      />
      {toast && (
        <Toast
          testID="friend-toast"
          message={toast.message}
          tone={toast.tone}
          icon={toast.tone === 'danger' ? 'alert' : 'check'}
          style={styles.toast}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  avatar: {
    width: 88,
    height: 88,
    borderRadius: 44,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { position: 'absolute', right: 2, bottom: 2 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' },
  toast: { position: 'absolute', left: 16, right: 16, top: 16 },
});
