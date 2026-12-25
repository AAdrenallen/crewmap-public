import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { ALL_FRIENDS_CREW_ID, isAllFriendsCrew } from '@crewmap/p2p';
import type { AvatarConfig } from '@crewmap/shared/avatar';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../core/engine';
import { useApp } from '../core/store';
import { CrewPingSummary } from '../ui/CrewPingSummary';
import { SeenCue } from '../ui/crew/SeenCue';
import { useNow } from '../ui/friend/useNow';
import { InviterBadge } from '../ui/InviterBadge';
import { ActionTiles, Badge, BatteryIcon, Button, Card, Chip, Field, Icon, ListItem, PresenceDot, presenceState } from '../ui/kit';
import { AvatarStill } from '../ui/map/Sprites';
import { CheckInOptIn, useCheckInChoice } from '../ui/safety/CheckInOptIn';
import { SosButton } from '../ui/safety/SosButton';
import { Group, ListRow, Page, SectionLabel } from '../ui/screens-common/Layout';
import { Skeleton } from '../ui/screens-common/Skeleton';
import { useNotice } from '../ui/useNotice';
import { space, type, useTheme } from '../ui/theme';

function Avatar({ avatar, state }: { avatar: AvatarConfig; state: 'live' | 'stale' | 'off' | null }) {
  const th = useTheme();
  return (
    <View>
      <View style={[styles.avatar, { backgroundColor: th.cardAlt }]}>
        <AvatarStill avatar={avatar} size={44} />
      </View>
      {state && (
        <View style={styles.dot}>
          <PresenceDot state={state} ring={th.card} />
        </View>
      )}
    </View>
  );
}

/** One crew (D152): what to do together, who is in it, what it sees. Inviting is /invite; name, roles and leaving are /crew-edit. */
export default function Crew() {
  const router = useRouter();
  const params = useLocalSearchParams<{ add?: string }>();
  const th = useTheme();
  const crews = useApp((s) => s.crews);
  const focus = useApp((s) => s.circle);
  const friends = useApp((s) => s.allFriends);
  const sharing = useApp((s) => s.sharing);
  const shareAllFriends = useApp((s) => s.shareAllFriends);
  const me = useApp((s) => s.me);
  const chatUnread = useApp((s) => s.chatUnread);
  const ready = useApp((s) => s.ready);
  const now = useNow(30_000);
  const friendList = Object.values(friends);
  const hasFriends = friendList.length > 0;
  const [selId, setSel] = useState<string | null>(focus?.id ?? null);
  const isAllFriends = hasFriends && isAllFriendsCrew(selId);
  const circle = isAllFriends ? null : (crews.find((c) => c.id === selId) ?? crews[0] ?? null);
  const members = isAllFriends ? friendList : friendList.filter((f) => !!circle && f.crews.includes(circle.id));
  const [pinging, setPinging] = useState(false);
  const [pinged, setPinged] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const { notice, show, attempt } = useNotice();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!pinged) return;
    const id = setTimeout(() => setPinged(false), 3_000);
    return () => clearTimeout(id);
  }, [pinged]);

  // Old links and shortcuts: /crew?add=1 opened the invite card that now is a screen.
  if (params.add === '1') return <Redirect href="/invite" />;

  const pingCrew = async () => {
    if (pinging) return;
    setPinging(true);
    try {
      // D139: alert every crewmate (and refresh data); the summary below shows who it reached.
      if (circle) await engine.crewPings.ping(circle.id);
      else await engine.crews.pingCrew();
      if (mounted.current) setPinged(true);
    } catch {
      if (mounted.current) show(t('err.title'), 'danger');
    } finally {
      if (mounted.current) setPinging(false);
    }
  };

  const create = async () => {
    const n = name.trim();
    if (!n || !me) return;
    setBusy(true);
    try {
      setSel(await engine.crews.create(n, me.name, { checkIn: useCheckInChoice.getState().on }));
      setCreating(false);
      setName('');
    } catch {
      show(t('err.title'), 'danger');
    } finally {
      setBusy(false);
    }
  };

  /** Regroup needs my position and someone it can reach; either one missing used to look like a dead button. */
  const regroup = async (crewId: string) => {
    const failed = t(useApp.getState().fix ? 'meet.offline' : 'ask.noFix');
    if (await attempt(() => engine.regroups.begin(null, crewId), failed)) show(t('rg.title', { place: t('rg.here') }));
  };

  const crewParam = circle ? { crew: circle.id } : undefined;
  const allSees = shareAllFriends?.location ? t(`share.${shareAllFriends.location}`) : t(shareAllFriends ? 'share.custom' : 'share.followCrews');

  return (
    <View style={{ flex: 1 }}>
    <Page title={isAllFriends ? t('crew.allFriends') : (circle?.name ?? t('circle.title'))} right={<SosButton />}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
        {hasFriends && <Chip testID="crew-all-friends" label={t('crew.allFriends')} active={isAllFriends} onPress={() => setSel(ALL_FRIENDS_CREW_ID)} />}
        {crews.map((c) => (
          <Chip key={c.id} testID={'crew-' + c.name} label={`${c.name} · ${c.memberIds.length}`} active={!isAllFriends && c.id === circle?.id} onPress={() => setSel(c.id)} />
        ))}
        <Chip testID="crew-new" icon="plus" label={t('crew.new')} active={creating} onPress={() => setCreating((v) => !v)} />
      </ScrollView>
      {creating && (
        <Card style={{ gap: space(3) }}>
          <Field testID="crew-name" label={t('onb.crewName')} value={name} onChangeText={setName} autoFocus />
          <CheckInOptIn />
          <Button testID="crew-name-save" loading={busy} disabled={!name.trim()} label={t('crew.create')} onPress={() => void create()} />
        </Card>
      )}
      {circle && (
        <ActionTiles
          items={[
            { key: 'chat', testID: 'open-chat', icon: 'chat', label: t('share.chat'), badge: chatUnread[`crew:${circle.id}`], onPress: () => router.push({ pathname: '/chat/[id]', params: { id: `crew:${circle.id}` } }) },
            { key: 'drive', testID: 'crew-drive-along', icon: 'car', label: t('da.title'), onPress: () => router.push({ pathname: '/drive-along', params: crewParam }) },
            ...(members.length > 0
              ? ([
                  { key: 'meet', testID: 'crew-meetup', icon: 'pin', label: t('meet.up'), onPress: () => router.push({ pathname: '/meetup', params: crewParam }) },
                  { key: 'music', testID: 'crew-music', icon: 'music', label: t('mq.title'), onPress: () => router.push({ pathname: '/music', params: crewParam }) },
                ] as const)
              : []),
          ]}
        />
      )}

      <View style={{ gap: space(2) }}>
        <View style={styles.membersHead}>
          <View style={{ flex: 1 }}>
            <SectionLabel>{members.length > 0 ? t('crew.membersN', { n: members.length + (me ? 1 : 0) }) : t('crew.members')}</SectionLabel>
          </View>
          {members.length > 0 && <Button testID="crew-ping" compact kind="secondary" loading={pinging} label={pinged ? t('crew.pinged') : t('crew.ping')} onPress={() => void pingCrew()} />}
        </View>
        {circle && <CrewPingSummary crewId={circle.id} now={now} />}
        <Card style={{ paddingVertical: space(1) }}>
          {me && (
            <ListItem
              title={me.name}
              subtitle={t('circle.you')}
              leading={<Avatar avatar={me.avatar} state={null} />}
              testID="member-me"
              onPress={() => router.push('/avatar')}
              trailing={circle?.ownerId === me.deviceId ? <Badge tone="neutral" label={t('circle.owner')} /> : undefined}
            />
          )}
          {!ready && members.length === 0 && (
            <View style={{ gap: space(3), paddingVertical: space(3) }}>
              <Skeleton height={44} />
              <Skeleton height={44} />
            </View>
          )}
          {members.map((f) => {
            const p = f.presence;
            return (
              <ListItem
                key={f.profile.deviceId}
                testID={`member-${f.profile.name}`}
                title={f.profile.name}
                onPress={() => router.push({ pathname: '/friend/[id]', params: { id: f.profile.deviceId } })}
                leading={<Avatar avatar={f.profile.avatar} state={presenceState(f)} />}
                subtitle={<SeenCue name={f.profile.name} paused={f.paused} pausedLabel={t(f.offTrip ? 'map.offTrip' : 'map.paused')} presence={p} now={now} />}
                trailing={
                  <View style={styles.trail}>
                    {f.isOwner && !isAllFriends && <Badge tone="neutral" label={t('circle.owner')} />}
                    {circle && <InviterBadge crew={circle.id} id={f.profile.deviceId} />}
                    {isAllFriends && f.crews.length > 1 && <Badge tone="neutral" label={t('crew.inCrews', { n: f.crews.length })} />}
                    {p && p.bat !== null && !f.paused && (
                      <View style={styles.bat}>
                        <BatteryIcon pct={p.bat} charging={p.chg} size={12} color={th.textSoft} />
                        <Text style={[type.caption, { color: th.textSoft }]}>{t('map.battery', { pct: p.bat })}</Text>
                      </View>
                    )}
                  </View>
                }
              />
            );
          })}
          <ListItem
            testID="crew-invite"
            title={t(circle?.canInvite ? 'circle.invite' : 'crew.addFriend')}
            leading={
              <View style={[styles.avatar, { backgroundColor: th.accentSoft }]}>
                <Icon name="plus" size={22} color={th.accent} />
              </View>
            }
            onPress={() => router.push({ pathname: '/invite', params: circle?.canInvite ? crewParam : undefined })}
          />
        </Card>
      </View>

      {isAllFriends && (
        <Group>
          <ListRow testID="crew-sees-all-friends" icon="eye" label={t('crew.allFriendsSees')} value={allSees} onPress={() => router.push({ pathname: '/crew-sharing/[id]', params: { id: ALL_FRIENDS_CREW_ID } })} />
        </Group>
      )}
      {circle && (
        <Group>
          <ListRow testID="crew-sees" icon="eye" label={t('crew.sees')} value={t(`share.${sharing[circle.id]?.location ?? 'exact'}`)} onPress={() => router.push({ pathname: '/crew-sharing/[id]', params: { id: circle.id } })} />
          {members.length > 0 && <ListRow testID="crew-regroup" icon="users" label={t('rg.start')} onPress={() => void regroup(circle.id)} />}
          <ListRow testID="crew-edit" icon="sliders" label={t('crew.edit')} onPress={() => router.push({ pathname: '/crew-edit/[id]', params: { id: circle.id } })} />
        </Group>
      )}
    </Page>
    {notice}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: { width: 48, height: 48, borderRadius: 24, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', right: -1, bottom: -1 },
  trail: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  bat: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
  chips: { flexDirection: 'row', gap: space(2) },
  membersHead: { flexDirection: 'row', alignItems: 'flex-end', gap: space(2.5) },
});
