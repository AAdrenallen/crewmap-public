import type { LocationShare, SharingPolicy } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import type { StatsVisibility } from '@crewmap/shared/stats';
import { ChoiceRow, Fold, Group, SwitchRow } from '../screens-common/Layout';

export type ShareFlag = 'speed' | 'battery' | 'driveAlong' | 'stats' | 'trips' | 'places' | 'emotes' | 'chat' | 'checkIn' | 'rideCard';

export const LOCATIONS: LocationShare[] = ['exact', 'approx', 'city', 'hidden'];

const FLAG: Record<ShareFlag, () => string> = {
  speed: () => t('share.speed'),
  battery: () => t('share.battery'),
  driveAlong: () => t('share.driveAlong'),
  stats: () => t('share.stats'),
  trips: () => t('share.trips'),
  places: () => t('share.places'),
  emotes: () => t('share.emotes'),
  chat: () => t('share.chat'),
  checkIn: () => t('checkIn.title'),
  rideCard: () => t('share.rideCard'),
};

/** Stats fields (D52/D56). `trips` is the Trips switch, so it has no row of its own. */
const VIS: { key: Exclude<keyof StatsVisibility, 'trips'>; label: () => string }[] = [
  { key: 'score', label: () => t('stats.trend') },
  { key: 'distance', label: () => t('stats.driven') },
  { key: 'topSpeed', label: () => t('stats.top') },
  { key: 'events', label: () => t('stats.events') },
  { key: 'places', label: () => t('stats.places') },
  { key: 'streaks', label: () => t('stats.streak') },
  { key: 'badges', label: () => t('stats.badges') },
  { key: 'home', label: () => t('lb.cat.homeRuns') },
];

type Value = Pick<SharingPolicy, 'location' | 'statsVis' | 'tripOnly'> & Partial<Record<ShareFlag, boolean>>;

/**
 * The location level + data switches + stats fields, shared by the crew screen and a friend's Custom mode (D56) so
 * both read the same. `flags` picks the switches the target supports. Which stats are shared folds under its switch (D152).
 */
export function ShareFields({ value, flags, onChange, title, idPrefix = 'share-', locPrefix = 'seg-', visPrefix = 'vis-' }: { value: Value; flags: ShareFlag[]; onChange: (p: Partial<SharingPolicy>) => void; title?: string; idPrefix?: string; locPrefix?: string; visPrefix?: string }) {
  return (
    <>
      <Group title={t('share.location')}>
        <ChoiceRow testIDPrefix={locPrefix} value={value.location} onChange={(v) => onChange({ location: v })} options={LOCATIONS.map((k) => ({ key: k, label: t(`share.${k}`) }))} />
        <SwitchRow
          testID={`${idPrefix}tripOnly`}
          label={t('share.tripOnly')}
          value={value.tripOnly === true}
          onChange={(v) => onChange(v && value.location === 'hidden' ? { tripOnly: true, location: 'exact' } : { tripOnly: v })}
        />
      </Group>
      <Group title={title ?? t('crew.sees')}>
        {flags.flatMap((k) => [
          <SwitchRow key={k} testID={`${idPrefix}${k}`} label={FLAG[k]()} value={!!value[k]} onChange={(v) => onChange({ [k]: v })} />,
          k === 'stats' && value.stats ? (
            <Fold key="vis" testID={`${idPrefix}stats-fields`} label={t('share.statsFields')} value={`${VIS.filter((v) => value.statsVis[v.key]).length}/${VIS.length}`}>
              {VIS.map((v) => (
                <SwitchRow key={v.key} testID={`${visPrefix}${v.key}`} label={v.label()} value={value.statsVis[v.key]} onChange={(on) => onChange({ statsVis: { ...value.statsVis, [v.key]: on } })} />
              ))}
            </Fold>
          ) : null,
        ])}
      </Group>
    </>
  );
}
