import { useEffect, useMemo, useRef, useState } from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import QRCode from 'react-native-qrcode-svg';
import { JOIN_CODE_TTL_MS, JOIN_CODE_TTL_OPTIONS_MS } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { extractInviteLink, toShareLink } from '@crewmap/shared/links';
import { engine } from '../core/engine';
import { inviteErrorMessage } from '../core/inviteErrors';
import { useApp } from '../core/store';
import { JoinCodeCard, JoinCodeField } from '../ui/JoinCode';
import { Button, Card, Field, Segmented } from '../ui/kit';
import { useCheckInChoice } from '../ui/safety/CheckInOptIn';
import { Block, ChoiceRow, Fold, Group, ListRow, Page } from '../ui/screens-common/Layout';
import { space, type, useTheme } from '../ui/theme';

/** No crew to invite to yet: the first invite creates the Friends crew. */
const FRIEND = 'friend';
const TTL_LABEL = ['code.ttl10m', 'code.ttl1h', 'code.ttl24h', 'code.ttl7d'] as const;

interface Code {
  code: string;
  expiresAt: number;
  crewId: string;
  crewName: string;
}

/** Everything about getting people in (D152): invite by link, QR or code, or join someone else's crew. `?crew=` picks the crew. */
export default function Invite() {
  const router = useRouter();
  const th = useTheme();
  const params = useLocalSearchParams<{ crew?: string }>();
  const allCrews = useApp((s) => s.crews);
  const crews = useMemo(() => allCrews.filter((c) => c.canInvite), [allCrews]);
  const [picked, setPicked] = useState(params.crew);
  // Without a choice: the crew "Add friend" uses (engine.crews.ensureFriendCrew), shown by name so it is clear who will see the new person.
  const crew = crews.find((c) => c.id === picked) ?? crews.find((c) => c.name.toLowerCase() === 'friends') ?? crews[0] ?? null;
  const target = crew?.id ?? FRIEND;
  const [invite, setInvite] = useState<{ crewId: string; name: string; link: string } | null>(null);
  const [codes, setCodes] = useState<Code[]>([]);
  const [ttl, setTtl] = useState<number>(JOIN_CODE_TTL_MS);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pasted, setPasted] = useState('');
  const targetRef = useRef(target);
  targetRef.current = target;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A crew's still-valid codes; the QR and codes of the previous choice never linger under the new one (those of a crew
  // just created by the first invite stay).
  useEffect(() => {
    setInvite((cur) => (cur?.crewId === target ? cur : null));
    setCodes((cur) => cur.filter((c) => c.crewId === target));
    setError(null);
    const name = crew?.name ?? '';
    if (target === FRIEND) return;
    let live = true;
    void engine.crews
      .manager(target)
      ?.activeCodes()
      .then((list) => {
        // Keep a code made while this was loading.
        if (live) setCodes((cur) => [...list.filter((c) => !cur.some((x) => x.code === c.code)).map((c) => ({ ...c, crewId: target, crewName: name })), ...cur]);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [target]);

  /** Runs one action; its result is dropped when the choice changed or the screen closed meanwhile. */
  const run = async <T,>(make: () => Promise<T>, done: (r: T) => void) => {
    const at = target;
    // The first invite creates its crew, which moves the choice from "no crew" to that crew.
    const current = () => mounted.current && (targetRef.current === at || at === FRIEND);
    setBusy(true);
    setError(null);
    try {
      const r = await make();
      if (current()) done(r);
    } catch (e) {
      if (current()) setError(inviteErrorMessage(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const checkIn = () => ({ checkIn: useCheckInChoice.getState().on });
  const makeLink = () =>
    run(
      async () => (crew ? { crewId: crew.id, name: crew.name, link: (await engine.crews.manager(crew.id)!.invite()).link } : engine.crews.addFriendInvite('Friends', checkIn())),
      setInvite,
    );
  const makeCode = () =>
    run<Code>(
      async () => {
        if (crew) return { ...(await engine.crews.manager(crew.id)!.codeInvite(ttl)), crewId: crew.id, crewName: crew.name };
        const c = await engine.crews.addFriendCode('Friends', ttl, checkIn());
        return { code: c.code, expiresAt: c.expiresAt, crewId: c.crewId, crewName: c.name };
      },
      (c) => setCodes((cur) => [...cur.filter((x) => x.expiresAt > Date.now() && x.code !== c.code), c]),
    );
  const dropCode = (code: string) => setCodes((cur) => cur.filter((x) => x.code !== code));
  const expire = async (c: Code) => {
    await engine.crews.manager(c.crewId)?.revokeCode(c.code).catch(() => undefined);
    if (mounted.current) dropCode(c.code);
  };
  const join = (link: string) => router.push({ pathname: '/join', params: { link } });

  return (
    <Page title={t('circle.invite')}>
      <Group title={crews.length > 0 ? t('invite.to') : undefined}>
        {crews.length > 0 && (
          <Block>
            <Segmented testIDPrefix="invite-to-" value={target} onChange={setPicked} options={crews.map((c) => ({ key: c.id, label: c.name }))} />
          </Block>
        )}
        <Block>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Button testID={crew ? 'invite-create' : 'add-friend-link'} icon="qr" loading={busy} label={t('circle.invite')} onPress={() => void makeLink()} />
            </View>
            <Button testID={crew ? 'invite-code-create' : 'add-friend-code'} kind="secondary" icon="lock" loading={busy} label={t('code.button')} onPress={() => void makeCode()} />
          </View>
          {error && <Text style={[type.small, { color: th.danger }]}>{error}</Text>}
        </Block>
        <ChoiceRow label={t('code.expiry')} testIDPrefix="code-ttl-" value={String(ttl)} onChange={(v) => setTtl(Number(v))} options={TTL_LABEL.map((k, i) => ({ key: String(JOIN_CODE_TTL_OPTIONS_MS[i]), label: t(k) }))} />
      </Group>

      {invite && (
        <Card style={styles.card}>
          <View style={styles.qr} testID="invite-qr">
            {/* https form: a system camera without the app lands on the install page; the in-app scanner reads both. */}
            <QRCode value={toShareLink(invite.link)} size={220} color="#0B0F1A" backgroundColor="#FFFFFF" />
          </View>
          <Button testID="invite-share" icon="share" label={t('circle.share')} onPress={() => void Share.share({ message: t('circle.shareMessage', { name: invite.name, link: toShareLink(invite.link) }) })} />
        </Card>
      )}
      {codes.map((c) => (
        <JoinCodeCard key={c.code} code={c.code} expiresAt={c.expiresAt} crewName={c.crewName} onExpired={() => dropCode(c.code)} onExpireNow={() => void expire(c)} />
      ))}

      <Group title={t('invite.joinTitle')}>
        <ListRow testID="invite-scan" icon="qr" label={t('circle.scan')} onPress={() => router.push('/scan')} />
        <Fold testID="join-code-open" icon="lock" label={t('code.join')}>
          <Block>
            <JoinCodeField onLink={join} />
          </Block>
        </Fold>
        <Fold testID="invite-paste" icon="link" label={t('circle.paste')}>
          <Block>
            <Field
              testID="invite-paste-field"
              label={t('circle.paste')}
              hideLabel
              placeholder="crewmap://join#…"
              value={pasted}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(v) => {
                const l = extractInviteLink(v);
                setPasted(l ? '' : v);
                if (l) join(l);
              }}
            />
          </Block>
        </Fold>
      </Group>
    </Page>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: space(2.5) },
  card: { alignItems: 'center', gap: space(4), paddingVertical: space(6) },
  qr: { backgroundColor: '#FFFFFF', padding: space(4), borderRadius: 20 },
});
