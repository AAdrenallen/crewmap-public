import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { MAP_ENERGIES } from '@crewmap/hazards';
import { t } from '@crewmap/shared/i18n';
import { PARKING } from '@crewmap/shared/parking';
import { FUEL_COST } from '@crewmap/shared/trips';
import { engine } from '../../core/engine';
import { loadParking, setParkingPrefs, useParking } from '../../core/parking';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { ChoiceRow, Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';

export default function MapSettings() {
  const router = useRouter();
  const s = useApp((x) => x.settings);
  const parking = useParking((x) => x.prefs);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  useEffect(() => afterTransition(() => void loadParking().catch(() => undefined)), []);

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
      </Group>
    </Page>
  );
}
