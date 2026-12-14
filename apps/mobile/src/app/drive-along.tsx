import { useCoarseFix } from '../ui/useCoarseFix';
import { TipBanner } from '../ui/shell/TipBanner';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useBackClose } from '../ui/useBackClose';
import { CONVOY, convoyCrew, convoyLeader, driveAlongScreenState, groupRows, roughEtaMs, type GroupDest } from '@crewmap/shared/companions';
import { lang, t } from '@crewmap/shared/i18n';
import { formatClock, formatDistance, formatMinutes } from '@crewmap/shared/units';
import { engine } from '../core/engine';
import { useCompanionLive, useDriveAlong } from '../core/companions';
import { useApp } from '../core/store';
import { Badge, Button, Card, Icon, Row, ScreenHeader, SectionLabel, Segmented, Toggle } from '../ui/kit';
import { patchConvoyPrefs, useConvoyPrefs } from '../core/convoyPrefs';
import { useLayoutMode, pageX } from '../ui/layout';
import { font, radius, type, useTheme } from '../ui/theme';

type FlowStep = 'pick' | 'setup';
type DriveMode = 'regular' | 'convoy';

/**
 * Drive together (D33/D46):
 * Step 1: Pick crewmates (tapping only toggles selection).
 * Step 2: Choose Regular (1 car — pick 1 driver, rest are passengers) OR Convoy (2+ cars — pick 2+ drivers and assign
 *         passengers to each driver's vehicle), optional destination, and Send invites.
 * Sending immediately advances to the active Drive Together session (never stalls or silently fails).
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

  // Destination: explicit route param > active session dest > active navigation destination.
  const dest: GroupDest | null =
    p.lat && p.lng && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
      ? { name: p.name ?? '', lat: Number(p.lat), lng: Number(p.lng) }
      : (session?.dest ?? (navDest ? { name: navDest.name, lat: navDest.lat, lng: navDest.lng } : null));

  const [picked, setPicked] = useState<Record<string, true>>(() => {
    const ids = new Set<string>((p.with ?? '').split(',').filter(Boolean));
    const c = crews.find((x) => x.id === p.crew);
    if (c) for (const id of c.memberIds) ids.add(id);
    ids.delete(meId);
    for (const id of [...ids]) if (engine.companions.availability(id) !== 'ok') ids.delete(id);
    return Object.fromEntries([...ids].map((id) => [id, true as const]));
  });

  const [step, setStep] = useState<FlowStep>(() => (Object.keys(picked).length > 0 && !!p.lat && !!p.lng ? 'setup' : 'pick'));
  const [addingMore, setAddingMore] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState<string | null>(null);
  const [mode, setMode] = useState<DriveMode>('regular');
  const [shareRoute, setShareRoute] = useState(true);
  // Regular mode: single driver (defaults to me).
  const [singleDriver, setSingleDriver] = useState<string>(meId);
  // Convoy mode: 2+ drivers (defaults to me + first picked crewmate) and passenger -> driver assignments.
  const [convoyDrivers, setConvoyDrivers] = useState<string[]>([meId]);
  const [paxCar, setPaxCar] = useState<Record<string, string>>({});

  const prefs = useConvoyPrefs();
  const routes = useDriveAlong((s) => s.routes);
  const leader = session ? convoyLeader(session) : null;
  const convoyCrewId = session ? convoyCrew(session, crews) : null;
  const canLead = !!session && (session.owner === meId || leader === meId);
  const pickedIds = useMemo(() => Object.keys(picked), [picked]);
  const participants = useMemo(() => {
    const ids = new Set<string>([meId]);
    if (addingMore && session) {
      for (const [id, m] of Object.entries(session.members)) {
        if (m.state === 'joined' || m.state === 'invited') ids.add(id);
      }
    }
    for (const id of pickedIds) ids.add(id);
    return [...ids];
  }, [meId, addingMore, session, pickedIds]);
  const ui = driveAlongScreenState(session, meId, pickedIds.length, !!dest, sending);
  const list = useMemo(() => Object.values(friends).sort((a, b) => a.profile.name.localeCompare(b.profile.name)), [friends]);
  const showWizard = ui.host && (!session || addingMore);

  const labelOf = useCallback(
    (id: string) => (id === meId ? t('gd.you') : (friends[id]?.profile.name ?? session?.members[id]?.name ?? t('mq.someone'))),
    [meId, friends, session],
  );

  // Keep driver/passenger selections valid whenever the participant list or mode changes.
  useEffect(() => {
    if (!participants.includes(singleDriver)) setSingleDriver(meId);
    setConvoyDrivers((prev) => {
      const valid = prev.filter((id) => participants.includes(id));
      if (mode === 'convoy' && valid.length < 2 && participants.length >= 2) {
        const next = [...valid];
        for (const id of participants) {
          if (!next.includes(id)) next.push(id);
          if (next.length >= 2) break;
        }
        return next;
      }
      return valid.length > 0 ? valid : [meId];
    });
  }, [participants, mode, singleDriver, meId]);

  const effectiveDrivers = useMemo(
    () => (mode === 'convoy' ? convoyDrivers.filter((id) => participants.includes(id)) : [participants.includes(singleDriver) ? singleDriver : meId]),
    [mode, convoyDrivers, singleDriver, participants, meId],
  );
  const passengers = useMemo(() => participants.filter((id) => !effectiveDrivers.includes(id)), [participants, effectiveDrivers]);

  const vehiclesMap = useMemo(() => {
    const map: Record<string, string> = {};
    const fallbackDriver = effectiveDrivers[0] ?? meId;
    for (const pax of passengers) {
      const assigned = paxCar[pax];
      map[pax] = assigned && effectiveDrivers.includes(assigned) ? assigned : fallbackDriver;
    }
    return map;
  }, [passengers, paxCar, effectiveDrivers, meId]);

  const convoyNeedsTwoDrivers = mode === 'convoy' && participants.length >= 2 && effectiveDrivers.length < 2;
  const canSendNow = ui.host && pickedIds.length > 0 && !sending && !convoyNeedsTwoDrivers;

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
    const a = engine.companions.availability(id);
    return a === 'ok' ? undefined : a === 'old' ? t('da.old') : a === 'policy' ? t('gd.sharingOff') : t('da.stale');
  };
  const eligibleFriends = useMemo(
    () => list.filter((f) => f.profile.deviceId !== meId && session?.members[f.profile.deviceId]?.state !== 'joined' && session?.members[f.profile.deviceId]?.state !== 'invited'),
    [list, meId, session],
  );

  const chooseDest = () => router.push({ pathname: '/search', params: { with: pickedIds.join(',') } });

  const toggleConvoyDriver = (id: string) => {
    setConvoyDrivers((cur) => {
      if (cur.includes(id)) {
        if (cur.length <= 1) return cur;
        return cur.filter((x) => x !== id);
      }
      return [...cur, id];
    });
  };

  const send = async () => {
    if (!canSendNow) return;
    setSendErr(null);
    setSending(true);
    try {
      const invited = await engine.companions.startDriveAlong(pickedIds, p.crew ?? null, dest, mode === 'convoy', vehiclesMap);
      if (invited.length === 0) {
        setSendErr(t('gd.sendFailed'));
        return;
      }
      if (!shareRoute) engine.companions.setShareRoute(false);
      setPicked({});
      setAddingMore(false);
      setStep('pick');
    } catch {
      setSendErr(t('gd.sendFailed'));
    } finally {
      setSending(false);
    }
  };

  const startNavToDest = () => {
    if (!session?.dest) return;
    router.push({
      pathname: '/route',
      params: { name: session.dest.name, lat: String(session.dest.lat), lng: String(session.dest.lng) },
    });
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

  // Group active session members by vehicle when vehicle assignments exist.
  const activeCars = useMemo(() => {
    if (!session) return null;
    const v = session.vehicles;
    if (!v || Object.keys(v).length === 0) return null;
    const allIds = Object.keys(session.members);
    const paxSet = new Set(Object.keys(v));
    const drivers = allIds.filter((id) => !paxSet.has(id));
    return drivers.map((d) => ({
      driverId: d,
      passengers: allIds.filter((id) => v[id] === d),
    }));
  }, [session]);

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
              ? rows.map((r) => (
                  <Row
                    key={r.id}
                    label={r.id === meId ? t('gd.you') : r.name}
                    value={statusText(r)}
                  />
                ))
              : Object.entries(session.members)
                  .filter(([id]) => id !== meId)
                  .map(([id, m]) => <Row key={id} label={m.name} value={t(`da.${m.state}`)} />)}
            {ui.shareRoute && <Toggle testID="da-share-route" label={t('da.shareRoute')} value={session.shareRoute} onChange={(v) => engine.companions.setShareRoute(v)} />}
          </Card>

          {activeCars && activeCars.length > 0 && (
            <>
              <SectionLabel>{t('gd.vehicles')}</SectionLabel>
              <Card style={{ paddingVertical: 0 }}>
                {activeCars.map((car) => (
                  <Row
                    key={car.driverId}
                    label={t('gd.carOf', { name: labelOf(car.driverId) })}
                    value={car.passengers.length > 0 ? car.passengers.map(labelOf).join(', ') : t('gd.driverOnly')}
                  />
                ))}
              </Card>
            </>
          )}

          {session.dest && (
            <Button testID="gd-start-nav" icon="route" label={t('gd.startNav')} onPress={startNavToDest} />
          )}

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
                <Row testID="gd-dest" label={dest?.name || t('gd.chooseDest')} value={dest ? t('gd.change') : t('gd.optional')} onPress={chooseDest} />
              </Card>

              {/* Mode switcher: Regular (1 car) vs Convoy (2+ cars) */}
              <SectionLabel>{t('gd.mode')}</SectionLabel>
              <Segmented
                testIDPrefix="gd-mode-"
                value={mode}
                onChange={(v) => setMode(v as DriveMode)}
                options={[
                  { key: 'regular', label: t('gd.modeRegular') },
                  { key: 'convoy', label: t('gd.modeConvoy') },
                ]}
              />

              {/* Regular mode: pick 1 driver, rest are passengers */}
              {mode === 'regular' ? (
                <>
                  <SectionLabel>{t('gd.pickDriver')}</SectionLabel>
                  <Card style={{ paddingVertical: 0 }}>
                    {participants.map((id) => {
                      const isDriver = effectiveDrivers[0] === id;
                      return (
                        <Row
                          key={id}
                          testID={`gd-driver-${id}`}
                          label={labelOf(id)}
                          right={<Badge tone={isDriver ? 'accent' : 'neutral'} label={t(isDriver ? 'gd.roleDriver' : 'gd.rolePassenger')} />}
                          onPress={() => setSingleDriver(id)}
                        />
                      );
                    })}
                  </Card>
                </>
              ) : (
                <>
                  {/* Convoy mode: pick 2+ drivers */}
                  <SectionLabel>{t('gd.pickDrivers')}</SectionLabel>
                  <Card style={{ paddingVertical: 0 }}>
                    {participants.map((id) => {
                      const isDriver = effectiveDrivers.includes(id);
                      return (
                        <Row
                          key={id}
                          testID={`gd-convoy-driver-${id}`}
                          label={labelOf(id)}
                          right={<Badge tone={isDriver ? 'accent' : 'neutral'} label={t(isDriver ? 'gd.roleDriver' : 'gd.rolePassenger')} />}
                          onPress={() => toggleConvoyDriver(id)}
                        />
                      );
                    })}
                  </Card>
                  {convoyNeedsTwoDrivers && (
                    <Text style={[type.caption, { color: th.danger }]}>{t('gd.needTwoDrivers')}</Text>
                  )}

                  {/* Assign remaining passengers to drivers' vehicles */}
                  {passengers.length > 0 && effectiveDrivers.length > 0 && (
                    <>
                      <SectionLabel>{t('gd.assignPassengers')}</SectionLabel>
                      <Card style={{ gap: 12 }}>
                        {passengers.map((paxId) => {
                          const assigned = vehiclesMap[paxId];
                          return (
                            <View key={paxId} style={styles.paxRow}>
                              <Text style={[type.body, font('semibold'), { color: th.text }]}>{labelOf(paxId)}</Text>
                              <View style={styles.carChips}>
                                {effectiveDrivers.map((drvId) => {
                                  const active = assigned === drvId;
                                  return (
                                    <Pressable
                                      key={drvId}
                                      testID={`gd-assign-${paxId}-${drvId}`}
                                      onPress={() => setPaxCar((cur) => ({ ...cur, [paxId]: drvId }))}
                                      style={[
                                        styles.carChip,
                                        {
                                          backgroundColor: active ? th.accentSoft : th.cardAlt,
                                          borderColor: active ? th.accent : th.border,
                                        },
                                      ]}
                                    >
                                      <Text style={[type.caption, font('bold'), { color: active ? th.accent : th.textSoft }]}>
                                        {t('gd.carOf', { name: labelOf(drvId) })}
                                      </Text>
                                    </Pressable>
                                  );
                                })}
                              </View>
                            </View>
                          );
                        })}
                      </Card>
                    </>
                  )}
                </>
              )}

              <SectionLabel>{t('gd.settings')}</SectionLabel>
              <Card style={{ paddingVertical: 0 }}>
                <Toggle testID="da-setup-share-route" label={t('da.shareRoute')} value={shareRoute} onChange={setShareRoute} />
              </Card>

              {mode === 'convoy' && (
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

              {sendErr && <Text style={[type.small, { color: th.danger }]}>{sendErr}</Text>}

              <Button
                testID="da-start"
                label={t('gd.sendN', { n: pickedIds.length })}
                icon="users"
                disabled={!canSendNow}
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
  paxRow: { gap: 6 },
  carChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  carChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
});
