import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCountdown } from '@crewmap/shared/friend';
import { t } from '@crewmap/shared/i18n';
import { allAnswered, canCompute, secondsLeft, type MeetMember, type MeetSuggestion } from '@crewmap/shared/meetup';
import { formatMinutes } from '@crewmap/shared/units';
import { engine } from '../core/engine';
import { useConverge } from '../core/converge';
import { useMeetup } from '../core/meetup';
import { ConvergeBlock } from '../ui/meetup/ConvergeBlock';
import { useApp } from '../core/store';
import { Badge, Button, Card, ListItem, ScreenHeader, SectionLabel } from '../ui/kit';
import { pageX, useLayoutMode } from '../ui/layout';
import { succeeded } from '../ui/succeeded';
import { useNow } from '../ui/friend/useNow';
import { font, type, useTheme } from '../ui/theme';

/**
 * Fair meeting point (D86). Opened from the crew screen ("Meet up", `crew`) or a crewmate ("Meet halfway", `friend`):
 * invites go out on open; the list shows who joined live; "Find a spot" scores the spots (minimax drive time) and
 * shows the top 3 with everyone's ETA; "Choose" sends the spot to whoever joined, and Navigate starts the route.
 */
export default function Meetup() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const lay = useLayoutMode();
  const { crew, friend } = useLocalSearchParams<{ crew?: string; friend?: string }>();
  const org = useMeetup((s) => s.org);
  const result = useMeetup((s) => s.result);
  const computing = useMeetup((s) => s.computing);
  const friends = useApp((s) => s.allFriends);
  const me = useApp((s) => s.me);
  const gathering = org?.phase === 'gathering';
  const host = useConverge((s) => (s.host && s.host.id === org?.id ? s.host : null));
  const now = useNow(1000, gathering);
  const [msg, setMsg] = useState('');
  const [beginFailed, setBeginFailed] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin();
  }, []);
  const begin = () => {
    setMsg('');
    const all = useApp.getState().allFriends;
    const ids = friend ? [friend] : Object.values(all).filter((f) => !!crew && f.crews.includes(crew)).map((f) => f.profile.deviceId);
    setBeginFailed(ids.length === 0);
    if (ids.length === 0) return setMsg(t('lb.empty'));
    void succeeded(() => engine.meetups.begin(ids)).then((ok) => {
      setMsg(ok ? '' : t('meet.offline'));
      setBeginFailed(!ok);
    });
  };
  // Leaving the screen any way (header, system back) ends the meetup: invitees are told, positions wiped.
  useEffect(() => () => engine.meetups.close(), []);

  const name = (id: string) => (id === me?.deviceId ? t('circle.you') : (friends[id]?.profile.name ?? ''));
  const left = org && gathering ? secondsLeft(org, now) : 0;
  const status = (m: MeetMember) =>
    m.status === 'joined'
      ? m.pos?.prec === 'p'
        ? t('meet.joined')
        : t('meet.joinedApprox')
      : m.status === 'declined'
        ? t('meet.declined')
        : m.status === 'failed'
          ? t('meet.failed')
          : m.status === 'old'
            ? t('ask.needsUpdate')
            : t('meet.waiting');
  const tone = (m: MeetMember) => (m.status === 'joined' ? 'ok' : m.status === 'waiting' ? 'neutral' : m.status === 'old' ? 'sun' : 'danger');

  const find = async () => {
    setMsg('');
    const r = await engine.meetups.compute();
    if (r === 'noFix') setMsg(t('ask.noFix'));
    else if (r === 'none') setMsg(t('meet.none'));
  };

  const spotName = (s: MeetSuggestion) => (s.kind === 'poi' ? s.name : s.name ? t('meet.nearRoad', { road: s.name }) : t('meet.spot'));
  const eta = (s: number, approx: boolean) => `${approx ? '~' : ''}${formatMinutes(s)}`;
  const leave = () => {
    engine.meetups.close();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const navigate = () => {
    const p = org?.place;
    if (!p) return;
    engine.meetups.close();
    router.replace({ pathname: '/route', params: { name: p.name, lat: String(p.lat), lng: String(p.lng) } });
  };

  return (
    <View style={{ flex: 1, backgroundColor: th.bg }}>
      <ScrollView contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 12, paddingBottom: insets.bottom + 30 }}>
        <ScreenHeader title={friend ? t('meet.halfway') : t('meet.up')} onBack={leave} />
        {org && gathering && (
          <Text testID="meet-timer" style={[type.small, font('bold'), { color: left > 0 ? th.textSoft : th.accent }]}>
            {left > 0 ? t('meet.timeLeft', { time: formatCountdown(left * 1000) }) : t('meet.timeUp')}
          </Text>
        )}
        {org && (
          <Card style={{ paddingVertical: 4 }}>
            <ListItem title={t('circle.you')} testID="meet-me" trailing={<Badge tone="ok" label={t('meet.joined')} />} />
            {org.members.map((m) => (
              <ListItem key={m.id} testID={`meet-member-${name(m.id)}`} title={name(m.id)} trailing={<Badge tone={tone(m)} label={status(m)} />} />
            ))}
          </Card>
        )}
        {!!msg && <Text style={[type.small, { color: th.danger }]}>{msg}</Text>}
        {beginFailed && <Button testID="meet-retry" kind="secondary" label={t('common.retry')} onPress={begin} />}
        {org && gathering && !result && (
          <Button
            testID="meet-find"
            icon="pin"
            label={t('meet.find')}
            kind={allAnswered(org) || left === 0 ? 'primary' : 'secondary'}
            loading={computing}
            disabled={!canCompute(org)}
            onPress={() => void find()}
          />
        )}
        {gathering && result && (
          <>
            {result.estimated && <SectionLabel>{t('meet.estimated')}</SectionLabel>}
            {result.suggestions.map((s, i) => {
              const slowest = Math.max(...s.etas.map((e) => e.s));
              return (
                <Card key={s.id} style={{ gap: 8 }}>
                  <Text testID={`meet-spot-${i}`} style={[type.headline, { color: th.text }]} numberOfLines={2}>
                    {spotName(s)}
                  </Text>
                  {!!s.category && <Text style={[type.caption, { color: th.textSoft }]}>{s.category}</Text>}
                  {s.etas.map((e) => (
                    <View key={e.id} style={styles.eta}>
                      <Text style={[type.small, { color: th.text, flex: 1 }]} numberOfLines={1}>
                        {name(e.id)}
                      </Text>
                      <Text style={[type.small, e.s === slowest ? font('bold') : null, { color: e.s === slowest ? th.text : th.textSoft }]}>{eta(e.s, e.approx)}</Text>
                    </View>
                  ))}
                  <Button testID={`meet-choose-${i}`} compact label={t('meet.choose')} onPress={() => void engine.meetups.pick(i)} />
                </Card>
              );
            })}
          </>
        )}
        {org?.phase === 'chosen' && org.place && (
          <Card style={{ gap: 8 }}>
            <Badge tone="ok" label={t('meet.sent')} />
            <Text testID="meet-chosen" style={[type.headline, { color: th.text }]} numberOfLines={2}>
              {org.place.name}
            </Text>
            {host ? (
              <ConvergeBlock id={host.id} others={host.members.map((m) => ({ who: m, s: host.statuses[m] ?? null }))} />
            ) : (
              org.place.eta !== null && <Text style={[type.small, { color: th.textSoft }]}>{eta(org.place.eta, org.place.approx)}</Text>
            )}
            <View style={styles.row}>
              <Button testID="meet-navigate" compact icon="pin" label={t('ask.navigate')} onPress={navigate} />
              <Button testID="meet-close" compact kind="ghost" label={t('common.close')} onPress={leave} />
            </View>
          </Card>
        )}
        {gathering && <Button testID="meet-cancel" kind="ghost" label={t('common.cancel')} onPress={leave} />}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  eta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
});
