import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  cleanVin,
  decodeVin,
  lookupVehicleDetails,
  MAP_ENERGIES,
  type HttpGet,
} from '@crewmap/hazards';
import { t } from '@crewmap/shared/i18n';
import { PARKING } from '@crewmap/shared/parking';
import { FUEL_COST } from '@crewmap/shared/trips';
import { engine } from '../../core/engine';
import { loadParking, setParkingPrefs, useParking } from '../../core/parking';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { Button, Field } from '../../ui/kit';
import { Block, ChoiceRow, Fold, Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';
import { type, useTheme } from '../../ui/theme';

const vehicleHttp: HttpGet = async (url, headers) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(url, { ...(headers ? { headers } : {}), signal: ctrl.signal });
    const body = await res.text(); // inside the timeout: a stalled body must not leave the button spinning
    return {
      status: res.status,
      json: async () => JSON.parse(body) as unknown,
      text: async () => body,
      headers: { get: (name: string) => res.headers.get(name) },
    };
  } finally {
    clearTimeout(timer);
  }
};

export default function MapSettings() {
  const router = useRouter();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const parking = useParking((x) => x.prefs);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const [vin, setVin] = useState(s.vehicle?.vin ?? '');
  const [year, setYear] = useState(s.vehicle ? String(s.vehicle.year) : '');
  const [make, setMake] = useState(s.vehicle?.make ?? '');
  const [model, setModel] = useState(s.vehicle?.model ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => afterTransition(() => void loadParking().catch(() => undefined)), []);

  const lookupVehicle = async () => {
    setBusy(true);
    setErr('');
    try {
      let y = Number(year.trim());
      let mk = make.trim();
      let md = model.trim();
      const cv = cleanVin(vin);
      const vinChanged = cv !== null && cv !== s.vehicle?.vin;
      if (cv && (vinChanged || !y || !mk || !md)) {
        const decoded = await decodeVin(cv, vehicleHttp);
        if (decoded) {
          y = decoded.year;
          mk = decoded.make;
          md = decoded.model;
          setYear(String(y));
          setMake(mk);
          setModel(md);
        }
      }
      if (!Number.isFinite(y) || y < 1984 || !mk || !md) {
        setErr(t('veh.notFound'));
        return;
      }
      const profile = await lookupVehicleDetails({ year: y, make: mk, model: md, ...(cv ? { vin: cv } : {}) }, vehicleHttp);
      if (!profile.combL100 && !profile.evKwh100 && !profile.isElectric) {
        setErr(t('veh.notFound'));
        return;
      }
      set({
        vehicle: profile,
        ...(profile.isElectric
          ? { mapEv: true }
          : {
              mapEv: false,
              ...(profile.fuelGrade ? { fuelGrade: profile.fuelGrade } : {}),
              ...(profile.combL100 ? { fuelL100: profile.combL100 } : {}),
            }),
      });
    } catch {
      setErr(t('veh.notFound'));
    } finally {
      setBusy(false);
    }
  };

  const veh = s.vehicle;
  const vehSummary = veh
    ? veh.isElectric && veh.evKwh100
      ? t('veh.summaryEv', { k: String(veh.evKwh100), r: String(veh.rangeKm ?? '—') })
      : veh.combL100
        ? t('veh.summary', { l: String(veh.combL100), grade: t(`fuel.${veh.fuelGrade ?? s.fuelGrade}`) })
        : `${veh.year} ${veh.make} ${veh.model}`
    : undefined;

  return (
    <Page title={t('set.sub.map')}>
      <Group>
        <ListRow testID="set-map-layers" icon="layers" label={t('layers.title')} onPress={() => router.push('/layers')} />
        <ListRow testID="set-offline" icon="download" label={t('offline.title')} onPress={() => router.push('/settings/offline')} />
      </Group>

      <Group>
        <SwitchRow testID="set-parking" label={t('set.parking')} value={parking.enabled} onChange={(v) => void setParkingPrefs({ enabled: v })} />
        {parking.enabled && (
          <ChoiceRow
            label={t('set.parkingForget')}
            testIDPrefix="park-forget-"
            value={String(parking.forgetAfterH)}
            onChange={(v) => void setParkingPrefs({ forgetAfterH: Number(v) })}
            options={PARKING.forgetAfterOptionsH.map((h) => ({ key: String(h), label: h === 0 ? t('park.untilDrive') : t('park.hours', { n: h }) }))}
          />
        )}
      </Group>

      <Group title={t('set.fuel')}>
        <ChoiceRow
          testIDPrefix="fuel-grade-"
          value={s.mapEv ? 'electric' : s.fuelGrade}
          onChange={(v) => set(v === 'electric' ? { mapEv: true } : { mapEv: false, fuelGrade: v as typeof s.fuelGrade })}
          options={MAP_ENERGIES.map((g) => ({ key: g, label: t(`fuel.${g}`) }))}
        />
        {!s.mapEv && (
          <ChoiceRow
            label={t('set.fuelUse')}
            testIDPrefix="fuel-l100-"
            value={String(s.fuelL100)}
            onChange={(v) => set({ fuelL100: Number(v) })}
            options={FUEL_COST.presets.map((n) => ({ key: String(n), label: n === 0 ? t('common.off') : String(n) }))}
          />
        )}
        <Fold testID="set-vehicle-fold" label={t('veh.title')} value={vehSummary}>
          <Block>
            {veh && (
              <View style={{ gap: 2 }}>
                <Text style={[type.small, { color: th.text }]}>{`${veh.year} ${veh.make} ${veh.model}`}</Text>
                {veh.recallCount !== undefined && (
                  <Text style={[type.caption, { color: veh.recallCount > 0 ? th.danger : th.textSoft }]}>
                    {veh.recallCount > 0 ? t('veh.recalls', { n: String(veh.recallCount) }) : t('veh.noRecalls')}
                  </Text>
                )}
              </View>
            )}
            <Field testID="veh-vin" label={t('veh.vin')} value={vin} onChangeText={setVin} autoCapitalize="characters" autoCorrect={false} />
            <Field testID="veh-year" label={t('veh.year')} value={year} onChangeText={setYear} keyboardType="number-pad" maxLength={4} />
            <Field testID="veh-make" label={t('veh.make')} value={make} onChangeText={setMake} autoCapitalize="words" />
            <Field testID="veh-model" label={t('veh.model')} value={model} onChangeText={setModel} autoCapitalize="words" />
            {!!err && <Text style={[type.caption, { color: th.danger }]}>{err}</Text>}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button testID="veh-lookup" compact label={t('veh.lookup')} loading={busy} onPress={() => void lookupVehicle()} />
              {veh && (
                <Button
                  testID="veh-clear"
                  compact
                  kind="ghost"
                  label={t('veh.clear')}
                  onPress={() => {
                    set({ vehicle: null });
                    setVin('');
                    setYear('');
                    setMake('');
                    setModel('');
                    setErr('');
                  }}
                />
              )}
            </View>
          </Block>
        </Fold>
      </Group>
    </Page>
  );
}
