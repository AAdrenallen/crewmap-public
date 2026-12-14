import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { resolveDriverFor } from '@crewmap/shared/convoy';
import { t } from '@crewmap/shared/i18n';
import { MUSIC, parseSongInput, upcoming, type AddError, type GuestSession, type WireSong } from '@crewmap/shared/music';
import { engine } from '../core/engine';
import { useConvoyTopo } from '../core/convoyTopo';
import { useMusic } from '../core/musicQueue';
import { useApp } from '../core/store';
import { Badge, Button, Card, EmptyState, Field, IconButton, KeyboardScroll, ListItem, ScreenHeader, SectionLabel } from '../ui/kit';
import { pageX, useLayoutMode } from '../ui/layout';
import { font, type, useTheme } from '../ui/theme';

/**
 * Crew music queue (D92). From the crew screen (`crew`): this phone becomes the player for that crew. From the
 * notification or the crew screen of a guest: join a crewmate's queue, add songs (text or a pasted share link),
 * remove your own. Fair order is computed by the host (round-robin across people).
 */
export default function Music() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const lay = useLayoutMode();
  const { crew } = useLocalSearchParams<{ crew?: string }>();
  const host = useMusic((s) => s.host);
  const running = useMusic((s) => s.running);
  const status = useMusic((s) => s.status);
  const lastPlay = useMusic((s) => s.lastPlay);
  const guests = useMusic((s) => s.guests);
  const friends = useApp((s) => s.allFriends);
  const me = useApp((s) => s.me);
  const [access, setAccess] = useState(() => platform.os === 'android' && platform.media.hasAccess());
  const [msg, setMsg] = useState('');

  useEffect(() => engine.musicQueues.watchAccess(setAccess), []);

  const name = (id: string) => (id === me?.deviceId ? t('circle.you') : (friends[id]?.profile.name ?? t('mq.someone')));
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const canHost = true;
  // D110: a passenger's adds go to the queue of the car they ride in first (the convoy topology's driver).
  const myDriver = useConvoyTopo((s) => (me ? resolveDriverFor(s.topo, me.deviceId) : null));
  const sessions = guests
    .filter((g) => !crew || friends[g.host]?.crews.includes(crew) || g.host === myDriver)
    .sort((a, b) => Number(b.host === myDriver) - Number(a.host === myDriver));

  const startHost = async () => {
    if (!crew) return;
    setMsg('');
    const ok = await engine.musicQueues.host(crew);
    if (!ok) setMsg(t('mq.notSent'));
  };

  return (
    <View style={{ flex: 1, backgroundColor: th.bg }}>
      <KeyboardScroll contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 12, paddingBottom: insets.bottom + 30 }}>
        <ScreenHeader title={t('mq.title')} onBack={back} />
        {!!msg && <Text style={[type.small, { color: th.danger }]}>{msg}</Text>}

        {host ? (
          <>
            {!access && platform.os === 'android' && (
              <Card style={{ gap: 8 }}>
                <Text testID="mq-access-why" style={[type.small, { color: th.text }]}>
                  {t('mq.access')}
                </Text>
                <Button testID="mq-access" compact label={t('mq.allow')} onPress={() => void platform.externalNavStatus.requestAccess()} />
              </Card>
            )}
            <Card style={{ gap: 8 }}>
              <SectionLabel>{t('mq.nowPlaying')}</SectionLabel>
              {host.queue.current ? (
                <SongRow song={host.queue.current} by={name(host.queue.current.by)} testID="mq-current" />
              ) : (
                <Text style={[type.small, { color: th.textSoft }]}>{t('mq.empty')}</Text>
              )}
              {running && host.queue.current && (status === 'unconfirmed' || !access) && <Text style={[type.small, { color: th.textSoft }]}>{t('mq.tapNext')}</Text>}
              {lastPlay === 'none' && <Text style={[type.small, { color: th.danger }]}>{t('mq.noPlayer')}</Text>}
              <View style={styles.row}>
                <Button
                  testID="mq-next"
                  compact
                  icon="volume"
                  label={running ? t('mq.next') : t('mq.play')}
                  disabled={host.queue.items.length === 0 && !host.queue.current}
                  onPress={() => engine.musicQueues.playNext()}
                />
                {running && <Button testID="mq-pause" compact kind="secondary" label={t('mq.pause')} onPress={() => engine.musicQueues.pause()} />}
              </View>
            </Card>
            <SongForm testID="mq-host" mine={host.queue.items.filter((i) => i.by === host.me).length} onAdd={(s) => Promise.resolve(engine.musicQueues.hostQueue(s))} />
            <UpNext list={upcoming(host.queue)} name={name} canRemove={() => true} onRemove={(id) => engine.musicQueues.hostRemoveSong(id)} />
            {host.guests.length > 0 && <Text style={[type.small, { color: th.textSoft }]}>{host.guests.map(name).join(', ')}</Text>}
            <Button testID="mq-end" kind="ghost" label={t('mq.end')} onPress={() => engine.musicQueues.endHosting()} />
          </>
        ) : (
          crew &&
          canHost && <Button testID="mq-host-start" icon="volume" label={t('mq.host')} onPress={() => void startHost()} />
        )}

        {sessions.map((g) => (
          <GuestQueue key={g.s} g={g} me={me?.deviceId ?? ''} name={name} />
        ))}
        {!host && sessions.length === 0 && !(crew && canHost) && <EmptyState icon="volume" title={t('mq.none')} />}
      </KeyboardScroll>
    </View>
  );
}

function GuestQueue({ g, me, name }: { g: GuestSession; me: string; name: (id: string) => string }) {
  const th = useTheme();
  const [joining, setJoining] = useState(false);
  const syncHost = useMusic((s) => s.syncHost);
  const matching = syncHost === g.host;
  const mine = g.up.filter((s) => s.by === me).length;
  return (
    <>
      <SectionLabel>{t('mq.hostOf', { name: name(g.host) })}</SectionLabel>
      {!g.joined ? (
        <Button
          testID="mq-join"
          icon="volume"
          label={joining ? t('mq.joining') : t('mq.join')}
          disabled={joining}
          onPress={() => {
            setJoining(true);
            void engine.musicQueues.join(g.host).then((ok) => !ok && setJoining(false));
          }}
        />
      ) : (
        <>
          <Card style={{ gap: 8 }}>
            <SectionLabel>{t('mq.nowPlaying')}</SectionLabel>
            {g.cur ? <SongRow song={g.cur} by={name(g.cur.by)} testID="mq-guest-current" /> : <Text style={[type.small, { color: th.textSoft }]}>{t('mq.empty')}</Text>}
            <View style={styles.row}>
              <Button
                testID="mq-convoy-sync"
                compact
                kind={matching ? 'primary' : 'secondary'}
                icon="users"
                label={matching ? t('mq.matching') : t('mq.matchCar')}
                onPress={() => engine.musicQueues.setConvoySync(matching ? null : g.host)}
              />
              {g.cur && (
                <Button
                  testID="mq-match-now"
                  compact
                  kind="secondary"
                  icon="volume"
                  label={t('mq.matchNow')}
                  onPress={() => engine.musicQueues.matchHostNow(g.host)}
                />
              )}
            </View>
          </Card>
          <SongForm testID="mq-guest" mine={mine} onAdd={(s) => engine.musicQueues.queueTo(g.host, s).then((ok) => (ok ? null : 'sendFailed'))} />
          <UpNext list={g.up} name={name} canRemove={(s) => s.by === me} onRemove={(id) => engine.musicQueues.removeFrom(g.host, id)} />
          <Button testID="mq-leave" kind="ghost" label={t('mq.leave')} onPress={() => engine.musicQueues.leave(g.host)} />
        </>
      )}
    </>
  );
}

function SongRow({ song, by, testID }: { song: { title: string; artist: string }; by: string; testID?: string }) {
  return <ListItem testID={testID} title={song.title} subtitle={[song.artist, by].filter(Boolean).join(' · ')} />;
}

function UpNext({ list, name, canRemove, onRemove }: { list: WireSong[]; name: (id: string) => string; canRemove: (s: WireSong) => boolean; onRemove: (id: string) => void }) {
  if (list.length === 0) return null;
  return (
    <>
      <SectionLabel>{t('mq.upNext')}</SectionLabel>
      <Card style={{ paddingVertical: 4 }}>
        {list.map((s, i) => (
          <ListItem
            key={s.id}
            testID={`mq-up-${i}`}
            title={s.title}
            subtitle={[s.artist, name(s.by)].filter(Boolean).join(' · ')}
            trailing={canRemove(s) ? <IconButton testID={`mq-remove-${i}`} icon="trash" label={t('mq.remove')} onPress={() => onRemove(s.id)} /> : undefined}
          />
        ))}
      </Card>
    </>
  );
}

type FormError = AddError | 'sendFailed' | 'needTitle';

const errorText = (e: FormError): string =>
  e === 'needTitle' || e === 'empty'
    ? t('mq.needTitle')
    : e === 'full'
      ? t('mq.errFull')
      : e === 'userFull'
        ? t('mq.errUserFull')
        : e === 'rate'
          ? t('mq.errRate')
          : t('mq.notSent');

/** Song field (title, free text or a pasted share link) + artist. A link without a readable title asks for one. */
function SongForm({ onAdd, mine, testID }: { onAdd: (s: { title: string; artist: string; url: string | null }) => Promise<FormError | null>; mine: number; testID: string }) {
  const th = useTheme();
  const [song, setSong] = useState('');
  const [artist, setArtist] = useState('');
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<FormError | null>(null);
  const [busy, setBusy] = useState(false);

  const onSong = (text: string) => {
    setErr(null);
    const p = parseSongInput(text);
    if (p.url) {
      // A pasted link: keep it, show what it gave (title, artist), let the guest type the rest.
      setUrl(p.url);
      setSong(p.title);
      if (p.artist && !artist) setArtist(p.artist);
      if (!p.resolved) setErr('needTitle');
      return;
    }
    setSong(text);
  };

  const submit = async () => {
    const typed = url ? { title: song.trim(), artist: artist.trim() } : parseSongInput(song);
    const title = typed.title;
    const art = artist.trim() || typed.artist;
    if (!title) {
      setErr('needTitle');
      return;
    }
    if (mine >= MUSIC.maxPerUser) {
      setErr('userFull');
      return;
    }
    setBusy(true);
    const e = await onAdd({ title, artist: art, url });
    setBusy(false);
    if (e) {
      setErr(e);
      return;
    }
    setSong('');
    setArtist('');
    setUrl(null);
    setErr(null);
  };

  return (
    <Card style={{ gap: 8 }}>
      <Field testID={`${testID}-song`} label={t('mq.song')} value={song} onChangeText={onSong} onClear={() => (setSong(''), setUrl(null), setErr(null))} autoCorrect={false} returnKeyType="next" />
      {url && <Badge tone="neutral" label={url.replace(/^https?:\/\//, '').slice(0, 40)} />}
      <Field testID={`${testID}-artist`} label={t('mq.artist')} value={artist} onChangeText={setArtist} autoCorrect={false} returnKeyType="send" onSubmitEditing={() => void submit()} />
      {err && <Text style={[type.small, font('medium'), { color: th.danger }]}>{errorText(err)}</Text>}
      <Button testID={`${testID}-add`} compact icon="plus" label={t('mq.add')} loading={busy} onPress={() => void submit()} />
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
});
