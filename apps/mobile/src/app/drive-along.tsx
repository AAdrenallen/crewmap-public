import { useCoarseFix } from '../ui/useCoarseFix';
import { TipBanner } from '../ui/shell/TipBanner';
import { useCallback, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useBackClose } from '../ui/useBackClose';
import { CONVOY, convoyCrew, convoyLeader, driveAlongScreenState, groupRows, roughEtaMs, type GroupDest } from '@crewmap/shared/companions';
import { lang, t } from '@crewmap/shared/i18n';
import { formatClock, formatDistance, formatMinutes } from '@crewmap/shared/units';
import { engine } from '../core/engine';
import { useCompanionLive, useDriveAlong } from '../core/companions';
import { useApp } from '../core/store';
import { Button, Card, Icon, Row, ScreenHeader, SectionLabel, Segmented, Toggle } from '../ui/kit';
import { patchConvoyPrefs, useConvoyPrefs } from '../core/convoyPrefs';
import { useLayoutMode, pageX } from '../ui/layout';
import { font, radius, type, useTheme } from '../ui/theme';

type FlowStep = 'pick' | 'setup';

/**
 * Drive together (D33/D46): logical progression for starting/adding invites —
 * Step 1: Pick crewmates (tapping only toggles selection, never sends immediately) ->
 * Step 2: Drive settings & details (destination, convoy mode, regroup thresholds, share route) -> Send invites.
 * When a drive is already active, shows live member status/ETAs and host controls, with an "Add crewmates" flow.
 */
export default function DriveAlongScreen() {
  const router = useRouter();
  const th = useTheme();
  const lay = useLayoutMode();
  const p = useLocalSearchParams<{ crew?: string; name?: string; lat?: string; lng?: string; with?: string }>();
  const session = useDriveAlong((s) => s.session);
  const invites = useDriveAlong((s) => s.invites);
  const live = useCompanionLive((s) => s.live);
  const friends = useApp((s) => s.allFriends);
  const crews = useApp((s) => s.crews);
  const fix = useCoarseFix();
  const navEta = useApp((s) => s.nav?.progress?.eta ?? null);
  const navDest = useApp((s) => (s.nav?.active ? s.nav.destination : null));
  const meId = engine.me.deviceId;

  // Destination: explicit route param > active session dest > active navigation destination (convenient when already driving).
  const dest: GroupDest | null =
    p.lat && p.lng && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
      ? { name: p.name ?? '', lat: Number(p.lat), lng: Number(p.lng) }
      : (session?.dest ?? (navDest ? { name: navDest.name, lat: navDest.lat, lng: navDest.lng } : null));

  const [picked, setPicked] = useState<Record<string, true>>(() => {
    const ids = new Set<string>((p.with ?? '').split(',').filter(Boolean));
    const c = crews.find((x) => x.id === p.crew);
    if (c) for (const id of c.memberIds) ids.add(id);
    ids.delete(meId);
    for (const id of [...ids]) if (engine.companions.groupAvailability(id) !== 'ok') ids.delete(id);
    return Object.fromEntries([...ids].map((id) => [id, true as const]));
  });

  // If returning from Search with both crewmates and a destination already picked, land on Step 2 (setup); otherwise Step 1 (pick).
  const [step, setStep] = useState<FlowStep>(() => (Object.keys(picked).length > 0 && !!p.lat && !!p.lng ? 'setup' : 'pick'));
  const [addingMore, setAddingMore] = useState(false);
  const [sending, setSending] = useState(false);
  const [convoy, setConvoy] = useState(true);
  const [shareRoute, setShareRoute] = useState(true);
  const prefs = useConvoyPrefs();
  const routes = useDriveAlong((s) => s.routes);
  const leader = session ? convoyLeader(session) : null;
  const convoyCrewId = session ? convoyCrew(session, crews) : null;
  const canLead = !!session && (session.owner === meId || leader === meId);
  const pickedIds = Object.keys(picked);
  const ui = driveAlongScreenState(session, meId, pickedIds.length, !!dest, sending);
  const list = useMemo(() => Object.values(friends).sort((a, b) => a.profile.name.localeCompare(b.profile.name)), [friends]);

  const showWizard = ui.host && (!session || addingMore);

  const handleBack = useCallback(() => {
    if (showWizard && step === 'setup') {
      setStep('pick');
      return;
    }
    if (session && addingMore) {
      setAddingMore(false);
      setStep('pick');
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [showWizard, step, session, addingMore, router]);
  useBackClose(handleBack);

  const why = (id: string) => {
    const a = engine.companions.groupAvailability(id);
    return a === 'ok' ? undefined : a === 'old' ? t('da.old') : a === 'policy' ? t('gd.sharingOff') : t('da.stale');
  };
  const eligibleFriends = useMemo(
    () => list.filter((f) => f.profile.deviceId !== meId && session?.members[f.profile.deviceId]?.state !== 'joined' && session?.members[f.profile.deviceId]?.state !== 'invited'),
    [list, meId, session],
  );

  const chooseDest = () => router.push({ pathname: '/search', params: { with: pickedIds.join(',') } });

  const send = async () => {
    if (!dest || sending || pickedIds.length === 0) return;
    setSending(true);
    await engine.companions.startDriveAlong(pickedIds, p.crew ?? null, dest, convoy);
    if (!shareRoute) engine.companions.setShareRoute(false);
    setSending(false);
    setPicked({});
    setAddingMore(false);
    setStep('pick');
  };

  const rows = session?.dest
    ? groupRows(session, meId, fix ? { lat: fix.lat, lng: fix.lng, eta: navEta } : null, Object.fromEntries(Object.entries(live).map(([k, c]) => [k, { lat: c.lat, lng: c.lng, eta: c.eta }])), Date.now())
    : null;
  const statusText = (r: { status: string; etaAt: number | null; arrivedAt: number | null }) =>
    r.status === 'arrived' && r.arrivedAt ? `${t('gd.arrived')} ${formatClock(r.arrivedAt)}` : r.status === 'driving' ? (r.etaAt ? formatClock(r.etaAt) : t('da.joined')) : r.status === 'invited' ? t('da.invited') : r.status === 'declined' ? t('da.declined') : t('da.left');

  const pickedNames = pickedIds
    .map((id) => friends[id]?.profile.name)
    .filter(Boolean)
    .join(', ');

  return (
    <ScrollView style={{ flex: 1, backgroundColor: th.bg }} contentContainerStyle={[{ paddingVertical: 28, gap: 14 }, pageX(lay)]}>
      <ScreenHeader testID="da-back" title={t('gd.title')} onBack={handleBack} />
      <TipBanner screen="drive-along" />

      {invites.map((i) => (
        <Card key={i.from} style={{ gap: 10 }}>
          <Text style={[type.headline, { color: th.text }]}>{i.op.dest ? t('gd.invite', { name: i.op.ownerName, dest: i.op.dest.name }) : t('da.invite', { name: i.op.ownerName })}</Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Button testID="da-accept" compact label={t('gd.join')} onPress={() => void engine.companions.accept(i.from)} />
            <Button testID="da-ignore" compact kind="ghost" label={t('da.ignore')} onPress={() => engine.companions.ignore(i.from)} />
            <Button testID="da-decline" compact kind="secondary" label={t('da.decline')} onPress={() => void engine.companions.decline(i.from)} />
          </View>
        </Card>
      ))}

      {session && !addingMore && (
        <>
          <SectionLabel>{session.dest ? t('gd.drivingTo', { dest: session.dest.name }) : t('da.active')}</SectionLabel>
          <Card style={{ paddingVertical: 0 }}>
            {rows
              ? rows.map((r) => <Row key={r.id} label={r.id === meId ? t('gd.you') : r.name} value={statusText(r)} />)
              : Object.entries(session.members)
                  .filter(([id]) => id !== meId)
                  .map(([id, m]) => <Row key={id} label={m.name} value={t(`da.${m.state}`)} />)}
            {ui.shareRoute && <Toggle testID="da-share-route" label={t('da.shareRoute')} value={session.shareRoute} onChange={(v) => engine.companions.setShareRoute(v)} />}
          </Card>
          {ui.host && eligibleFriends.length > 0 && (
            <Button
              testID="da-add-more"
              kind="secondary"
              icon="plus"
              label={t('gd.addMore')}
              onPress={() => {
                setStep('pick');
                setAddingMore(true);
              }}
            />
          )}
          {!!session.dest && (ui.shareRoute || !!leader) && (
            <>
              <SectionLabel>{t('cv.title')}</SectionLabel>
              <Card style={{ paddingVertical: 0 }}>
                {ui.shareRoute && <Toggle testID="cv-toggle" label={t('cv.title')} value={!!leader} onChange={(v) => void engine.companions.setConvoy(v, leader ?? meId)} />}
                {!!leader &&
                  Object.entries(session.members)
                    .filter(([, m]) => m.state === 'joined')
                    .map(([id, m]) => (
                      <Row
                        key={id}
                        testID={`cv-member-${m.name}`}
                        label={id === meId ? t('gd.you') : m.name}
                        value={id === leader ? t('cv.leader') : canLead ? t('cv.makeLeader') : undefined}
                        onPress={id !== leader && canLead ? () => void engine.companions.setConvoy(true, id) : undefined}
                      />
                    ))}
              </Card>
              {!!leader && leader !== meId && !!routes[leader] && (
                <Button testID="cv-follow-screen" kind="secondary" icon="route" label={t('cv.follow', { name: session.members[leader]?.name ?? '' })} onPress={() => void engine.companions.followLeader()} />
              )}
              {!!leader && (
                <>
                  <SectionLabel>{t('cv.regroupAfter')}</SectionLabel>
                  <Segmented
                    testIDPrefix="cv-regroup-m-"
                    options={CONVOY.regroupMChoices.map((m) => ({ key: String(m), label: formatDistance(m, lang()) }))}
                    value={String(prefs.regroupM)}
                    onChange={(v) => void patchConvoyPrefs({ regroupM: Number(v) })}
                  />
                  <Segmented
                    testIDPrefix="cv-regroup-min-"
                    options={CONVOY.regroupMinChoices.map((m) => ({ key: String(m), label: t('cv.minN', { n: m }) }))}
                    value={String(prefs.regroupMin)}
                    onChange={(v) => void patchConvoyPrefs({ regroupMin: Number(v) })}
                  />
                  {!!convoyCrewId && (
                    <Card style={{ paddingVertical: 0 }}>
                      <Toggle
                        testID="cv-mute"
                        label={t('cv.mute')}
                        value={prefs.mutedCrews.includes(convoyCrewId)}
                        onChange={(v) => void patchConvoyPrefs({ mutedCrews: v ? [...prefs.mutedCrews.filter((c) => c !== convoyCrewId), convoyCrewId] : prefs.mutedCrews.filter((c) => c !== convoyCrewId) })}
                      />
                    </Card>
                  )}
                </>
              )}
            </>
          )}
          {ui.changeDest && (
            <Button testID="gd-change-dest" kind="secondary" icon="pin" label={t('gd.changeDest')} onPress={() => router.push('/search')} />
          )}
          {ui.leave && (
            <Button testID="gd-leave" kind="ghost" label={t('da.leave')} onPress={() => void engine.companions.leaveDriveAlong()} />
          )}
          {!!session.dest && <Button testID="cv-regroup" kind="secondary" icon="pin" label={t('rg.start')} onPress={() => void engine.regroups.begin({ name: session.dest!.name, lat: session.dest!.lat, lng: session.dest!.lng }, convoyCrewId)} />}
          <Button testID="da-stop" kind="danger" label={ui.stop === 'end' ? t('gd.end') : t('da.leave')} onPress={() => void engine.companions.stopDriveAlong()} />
        </>
      )}

      {showWizard && (
        <>
          {/* Clear 2-step indicator so selecting crewmates never feels like an accidental send */}
          <View style={styles.steps}>
            <View style={[styles.stepPill, { backgroundColor: step === 'pick' ? th.accent : th.cardAlt }]}>
              <Text style={[type.caption, font('bold'), { color: step === 'pick' ? th.onAccent : th.textSoft }]}>{t('gd.stepPick')}</Text>
            </View>
            <Icon name="chevronRight" size={16} color={th.textFaint} />
            <View style={[styles.stepPill, { backgroundColor: step === 'setup' ? th.accent : th.cardAlt }]}>
              <Text style={[type.caption, font('bold'), { color: step === 'setup' ? th.onAccent : th.textSoft }]}>{t('gd.stepSetup')}</Text>
            </View>
          </View>

          {step === 'pick' ? (
            <>
              <SectionLabel>{session ? t('gd.addMore') : t('da.friends')}</SectionLabel>
              <Card style={{ paddingVertical: 0 }}>
                {eligibleFriends.map((f) => {
                  const id = f.profile.deviceId;
                  const reason = why(id);
                  const pos = live[id] ?? f.presence;
                  const eta = dest && pos && Number.isFinite(pos.lat) ? formatMinutes(roughEtaMs(pos, dest) / 1000) : undefined;
                  const on = !!picked[id];
                  return reason ? (
                    <Row key={id} label={f.profile.name} value={reason} />
                  ) : (
                    <Row
                      key={id}
                      testID={`da-pick-${f.profile.name}`}
                      label={f.profile.name}
                      value={eta}
                      right={
                        <View style={[styles.checkCircle, { backgroundColor: on ? th.accent : 'transparent', borderColor: on ? th.accent : th.border }]}>
                          {on && <Icon name="check" size={14} color={th.onAccent} strokeWidth={3} />}
                        </View>
                      }
                      onPress={() =>
                        setPicked((cur) => {
                          const { [id]: _drop, ...rest } = cur;
                          return on ? rest : { ...rest, [id]: true };
                        })
                      }
                    />
                  );
                })}
              </Card>
              <Button
                testID="da-next"
                label={pickedIds.length > 0 ? `${t('gd.continue')} · ${t('gd.selectedN', { n: pickedIds.length })}` : t('gd.continue')}
                disabled={pickedIds.length === 0}
                onPress={() => setStep('setup')}
              />
            </>
          ) : (
            <>
              <SectionLabel>{t('da.friends')}</SectionLabel>
              <Card style={{ paddingVertical: 0 }}>
                <Row
                  testID="da-edit-crew"
                  label={pickedNames || t('gd.selectedN', { n: pickedIds.length })}
                  value={t('gd.editCrew')}
                  onPress={() => setStep('pick')}
                />
              </Card>

              <SectionLabel>{t('gd.destination')}</SectionLabel>
              <Card style={{ paddingVertical: 0 }}>
                <Row testID="gd-dest" label={dest?.name || t('gd.chooseDest')} value={dest ? t('gd.change') : undefined} onPress={chooseDest} />
              </Card>

              <SectionLabel>{t('gd.settings')}</SectionLabel>
              <Card style={{ paddingVertical: 0 }}>
                <Toggle testID="cv-start-toggle" label={t('cv.title')} value={convoy} onChange={setConvoy} />
                <Toggle testID="da-setup-share-route" label={t('da.shareRoute')} value={shareRoute} onChange={setShareRoute} />
              </Card>

              {convoy && (
                <>
                  <SectionLabel>{t('cv.regroupAfter')}</SectionLabel>
                  <Segmented
                    testIDPrefix="cv-setup-regroup-m-"
                    options={CONVOY.regroupMChoices.map((m) => ({ key: String(m), label: formatDistance(m, lang()) }))}
                    value={String(prefs.regroupM)}
                    onChange={(v) => void patchConvoyPrefs({ regroupM: Number(v) })}
                  />
                  <Segmented
                    testIDPrefix="cv-setup-regroup-min-"
                    options={CONVOY.regroupMinChoices.map((m) => ({ key: String(m), label: t('cv.minN', { n: m }) }))}
                    value={String(prefs.regroupMin)}
                    onChange={(v) => void patchConvoyPrefs({ regroupMin: Number(v) })}
                  />
                </>
              )}

              <Button
                testID="da-start"
                label={t('gd.sendN', { n: pickedIds.length })}
                icon="users"
                disabled={!ui.canSend && !sending}
                loading={sending}
                onPress={() => void send()}
              />
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  steps: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepPill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill },
  checkCircle: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
});
