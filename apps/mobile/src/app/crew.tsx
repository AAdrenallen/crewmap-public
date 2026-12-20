import { useEffect, useRef, useState } from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import { t } from '@crewmap/shared/i18n';
import { extractInviteLink, toShareLink } from '@crewmap/shared/links';
import type { AvatarConfig } from '@crewmap/shared/avatar';
import { engine } from '../core/engine';
import { useApp } from '../core/store';
import { ALL_FRIENDS_CREW_ID, isAllFriendsCrew, JOIN_CODE_TTL_MS, JOIN_CODE_TTL_OPTIONS_MS } from '@crewmap/p2p';
import { Badge, BatteryIcon, Button, Card, Chip, EmptyState, Field, KeyboardScroll, ListItem, PresenceDot, presenceState, ScreenHeader, SectionLabel, Segmented, Toast } from '../ui/kit';
import { pageX, useLayoutMode } from '../ui/layout';
import { ListRow } from '../ui/screens-common/Layout';
import { ConfirmSheet } from '../ui/ConfirmSheet';
import { JoinCodeCard, JoinCodeField } from '../ui/JoinCode';
import { CheckInOptIn, useCheckInChoice } from '../ui/safety/CheckInOptIn';
import { SosButton } from '../ui/safety/SosButton';
import { inviteErrorMessage } from '../core/inviteErrors';
import { AvatarStill } from '../ui/map/Sprites';
import { useNow } from '../ui/friend/useNow';
import { SeenCue } from '../ui/crew/SeenCue';
import { CrewPingSummary } from '../ui/CrewPingSummary';
import { Skeleton } from '../ui/screens-common/Skeleton';
import { type, useTheme } from '../ui/theme';
import { InviterBadge } from '../ui/InviterBadge';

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

export default function Crew() {
  const router = useRouter();
  const params = useLocalSearchParams<{ add?: string }>();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const lay = useLayoutMode();
  const crews = useApp((s) => s.crews);
  const focus = useApp((s) => s.circle);
  const friends = useApp((s) => s.allFriends);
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
  const [invite, setInvite] = useState<{ crewId: string; name: string; link: string } | null>(null);
  const [addOpen, setAddOpen] = useState(params.add === '1');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const [codes, setCodes] = useState<{ code: string; expiresAt: number; crewId: string; crewName: string }[]>([]);
  const [codeTtlMs, setCodeTtlMs] = useState<number>(JOIN_CODE_TTL_MS);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [pinging, setPinging] = useState(false);
  const [pinged, setPinged] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; message?: string; label: string; run: () => void } | null>(null);
  const [edit, setEdit] = useState<'new' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [undo, setUndo] = useState<{ id: string; prev: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const isAdmin = circle?.isAdmin ?? false;
  const members = isAllFriends ? friendList : friendList.filter((f) => !!circle && f.crews.includes(circle.id));
  const mountedRef = useRef(true);
  const selIdRef = useRef<string | null>(circle?.id ?? null);
  selIdRef.current = circle?.id ?? null;
  const pingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (params.add === '1') setAddOpen(true);
  }, [params.add]);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 5_000);
    return () => clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pingTimerRef.current) clearTimeout(pingTimerRef.current);
    };
  }, []);
  const selectionKey = isAllFriends ? ALL_FRIENDS_CREW_ID : (circle?.id ?? null);
  const prevSelKeyRef = useRef<string | null>(selectionKey);
  const codeLoadSeqRef = useRef(0);
  useEffect(() => {
    const prev = prevSelKeyRef.current;
    prevSelKeyRef.current = selectionKey;
    // Clear stale QR/codes when switching between real selections (preserve freshly generated invite on 0→1 auto-create).
    if (prev !== null && prev !== selectionKey) {
      setInvite(null);
      setCodes([]);
    }
    setCodeError(null);
    let live = true;
    const seq = ++codeLoadSeqRef.current;
    const mgr = circle ? engine.crews.manager(circle.id) : null;
    if (mgr && circle) {
      const cid = circle.id;
      const cname = circle.name;
      void mgr
        .activeCodes()
        .then((list) => {
          if (!live || seq !== codeLoadSeqRef.current) return;
          setCodes((cur) => {
            const byCode = new Map(cur.filter((c) => c.crewId === cid && c.expiresAt > Date.now()).map((c) => [c.code, c]));
            for (const c of list) byCode.set(c.code, { ...c, crewId: cid, crewName: cname });
            return [...byCode.values()];
          });
        })
        .catch(() => {
          if (live && seq === codeLoadSeqRef.current) setCodes([]);
        });
    } else if (!addOpen) {
      setCodes([]);
    }
    return () => {
      live = false;
    };
  }, [selectionKey, circle?.memberIds.length, addOpen]);
  useEffect(() => {
    if (!undo) return;
    const id = setTimeout(() => setUndo(null), 6_000);
    return () => clearTimeout(id);
  }, [undo]);

  const makeInvite = async () => {
    setBusy(true);
    try {
      if (circle?.canInvite) {
        const { link } = await engine.crews.manager(circle.id)!.invite();
        if (mountedRef.current) setInvite({ crewId: circle.id, name: circle.name, link });
      } else {
        const created = await engine.crews.addFriendInvite('Friends', { checkIn: useCheckInChoice.getState().on });
        if (mountedRef.current) setInvite(created);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const makeAddFriendInvite = async () => {
    setBusy(true);
    setCodeError(null);
    try {
      const created = await engine.crews.addFriendInvite('Friends', { checkIn: useCheckInChoice.getState().on });
      if (mountedRef.current) setInvite(created);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const makeAddFriendCode = async () => {
    setBusy(true);
    setCodeError(null);
    try {
      const created = await engine.crews.addFriendCode('Friends', codeTtlMs, { checkIn: useCheckInChoice.getState().on });
      codeLoadSeqRef.current++;
      if (mountedRef.current) {
        setCodes((cur) => [...cur.filter((c) => c.expiresAt > Date.now() && c.code !== created.code), { code: created.code, expiresAt: created.expiresAt, crewId: created.crewId, crewName: created.name }]);
      }
    } catch (e) {
      if (mountedRef.current) setCodeError(inviteErrorMessage(e));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const makeCode = async () => {
    const targetId = invite?.crewId ?? circle?.id;
    const targetName = invite?.name ?? circle?.name ?? '';
    if (!targetId) {
      await makeAddFriendCode();
      return;
    }
    setBusy(true);
    setCodeError(null);
    try {
      const created = await engine.crews.manager(targetId)!.codeInvite(codeTtlMs);
      codeLoadSeqRef.current++;
      if (mountedRef.current) {
        setCodes((cur) => [...cur.filter((c) => c.expiresAt > Date.now() && c.code !== created.code), { ...created, crewId: targetId, crewName: targetName }]);
      }
    } catch (e) {
      if (mountedRef.current) setCodeError(inviteErrorMessage(e));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const expireCode = async (c: string, codeCrewId?: string) => {
    const targetId = codeCrewId ?? circle?.id ?? invite?.crewId;
    if (!targetId) return;
    await engine.crews.manager(targetId)?.revokeCode(c).catch(() => undefined);
    if (mountedRef.current) {
      setCodes((cur) => cur.filter((x) => x.code !== c));
    }
  };

  const pingCrew = async () => {
    if (pinging) return;
    setPinging(true);
    try {
      // D139: alert every crewmate (and refresh data); the summary below shows who it reached.
      if (circle) await engine.crewPings.ping(circle.id);
      else await engine.crews.pingCrew();
      if (!mountedRef.current) return;
      setPinged(true);
      if (pingTimerRef.current) clearTimeout(pingTimerRef.current);
      pingTimerRef.current = setTimeout(() => {
        pingTimerRef.current = null;
        if (mountedRef.current) setPinged(false);
      }, 3_000);
    } finally {
      if (mountedRef.current) setPinging(false);
    }
  };

  const submitName = async () => {
    const n = name.trim();
    if (!n || !me) return;
    setBusy(true);
    try {
      if (edit === 'new') setSel(await engine.crews.create(n, me.name, { checkIn: useCheckInChoice.getState().on }));
      else if (circle) {
        const prev = circle.name;
        await engine.crews.rename(circle.id, n);
        if (prev !== n) setUndo({ id: circle.id, prev, name: n });
      }
      setEdit(null);
      setName('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: th.bg }}>
    <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 12, paddingBottom: insets.bottom + 30 }}>
      <ScreenHeader
        title={isAllFriends ? t('crew.allFriends') : (circle?.name ?? t('circle.title'))}
        right={<SosButton />}
      />
      <View style={styles.chips}>
        {hasFriends && (
          <Chip
            testID="crew-all-friends"
            label={`${t('crew.allFriends')} · ${friendList.length}`}
            active={isAllFriends}
            onPress={() => setSel(ALL_FRIENDS_CREW_ID)}
          />
        )}
        {crews.map((c) => (
          <Chip key={c.id} testID={'crew-' + c.name} label={`${c.name} · ${c.memberIds.length}`} active={!isAllFriends && c.id === circle?.id} onPress={() => setSel(c.id)} />
        ))}
        <Chip testID="crew-new" icon="plus" label={t('crew.new')} active={edit === 'new'} onPress={() => setEdit(edit === 'new' ? null : 'new')} />
      </View>
      <Button
        testID="add-friend"
        icon="plus"
        kind={addOpen ? 'primary' : 'secondary'}
        label={t('crew.addFriend')}
        onPress={() => setAddOpen((o) => !o)}
      />
      {addOpen && (
        <Card style={{ gap: 12 }}>
          <View style={styles.inviteRow}>
            <View style={{ flex: 1 }}>
              <Button testID="add-friend-link" icon="share" loading={busy} label={t('circle.invite')} onPress={() => void makeAddFriendInvite()} />
            </View>
            <Button testID="add-friend-code" kind="secondary" icon="lock" loading={busy} label={t('code.button')} onPress={() => void makeAddFriendCode()} />
          </View>
          <View style={{ gap: 6 }}>
            <Text style={[type.caption, { color: th.textSoft }]}>{t('code.expiry')}</Text>
            <Segmented
              testIDPrefix="add-ttl-"
              value={String(codeTtlMs)}
              onChange={(v) => setCodeTtlMs(Number(v))}
              options={[
                { key: String(JOIN_CODE_TTL_OPTIONS_MS[0]), label: t('code.ttl10m') },
                { key: String(JOIN_CODE_TTL_OPTIONS_MS[1]), label: t('code.ttl1h') },
                { key: String(JOIN_CODE_TTL_OPTIONS_MS[2]), label: t('code.ttl24h') },
                { key: String(JOIN_CODE_TTL_OPTIONS_MS[3]), label: t('code.ttl7d') },
              ]}
            />
          </View>
          {codeError && <Text style={[type.caption, { color: th.danger }]}>{codeError}</Text>}
        </Card>
      )}
      {edit && (
        <Card style={{ gap: 12 }}>
          <Field testID="crew-name" label={edit === 'new' ? t('onb.crewName') : t('crew.rename')} value={name} onChangeText={setName} autoFocus />
          {edit === 'new' && <CheckInOptIn />}
          <Button testID="crew-name-save" loading={busy} disabled={!name.trim()} label={edit === 'new' ? t('crew.create') : t('common.save')} onPress={() => void submitName()} />
        </Card>
      )}
      <View style={styles.inviteRow}>
        <View style={{ flex: 1 }}>
          <SectionLabel>{`${t('crew.members')} · ${t('crew.membersN', { n: members.length + (me ? 1 : 0) })}`}</SectionLabel>
        </View>
        {members.length > 0 && (
          <Button testID="crew-ping" compact kind="secondary" loading={pinging} label={pinged ? t('crew.pinged') : t('crew.ping')} onPress={() => void pingCrew()} />
        )}
      </View>
      {circle && <CrewPingSummary crewId={circle.id} now={now} />}
      <Card style={{ paddingVertical: 4 }}>
        {me && (
          <ListItem
            title={me.name}
            subtitle={t('circle.you')}
            leading={<Avatar avatar={me.avatar} state={null} />}
            testID="member-me"
            onPress={() => router.push('/avatar')}
            trailing={circle?.ownerId === me.deviceId ? <Badge tone="sun" label={t('circle.owner')} /> : undefined}
          />
        )}
        {!ready && members.length === 0 && (
          <View style={{ gap: 12, padding: 12 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
          </View>
        )}
        {ready && members.length === 0 && <EmptyState icon="crew" title={t('circle.empty')} />}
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
                  {p && p.bat !== null && !f.paused && (
                    <View style={styles.bat}>
                      <BatteryIcon pct={p.bat} charging={p.chg} size={12} color={th.textSoft} />
                      <Text style={[type.caption, { color: th.textSoft }]}>{t('map.battery', { pct: p.bat })}</Text>
                    </View>
                  )}
                  {f.isOwner && !isAllFriends && <Badge tone="sun" label={t('circle.owner')} />}
                  {circle && <InviterBadge crew={circle.id} id={f.profile.deviceId} />}
                  {isAllFriends && f.crews.length > 1 && <Badge label={t('crew.inCrews', { n: f.crews.length })} />}
                  {isAllFriends && engine.crews.canRemoveFriend(f.profile.deviceId) && (
                    <Chip
                      testID={`remove-${f.profile.name}`}
                      label={t('circle.remove')}
                      onPress={() =>
                        setConfirm({
                          title: f.profile.name,
                          message: t('crew.removeFriendConfirm', { name: f.profile.name }),
                          label: t('circle.remove'),
                          run: () =>
                            void engine.crews.removeFriend(f.profile.deviceId).then((res) => {
                              if (mountedRef.current && res.blocked > 0 && res.removedFrom > 0) {
                                setNotice(t('crew.removeFriendPartial', { n: res.removedFrom }));
                              }
                            }),
                        })
                      }
                    />
                  )}
                  {!isAllFriends && isAdmin && !f.isOwner && (
                    <Chip
                      testID={`remove-${f.profile.name}`}
                      label={t('circle.remove')}
                      onPress={() =>
                        setConfirm({ title: f.profile.name, label: t('circle.remove'), run: () => void engine.crews.manager(circle!.id)?.remove(f.profile.deviceId) })
                      }
                    />
                  )}
                </View>
              }
            />
          );
        })}
      </Card>
      {(invite || (circle?.canInvite ?? false)) && (
        <>
          {invite ? (
            <Card style={{ alignItems: 'center', gap: 16, paddingVertical: 24 }}>
              <View style={styles.qr} testID="invite-qr">
                {/* https form: a system camera without the app lands on the install page; the in-app scanner reads both. */}
                <QRCode value={toShareLink(invite.link)} size={220} color="#0B0F1A" backgroundColor="#FFFFFF" />
              </View>
              <View style={styles.inviteRow}>
                <View style={{ flex: 1 }}>
                  <Button testID="invite-share" icon="share" label={t('circle.share')} onPress={() => void Share.share({ message: t('circle.shareMessage', { name: invite.name, link: toShareLink(invite.link) }) })} />
                </View>
                {!addOpen && <Button testID="invite-code-create" kind="secondary" icon="lock" label={t('code.button')} loading={busy} onPress={() => void makeCode()} />}
              </View>
            </Card>
          ) : !addOpen ? (
            <View style={styles.inviteRow}>
              <View style={{ flex: 1 }}>
                <Button testID="invite-create" icon="plus" loading={busy} label={t('circle.invite')} onPress={() => void makeInvite()} />
              </View>
              <Button testID="invite-code-create" kind="secondary" icon="lock" label={t('code.button')} loading={busy} onPress={() => void makeCode()} />
            </View>
          ) : null}
          {!addOpen && (
            <View style={{ gap: 6 }}>
              <Text style={[type.caption, { color: th.textSoft }]}>{t('code.expiry')}</Text>
              <Segmented
                testIDPrefix="code-ttl-"
                value={String(codeTtlMs)}
                onChange={(v) => setCodeTtlMs(Number(v))}
                options={[
                  { key: String(JOIN_CODE_TTL_OPTIONS_MS[0]), label: t('code.ttl10m') },
                  { key: String(JOIN_CODE_TTL_OPTIONS_MS[1]), label: t('code.ttl1h') },
                  { key: String(JOIN_CODE_TTL_OPTIONS_MS[2]), label: t('code.ttl24h') },
                  { key: String(JOIN_CODE_TTL_OPTIONS_MS[3]), label: t('code.ttl7d') },
                ]}
              />
            </View>
          )}
          {codes.map((c) => (
            <JoinCodeCard
              key={c.code}
              code={c.code}
              expiresAt={c.expiresAt}
              crewName={c.crewName}
              onExpired={() => setCodes((cur) => cur.filter((x) => x.code !== c.code))}
              onExpireNow={() => void expireCode(c.code, c.crewId)}
            />
          ))}
          {!addOpen && codeError && <Text style={[type.caption, { color: th.danger }]}>{codeError}</Text>}
        </>
      )}
      <Button kind="secondary" icon="qr" label={t('circle.scan')} onPress={() => router.push('/scan')} />
      <Button testID="invite-paste" kind="secondary" icon="link" label={t('circle.paste')} onPress={() => setPasteOpen((o) => !o)} />
      {pasteOpen && (
        <Field
          testID="invite-paste-field"
          label={t('circle.paste')}
          hideLabel
          placeholder="crewmap://join#…"
          icon="link"
          value={pasted}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(v) => {
            setPasted(v);
            const l = extractInviteLink(v);
            if (l) {
              setPasted('');
              setPasteOpen(false);
              router.push({ pathname: '/join', params: { link: l } });
            }
          }}
        />
      )}
      <Button testID="join-code-open" kind="secondary" icon="lock" label={t('code.join')} onPress={() => setCodeOpen((o) => !o)} />
      {codeOpen && (
        <JoinCodeField
          onLink={(l) => {
            setCodeOpen(false);
            router.push({ pathname: '/join', params: { link: l } });
          }}
        />
      )}
      {isAllFriends && (
        <Card style={{ paddingVertical: 0, overflow: 'hidden' }}>
          <ListRow
            testID="crew-sees-all-friends"
            icon="eye"
            last
            label={t('crew.allFriendsSees')}
            value={
              shareAllFriends?.location
                ? t(`share.${shareAllFriends.location}` as Parameters<typeof t>[0])
                : shareAllFriends
                  ? t('share.custom')
                  : t('share.followCrews')
            }
            onPress={() => router.push({ pathname: '/crew-sharing/[id]', params: { id: ALL_FRIENDS_CREW_ID } })}
          />
        </Card>
      )}
      {!isAllFriends && circle && (
        <Card style={{ paddingVertical: 0, overflow: 'hidden' }}>
          <ListRow testID="open-chat" icon="users" label={t('chat.crew')} value={chatUnread[`crew:${circle.id}`] ? String(chatUnread[`crew:${circle.id}`]) : undefined} onPress={() => router.push({ pathname: '/chat/[id]', params: { id: `crew:${circle.id}` } })} />
          <ListRow testID="crew-drive-along" icon="car" label={t('da.title')} onPress={() => router.push({ pathname: '/drive-along', params: { crew: circle.id } })} />
          {members.length > 0 && <ListRow testID="crew-meetup" icon="pin" label={t('meet.up')} onPress={() => router.push({ pathname: '/meetup', params: { crew: circle.id } })} />}
          {members.length > 0 && <ListRow testID="crew-regroup" icon="pin" label={t('rg.start')} onPress={() => void engine.regroups.begin(null, circle.id)} />}
          {members.length > 0 && <ListRow testID="crew-music" icon="volume" label={t('mq.title')} onPress={() => router.push({ pathname: '/music', params: { crew: circle.id } })} />}
          <ListRow testID="crew-sees" icon="eye" label={t('crew.sees')} onPress={() => router.push({ pathname: '/crew-sharing/[id]', params: { id: circle.id } })} />
          {circle.isOwner && <ListRow testID="crew-edit" icon="users" label={t('crew.edit')} onPress={() => router.push({ pathname: '/crew-edit/[id]', params: { id: circle.id } })} />}
          {isAdmin && <ListRow testID="crew-rename" icon="feather" label={t('crew.rename')} onPress={() => { setName(circle.name); setEdit('rename'); }} />}
          <ListRow
            testID="crew-leave"
            icon="trash"
            danger
            last
            label={t('crew.leave')}
            onPress={() =>
              setConfirm({ title: t('crew.leave'), message: t('crew.leaveConfirm', { name: circle.name }), label: t('crew.leave'), run: () => void engine.crews.leave(circle.id).then(() => setSel(null)) })
            }
          />
        </Card>
      )}
    </KeyboardScroll>
      <ConfirmSheet
        visible={!!confirm}
        title={confirm?.title ?? ''}
        message={confirm?.message}
        confirmLabel={confirm?.label ?? ''}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const c = confirm;
          setConfirm(null);
          c?.run();
        }}
      />
      {undo && (
        <Toast
          testID="crew-rename-undo"
          message={`${t('crew.renamed', { name: undo.name })} · ${t('common.undo')}`}
          style={{ position: 'absolute', left: lay.gutterL + 16, right: lay.gutterR + 16, bottom: insets.bottom + 20 }}
          onPress={() => {
            void engine.crews.rename(undo.id, undo.prev);
            setUndo(null);
          }}
        />
      )}
      {notice && !undo && (
        <Toast
          testID="crew-notice"
          message={notice}
          style={{ position: 'absolute', left: lay.gutterL + 16, right: lay.gutterR + 16, bottom: insets.bottom + 20 }}
          onPress={() => setNotice(null)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: { width: 48, height: 48, borderRadius: 24, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', right: -1, bottom: -1 },
  trail: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bat: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  qr: { backgroundColor: '#FFFFFF', padding: 16, borderRadius: 20 },
  inviteRow: { flexDirection: 'row', gap: 10, alignSelf: 'stretch' },
});
