import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Image, Linking, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform, type MediaBrowseItem } from '@crewmap/platform';
import { resolveDriverFor } from '@crewmap/shared/convoy';
import { t } from '@crewmap/shared/i18n';
import {
  MUSIC,
  PROVIDERS,
  mergeRefs,
  parsePlaylistLink,
  parseSongInput,
  parseSongLink,
  upcoming,
  type AddError,
  type CatalogHit,
  type GuestSession,
  type PinnedPlaylist,
  type ProviderId,
  type Tier,
  type TrackRef,
  type WireSong,
} from '@crewmap/shared/music';
import { engine } from '../core/engine';
import { useConvoyTopo } from '../core/convoyTopo';
import { resolveSongLink, searchCatalog, useMusic, type SearchErr } from '../core/musicQueue';
import { useApp } from '../core/store';
import { Badge, Button, Card, EmptyState, Field, IconButton, KeyboardScroll, ListItem, ScreenHeader, SectionLabel } from '../ui/kit';
import { succeeded } from '../ui/succeeded';
import { pageX, useLayoutMode } from '../ui/layout';
import { font, type, useTheme } from '../ui/theme';

/**
 * Crew music queue (D92, D141, D148). From the crew screen (`crew`): this phone becomes the player for that crew. From
 * the notification or the crew screen of a guest: join a crewmate's queue, add songs (keyless catalog search or a
 * pasted song link from any service), remove your own. Fair order is computed by the host (round-robin across people).
 * The player sees, per song, how its own app was reached (tier glyph), picks when a match is unsure, and pins a
 * playlist that comes back after the crew's songs.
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
  const tiers = useMusic((s) => s.tiers);
  const ahead = useMusic((s) => s.ahead);
  const friends = useApp((s) => s.allFriends);
  const me = useApp((s) => s.me);
  const [access, setAccess] = useState(() => platform.media.hasAccess());
  const [msg, setMsg] = useState('');

  useEffect(() => engine.musicQueues.watchAccess(setAccess), []);

  const name = (id: string) => (id === me?.deviceId ? t('circle.you') : (friends[id]?.profile.name ?? t('mq.someone')));
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  // D110: a passenger's adds go to the queue of the car they ride in first (the convoy topology's driver).
  const myDriver = useConvoyTopo((s) => (me ? resolveDriverFor(s.topo, me.deviceId) : null));
  const sessions = guests
    .filter((g) => !crew || friends[g.host]?.crews.includes(crew) || g.host === myDriver)
    .sort((a, b) => Number(b.host === myDriver) - Number(a.host === myDriver));

  const startHost = async () => {
    if (!crew) return;
    setMsg('');
    const ok = await succeeded(() => engine.musicQueues.host(crew));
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
            <PlayerCard onAccess={setAccess} />
            <Card style={{ gap: 8 }}>
              <SectionLabel>{t('mq.nowPlaying')}</SectionLabel>
              {host.queue.current ? (
                <SongRow song={host.queue.current} by={name(host.queue.current.by)} tier={tiers[host.queue.current.id]} testID="mq-current" />
              ) : (
                <Text style={[type.small, { color: th.textSoft }]}>{t('mq.empty')}</Text>
              )}
              <PlayIssues />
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
            <UpNext
              list={upcoming(host.queue)}
              name={name}
              ahead={ahead}
              tiers={tiers}
              canRemove={(s) => s.id !== ahead}
              onRemove={(id) => engine.musicQueues.hostRemoveSong(id)}
            />
            {host.guests.length > 0 && <Text style={[type.small, { color: th.textSoft }]}>{host.guests.map(name).join(', ')}</Text>}
            <Button testID="mq-end" kind="ghost" label={t('mq.end')} onPress={() => engine.musicQueues.endHosting()} />
          </>
        ) : (
          crew && <Button testID="mq-host-start" icon="volume" label={t('mq.host')} onPress={() => void startHost()} />
        )}

        {sessions.map((g) => (
          <GuestQueue key={g.s} g={g} me={me?.deviceId ?? ''} name={name} />
        ))}
        {!host && sessions.length === 0 && !crew && <EmptyState icon="volume" title={t('mq.none')} />}
      </KeyboardScroll>
    </View>
  );
}

/** D148: an unsure match (the leader picks), the one-tap app prompt, and a session that started another song. */
function PlayIssues() {
  const th = useTheme();
  const choice = useMusic((s) => s.choice);
  const prompt = useMusic((s) => s.prompt);
  const wrong = useMusic((s) => s.wrong);
  const cur = useMusic((s) => s.host?.queue.current?.id);
  return (
    <>
      {choice && choice.id === cur && (
        <View style={{ gap: 4 }}>
          <Text style={[type.small, font('medium'), { color: th.text }]}>{t('mq.pickOne')}</Text>
          {choice.cands.map((c, i) => (
            <ListItem
              key={`${c.title}|${c.artist}|${i}`}
              testID={`mq-cand-${i}`}
              leading={<Art uri={c.art} />}
              title={c.title}
              subtitle={c.artist}
              onPress={() => engine.musicQueues.pickCandidate(c)}
            />
          ))}
        </View>
      )}
      {prompt && prompt.id === cur && (
        <Button testID="mq-open-app" compact kind="secondary" icon="volume" label={t('mq.openIn', { app: appLabel(prompt.app) || t('mq.playerApp') })} onPress={() => engine.musicQueues.openPrompt(prompt)} />
      )}
      {wrong && wrong === cur && (
        <View style={{ gap: 6 }}>
          <Text style={[type.small, font('medium'), { color: th.danger }]}>{t('mq.wrongSong')}</Text>
          <View style={styles.row}>
            <Button testID="mq-wrong-retry" compact kind="secondary" label={t('mq.findInApp')} onPress={() => engine.musicQueues.retryInApp()} />
            <Button testID="mq-wrong-skip" compact kind="ghost" label={t('mq.next')} onPress={() => engine.musicQueues.playNext()} />
          </View>
        </View>
      )}
    </>
  );
}

function GuestQueue({ g, me, name }: { g: GuestSession; me: string; name: (id: string) => string }) {
  const th = useTheme();
  const [joining, setJoining] = useState(false);
  const [joinFailed, setJoinFailed] = useState(false);
  const syncHost = useMusic((s) => s.syncHost);
  const matching = syncHost === g.host;
  const mine = g.up.filter((s) => s.by === me).length;
  return (
    <>
      <SectionLabel>{t('mq.hostOf', { name: name(g.host) })}</SectionLabel>
      {!g.joined && joinFailed && <Text testID="mq-join-failed" accessibilityLiveRegion="polite" style={[type.small, { color: th.danger }]}>{t('mq.notSent')}</Text>}
      {!g.joined ? (
        <Button
          testID="mq-join"
          icon="volume"
          label={joining ? t('mq.joining') : t('mq.join')}
          disabled={joining}
          onPress={() => {
            setJoining(true);
            setJoinFailed(false);
            void succeeded(() => engine.musicQueues.join(g.host)).then((ok) => {
              if (ok) return;
              setJoining(false);
              setJoinFailed(true);
            });
          }}
        />
      ) : (
        <>
          {(g.app || g.pl) && <PinnedRow app={g.app} pin={g.pl ?? null} testID="mq-guest-pin" />}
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
                <Button testID="mq-match-now" compact kind="secondary" icon="volume" label={t('mq.matchNow')} onPress={() => engine.musicQueues.matchHostNow(g.host)} />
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

const appLabel = (id: ProviderId | undefined): string => PROVIDERS.find((p) => p.id === id)?.label ?? '';

function Art({ uri }: { uri?: string | null }) {
  const th = useTheme();
  return uri ? <Image source={{ uri }} style={styles.art} accessibilityIgnoresInvertColors /> : <View style={[styles.art, { backgroundColor: th.border }]} />;
}

/** D141: the active music app and pinned playlist (art, title, song count), as the crew sees it. */
function PinnedRow({ app, pin, testID, trailing }: { app?: ProviderId; pin: PinnedPlaylist | null; testID?: string; trailing?: ReactNode }) {
  const label = appLabel(pin?.app ?? app);
  return (
    <ListItem
      testID={testID}
      leading={<Art uri={pin?.art} />}
      title={pin?.title ?? label}
      subtitle={[pin ? label : '', pin?.count ? t('mq.tracks', { n: pin.count }) : ''].filter(Boolean).join(' · ') || undefined}
      trailing={trailing}
    />
  );
}

/** One row of a playlist list (Android media browser, iOS Music library, Spotify account). */
interface ListRow {
  key: string;
  title: string;
  subtitle?: string;
  art?: string | null;
  pin: () => void;
}

/**
 * D141 / D148 / D149: the player picks its music app, opens it from here (no login, no key), lists its playlists
 * (Android media browser, iOS Music library) or pastes a playlist link (any app), pins one, and
 * starts it with one tap. The crew sees app + pinned playlist; the line under it says how it comes back after crew songs.
 */
function PlayerCard({ onAccess }: { onAccess?: (ok: boolean) => void }) {
  const th = useTheme();
  const pin = useMusic((s) => s.pin);
  const hostApp = useMusic((s) => s.host?.app);
  const [apps, setApps] = useState(() => platform.media.installed());
  useEffect(() => platform.media.onAppsChange?.(setApps), []);
  const [pref, setPref] = useState(() => platform.media.preferred());
  const [lists, setLists] = useState<ListRow[] | null>(null);
  const [filter, setFilter] = useState('');
  const [link, setLink] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const am = platform.media.appleMusic;
  const [amAuth, setAmAuth] = useState(() => am?.auth() ?? 'denied');
  useEffect(() => {
    if (platform.os !== 'ios' || !am) return;
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      const next = am.auth();
      setAmAuth(next);
      if (next === 'granted') onAccess?.(true);
    });
    return () => sub.remove();
  }, [am, onAccess]);
  const app = engine.musicQueues.playerApp();
  const canList = platform.os === 'android' || (platform.os === 'ios' && !!am && amAuth === 'granted' && app === 'apple');

  const cycleApp = () => {
    const order = [null, ...apps.map((a) => a.pkg)];
    const next = order[(order.indexOf(pref) + 1) % order.length] ?? null;
    setPref(next);
    setLists(null);
    engine.musicQueues.setPlayerApp(next);
  };
  const close = () => {
    setLists(null);
    setFilter('');
  };
  const loadLists = async () => {
    if (platform.os === 'ios' && am && app === 'apple') {
      const curAuth = am.auth();
      setAmAuth(curAuth);
      if (curAuth !== 'granted') {
        onAccess?.(false);
        return;
      }
    }
    setBusy(true);
    setErr('');
    const l = await engine.musicQueues.playlists().catch(() => null);
    setBusy(false);
    if (!l) return setErr(t('err.title'));
    setLists(
      l.map((i: MediaBrowseItem) => ({
        key: i.id,
        title: i.title,
        subtitle: i.subtitle ?? (i.count ? t('mq.tracks', { n: i.count }) : undefined),
        art: i.art,
        pin: () => engine.musicQueues.pinBrowsed(i),
      })),
    );
  };
  // Pins on paste (the text jumps by more than one character) or on submit, never on a half-typed link.
  const pinLink = async (text: string, submit = false) => {
    const pasted = text.length - link.length > 1;
    setLink(text);
    setErr('');
    if (busy || (!pasted && !submit) || !/https:\/\//i.test(text)) return;
    if (!parsePlaylistLink(text)) {
      setErr(t('mq.pinBad'));
      return;
    }
    setBusy(true);
    const ok = await succeeded(() => engine.musicQueues.pinLink(text, ''));
    setBusy(false);
    if (ok) setLink('');
    else setErr(t('mq.pinBad'));
  };
  const q = filter.trim().toLowerCase();
  const shown = (lists ?? []).filter((i) => !q || i.title.toLowerCase().includes(q));
  const missing = !!pref && !apps.some((a) => a.pkg === pref);
  const flow = pin ? engine.musicQueues.pinFlow() : null;

  return (
    <Card style={{ gap: 8 }}>
      <ListItem
        testID="mq-app"
        title={t('mq.playerApp')}
        subtitle={apps.find((a) => a.pkg === pref)?.label ?? (pref ? appLabel(app) : t('mq.appAuto'))}
        onPress={apps.length > 0 ? cycleApp : undefined}
      />
      {missing && <Text style={[type.small, { color: th.danger }]}>{t('mq.notInstalled', { app: appLabel(app) })}</Text>}
      {platform.os === 'ios' && app !== 'apple' && (
        <Text style={[type.caption, { color: th.textSoft }]}>{t('music.iosThirdParty')}</Text>
      )}
      {platform.os === 'ios' && am && app === 'apple' && amAuth !== 'granted' && (
        <View style={{ gap: 6 }}>
          {amAuth === 'denied' && <Text style={[type.small, { color: th.textSoft }]}>{t('mq.amDenied')}</Text>}
          <Button
            testID="mq-am-allow"
            compact
            kind="secondary"
            label={amAuth === 'denied' ? t('onb.openSettings') : t('mq.amAllow')}
            onPress={() => {
              if (amAuth === 'denied') {
                void Linking.openSettings().catch(() => undefined);
                return;
              }
              void am.requestAuth().then((st) => {
                setAmAuth(st);
                if (st === 'granted') onAccess?.(true);
              });
            }}
          />
        </View>
      )}
      {pin ? (
        <>
          <PinnedRow
            app={hostApp}
            pin={pin}
            testID="mq-pin"
            trailing={<IconButton testID="mq-unpin" icon="close" label={t('mq.unpin')} onPress={() => engine.musicQueues.pin(null)} />}
          />
          {flow && <Text style={[type.small, { color: th.textSoft }]}>{t(`mq.flow.${flow}`)}</Text>}
        </>
      ) : null}
      <View style={styles.row}>
        {app !== 'other' && <Button testID="mq-open-player" compact kind="secondary" label={t('mq.openIn', { app: appLabel(app) })} onPress={() => void engine.musicQueues.openPlayer().then((ok) => setErr(ok ? '' : t('mq.notInstalled', { app: appLabel(app) })))} />}
        {pin && (
          <Button
            testID="mq-play-pin"
            compact
            icon="volume"
            label={t('mq.playPinned')}
            onPress={() => {
              if (!engine.musicQueues.playPinned()) setErr(t('mq.notInstalled', { app: appLabel(app) }));
            }}
          />
        )}
        {canList && <Button testID="mq-lists" compact kind="secondary" label={t('mq.playlists')} loading={busy && lists === null} onPress={() => void loadLists()} />}
      </View>
      {lists && lists.length > 0 && (
        <>
          <Field testID="mq-lists-filter" label={t('mq.filter')} value={filter} onChangeText={setFilter} onClear={() => setFilter('')} autoCorrect={false} />
          {shown.slice(0, MUSIC.playlistsMax).map((i, n) => (
            <ListItem
              key={i.key}
              testID={`mq-list-${n}`}
              leading={<Art uri={i.art} />}
              title={i.title}
              subtitle={i.subtitle}
              onPress={() => {
                i.pin();
                close();
              }}
              trailing={<Text style={[type.small, { color: th.accent }]}>{t('mq.pin')}</Text>}
            />
          ))}
        </>
      )}
      {lists && lists.length === 0 && !err && <Text style={[type.small, { color: th.textSoft }]}>{t('mq.noHits')}</Text>}
      <Field testID="mq-pin-link" label={t('mq.pinLink')} value={link} onChangeText={(x) => void pinLink(x)} onSubmitEditing={() => void pinLink(link, true)} onClear={() => (setLink(''), setErr(''))} autoCorrect={false} autoCapitalize="none" />
      {!!err && <Text style={[type.small, { color: th.danger }]}>{err}</Text>}
    </Card>
  );
}

/** D148: how the player's app was reached for this song: a small glyph with a spoken label. */
const TIER_GLYPH: Record<Tier | 'ahead', string> = { id: '●', native: '♪', session: '○', open: '↗', ahead: '⇥' };

function TierGlyph({ tier, testID }: { tier: Tier | 'ahead'; testID?: string }) {
  const th = useTheme();
  return (
    <Text testID={testID} accessibilityLabel={t(`mq.tier.${tier}`)} style={[type.small, font('medium'), { color: th.textSoft, minWidth: 16, textAlign: 'center' }]}>
      {TIER_GLYPH[tier]}
    </Text>
  );
}

function SongRow({ song, by, tier, testID }: { song: { title: string; artist: string; ref?: TrackRef }; by: string; tier?: Tier; testID?: string }) {
  return (
    <ListItem
      testID={testID}
      leading={<Art uri={song.ref?.art} />}
      title={song.title}
      subtitle={[song.artist, by].filter(Boolean).join(' · ')}
      trailing={tier ? <TierGlyph tier={tier} testID={testID ? `${testID}-tier` : undefined} /> : undefined}
    />
  );
}

function UpNext({
  list,
  name,
  canRemove,
  onRemove,
  ahead,
  tiers,
}: {
  list: WireSong[];
  name: (id: string) => string;
  canRemove: (s: WireSong) => boolean;
  onRemove: (id: string) => void;
  ahead?: string | null;
  tiers?: Record<string, Tier>;
}) {
  if (list.length === 0) return null;
  return (
    <>
      <SectionLabel>{t('mq.upNext')}</SectionLabel>
      <Card style={{ paddingVertical: 4 }}>
        {list.map((s, i) => (
          <ListItem
            key={s.id}
            testID={`mq-up-${i}`}
            leading={<Art uri={s.ref?.art} />}
            title={s.title}
            subtitle={[s.artist, name(s.by)].filter(Boolean).join(' · ')}
            trailing={
              s.id === ahead ? (
                <TierGlyph tier="ahead" testID={`mq-up-${i}-ahead`} />
              ) : canRemove(s) ? (
                <IconButton testID={`mq-remove-${i}`} icon="trash" label={t('mq.remove')} onPress={() => onRemove(s.id)} />
              ) : tiers?.[s.id] ? (
                <TierGlyph tier={tiers[s.id]!} />
              ) : undefined
            }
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
          : e === 'dup'
            ? t('mq.errDup')
            : t('mq.notSent');

const searchErrText = (e: SearchErr): string => (e === 'busy' ? t('mq.searchBusy') : e === 'offline' ? t('mq.searchOffline') : t('mq.searchFail'));

const mmss = (ms?: number): string => {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Song field: keyless catalog search as you type (iTunes, no app or account), or a pasted song link from any service
 * (its ids ride along; title and art come from the service's public endpoint where it has one) + artist.
 */
function SongForm({ onAdd, mine, testID }: { onAdd: (s: { title: string; artist: string; url: string | null; ref?: TrackRef }) => Promise<FormError | null>; mine: number; testID: string }) {
  const th = useTheme();
  const [song, setSong] = useState('');
  const [artist, setArtist] = useState('');
  const [url, setUrl] = useState<string | null>(null);
  /** D148: ids (and art) from a pasted song link, merged into whatever the guest picks. */
  const [linked, setLinked] = useState<TrackRef | null>(null);
  const [resolving, setResolving] = useState(false);
  const [err, setErr] = useState<FormError | null>(null);
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState<CatalogHit[] | null>(null);
  const [searchErr, setSearchErr] = useState<SearchErr | null>(null);
  const [limit, setLimit] = useState<number>(MUSIC.searchLimit);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const reset = () => {
    seq.current++;
    if (timer.current) clearTimeout(timer.current);
    setSong('');
    setArtist('');
    setUrl(null);
    setLinked(null);
    setHits(null);
    setErr(null);
    setSearchErr(null);
    setLimit(MUSIC.searchLimit);
  };

  const search = (term: string, n: number, delay: number = MUSIC.searchDebounceMs) => {
    if (timer.current) clearTimeout(timer.current);
    if (term.trim().length < 2) {
      seq.current++;
      setHits(null);
      setSearchErr(null);
      return;
    }
    const my = ++seq.current;
    timer.current = setTimeout(() => {
      void searchCatalog(term, n).then((r) => {
        if (my !== seq.current) return;
        setSearchErr(r.err);
        setHits(r.hits);
      });
    }, delay);
  };

  const pick = async (h: CatalogHit) => {
    if (mine >= MUSIC.maxPerUser) {
      setErr('userFull');
      return;
    }
    seq.current++;
    setBusy(true);
    const e = await onAdd({ title: h.title, artist: h.artist, url, ref: mergeRefs(h.ref, linked ?? undefined) });
    setBusy(false);
    if (e) {
      setErr(e);
      return;
    }
    reset();
  };

  const onLink = async (text: string) => {
    const my = ++seq.current;
    setResolving(true);
    setHits(null);
    const r = await resolveSongLink(text);
    if (my !== seq.current) return;
    setResolving(false);
    if (r === 'notSong' || r === 'offline') {
      // Not a song link we can read (or offline): keep the link, the guest types the title.
      const p = parseSongInput(text);
      setUrl(p.url);
      setSong(p.title);
      if (p.artist) setArtist(p.artist);
      if (r === 'offline') setSearchErr('offline');
      if (!p.resolved) setErr('needTitle');
      return;
    }
    setUrl(r.url);
    setLinked(r.ref);
    setSong(r.title);
    setArtist(r.artist);
    if (!r.title) setErr('needTitle');
    // A title without an artist (Spotify gives only the title): show catalog matches so the guest taps the right one.
    else if (!r.artist) search(r.title, MUSIC.searchLimit, 0);
  };

  const onSong = (text: string) => {
    setErr(null);
    if (parseSongLink(text) || /\bhttps?:\/\//i.test(text)) {
      void onLink(text);
      return;
    }
    setSong(text);
    setLimit(MUSIC.searchLimit);
    if (!url) search(`${text} ${artist}`, MUSIC.searchLimit);
  };

  const more = () => {
    const n = Math.min(MUSIC.searchMax, limit + MUSIC.searchLimit);
    setLimit(n);
    search(`${song} ${url ? '' : artist}`, n, 0);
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
    const e = await onAdd({ title, artist: art, url, ...(linked ? { ref: linked } : {}) });
    setBusy(false);
    if (e) {
      setErr(e);
      return;
    }
    reset();
  };

  return (
    <Card style={{ gap: 8 }}>
      <Field testID={`${testID}-song`} label={t('mq.search')} value={song} onChangeText={onSong} onClear={reset} autoCorrect={false} returnKeyType="next" />
      {url && <Badge tone="neutral" label={url.replace(/^https?:\/\//, '').slice(0, 40)} />}
      {resolving && <Text style={[type.small, { color: th.textSoft }]}>{t('mq.reading')}</Text>}
      {url && linked?.art && song && artist && (
        <ListItem testID={`${testID}-linked`} leading={<Art uri={linked.art} />} title={song} subtitle={artist} />
      )}
      {hits &&
        hits.length > 0 &&
        hits.map((h, i) => (
          <ListItem
            key={`${h.ref.ids?.am ?? i}`}
            testID={`${testID}-hit-${i}`}
            leading={<Art uri={h.ref.art} />}
            title={h.title}
            subtitle={[h.artist, h.ref.album, mmss(h.ref.dur)].filter(Boolean).join(' · ')}
            onPress={() => void pick(h)}
          />
        ))}
      {hits && hits.length >= limit && limit < MUSIC.searchMax && <Button testID={`${testID}-more`} compact kind="ghost" label={t('mq.more')} onPress={more} />}
      {hits && hits.length === 0 && <Text style={[type.small, { color: th.textSoft }]}>{searchErr ? searchErrText(searchErr) : t('mq.noHits')}</Text>}
      {!hits && searchErr && <Text style={[type.small, { color: th.textSoft }]}>{searchErrText(searchErr)}</Text>}
      <Field
        testID={`${testID}-artist`}
        label={t('mq.artist')}
        value={artist}
        onChangeText={(a) => {
          setArtist(a);
          if (!url && song.trim()) search(`${song} ${a}`, MUSIC.searchLimit);
        }}
        autoCorrect={false}
        returnKeyType="send"
        onSubmitEditing={() => void submit()}
      />
      {err && <Text style={[type.small, font('medium'), { color: th.danger }]}>{errorText(err)}</Text>}
      <Button testID={`${testID}-add`} compact icon="plus" label={t('mq.add')} loading={busy} disabled={resolving} onPress={() => void submit()} />
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  art: { width: 44, height: 44, borderRadius: 6 },
});
