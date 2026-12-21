import { useEffect, useState } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import { cleanPhone } from '@crewmap/p2p';
import { platform } from '@crewmap/platform';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { CHECK_IN, sosIncludes, WATCH_HOME, type SosRecipientPrefs } from '@crewmap/shared/safety';
import { formatClock } from '@crewmap/shared/units';
import { cancelWatchHome, startWatchHome, useCheckIn } from '../../core/checkIn';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Field, KeyboardScroll, ScreenHeader, Segmented } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Group, SwitchRow } from '../../ui/screens-common/Layout';
import { palette, useTheme } from '../../ui/theme';

/**
 * SOS settings (D77): who gets my SOS (per crew, per person; default everyone) and the opt-in crash countdown. Receiving
 * (D80, Android): DND access so crewmates' SOS rings through silent mode, and the Android 14+ full-screen grant.
 */
export default function SosSettings() {
  const th = useTheme();
  const lay = useLayoutMode();
  const insets = useSafeAreaInsets();
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const crews = useApp((x) => x.crews);
  const friends = useApp((x) => x.allFriends);
  const me = useApp((x) => x.me?.deviceId);
  const prefs: SosRecipientPrefs = s.sosRecipients ?? {};
  const put = (p: SosRecipientPrefs) => set({ sosRecipients: p });
  const setCrew = (id: string, v: boolean) => {
    // Switching a crew resets its members' own choices, so the crew toggle is what you see.
    const people = { ...prefs.people };
    for (const m of crews.find((c) => c.id === id)?.memberIds ?? []) delete people[m];
    put({ crews: { ...prefs.crews, [id]: v }, people });
  };
  const setPerson = (id: string, v: boolean) => put({ ...prefs, people: { ...prefs.people, [id]: v } });
  const setCrash = (v: boolean) => set({ crashCrewAlert: v });
  const access = useReceiveAccess();
  const watchUntil = useCheckIn((x) => x.watchUntil);
  return (
    <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 12, paddingBottom: insets.bottom + 30 }}>
      <ScreenHeader title={t('sosSet.title')} />
      {access && (
        <Group title={t('sosSet.receive')}>
          <SwitchRow
            testID="set-sos-dnd"
            icon="bellOff"
            tint={palette.warn}
            label={t('sosSet.dnd')}
            value={access.dnd}
            onChange={() => {
              set({ sosDndAsked: true });
              platform.sosAlert.requestDndAccess();
            }}
            last={access.fullScreen === null}
          />
          {access.fullScreen !== null && (
            <SwitchRow testID="set-sos-fullscreen" icon="shield" tint={palette.warn} label={t('sosSet.fullScreen')} value={access.fullScreen} onChange={() => platform.sosAlert.requestFullScreen()} last />
          )}
        </Group>
      )}
      <Group>
        <SwitchRow testID="set-silent-sos" icon="bellOff" tint={palette.warn} label={t('sosSet.silent')} value={!!s.silentSos} onChange={(v) => set({ silentSos: v })} />
        <SwitchRow testID="set-crash-alert" icon="shield" tint={palette.warn} label={t('sosSet.crash')} value={!!s.crashCrewAlert} onChange={setCrash} />
        <SwitchRow
          testID="set-checkin-toggle"
          icon="clock"
          tint={th.accent}
          label={t('checkIn.title')}
          value={s.checkInWaitMin > 0}
          onChange={(v) => set({ checkInWaitMin: v ? CHECK_IN.defaultWaitMin : 0 })}
          last={s.checkInWaitMin <= 0}
        />
        {s.checkInWaitMin > 0 && (
          <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 8 }}>
            <Text style={{ fontSize: 13, fontWeight: '600', color: th.textSoft }}>{t('checkIn.wait')}</Text>
            <Segmented
              testIDPrefix="checkin-wait-"
              value={String(s.checkInWaitMin)}
              onChange={(v) => set({ checkInWaitMin: Number(v) })}
              options={CHECK_IN.waitChoicesMin.map((m) => ({ key: String(m), label: t('checkIn.min', { n: m }) }))}
            />
          </View>
        )}
      </Group>
      <Group title={t('watch.title')}>
        {watchUntil !== null ? (
          <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 8 }}>
            <Text testID="watch-active" style={{ fontSize: 15, fontWeight: '600', color: th.text }}>{t('watch.until', { time: formatClock(watchUntil) })}</Text>
            <Segmented testIDPrefix="watch-cancel-" value="" onChange={cancelWatchHome} options={[{ key: 'x', label: t('watch.cancel') }]} />
          </View>
        ) : !engine.net.checkInConfigured() ? (
          <Text style={{ padding: 14, fontSize: 14, color: th.textSoft }}>{t('watch.needCrew')}</Text>
        ) : (
          <View style={{ paddingHorizontal: 14, paddingVertical: 12 }}>
            <Segmented
              testIDPrefix="watch-start-"
              value=""
              onChange={(v) => startWatchHome(Number(v))}
              options={WATCH_HOME.choicesMin.slice(0, 4).map((m) => ({ key: String(m), label: t('watch.min', { n: m }) }))}
            />
          </View>
        )}
      </Group>
      <SmsFallbackGroup enabled={!!s.smsFallback} phone={s.emergencyPhone ?? ''} save={set} />
      {crews.map((c) => (
        <Group key={c.id} title={t('sosSet.to')}>
          <SwitchRow testID={`sos-crew-${c.name}`} icon="users" tint={th.accent} label={c.name} value={prefs.crews?.[c.id] !== false} onChange={(v) => setCrew(c.id, v)} />
          {c.memberIds
            .filter((m) => m !== me)
            .map((m, i, all) => (
              <SwitchRow
                key={m}
                testID={`sos-person-${m.slice(0, 8)}`}
                label={friends[m]?.profile.name ?? m.slice(0, 8)}
                value={sosIncludes(prefs, c.id, m)}
                onChange={(v) => setPerson(m, v)}
                last={i === all.length - 1}
              />
            ))}
        </Group>
      ))}
    </KeyboardScroll>
  );
}

/**
 * Dead-zone SMS fallback (D106, opt-in): an SOS or check-in alert that cannot leave the phone for 90 s opens a
 * prepared text to this number (the user taps send). One line says the text is not end-to-end encrypted.
 */
function SmsFallbackGroup({ enabled, phone, save }: { enabled: boolean; phone: string; save: (p: { smsFallback?: boolean; emergencyPhone?: string }) => void }) {
  const th = useTheme();
  const [num, setNum] = useState(phone);
  useEffect(() => setNum(phone), [phone]);
  const clean = cleanPhone(num);
  return (
    <Group title={t('outbox.smsTitle')}>
      <SwitchRow testID="set-sms-fallback" icon="send" tint={palette.warn} label={t('outbox.smsToggle')} value={enabled} onChange={(v) => save({ smsFallback: v })} last={!enabled} />
      {enabled && (
        <View style={{ padding: 12, gap: 8 }}>
          <Field
            testID="set-sms-phone"
            label={t('outbox.smsPhone')}
            icon="phone"
            keyboardType="phone-pad"
            autoComplete="tel"
            value={num}
            onChangeText={(v) => {
              setNum(v);
              save({ emergencyPhone: v.replace(/[^\d+]/g, '') });
            }}
            onEndEditing={() => save({ emergencyPhone: clean })}
            onClear={() => {
              setNum('');
              save({ emergencyPhone: '' });
            }}
          />
          <Text style={{ color: th.textSoft, fontSize: 13 }}>{t('outbox.smsPlain')}</Text>
        </View>
      )}
    </Group>
  );
}

/** System grants for receiving SOS, re-read when the user comes back from the system screen. Null off Android. */
function useReceiveAccess(): { dnd: boolean; fullScreen: boolean | null } | null {
  const read = () =>
    Platform.OS !== 'android'
      ? null
      : {
          dnd: platform.sosAlert.hasDndAccess(),
          // The full-screen grant is a user setting only on Android 14+ (API 34); older versions always allow it.
          fullScreen: platform.sosAlert.available() && Number(Platform.Version) >= 34 ? platform.sosAlert.canFullScreen() : null,
        };
  const [v, setV] = useState(read);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => st === 'active' && setV(read()));
    return () => sub.remove();
  }, []);
  return v;
}
