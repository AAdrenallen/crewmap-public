import { View } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import type { Place } from '@crewmap/shared/places';
import { engine } from '../core/engine';
import { shareTo, sharedInfo } from '../core/placeCollab';
import { useApp } from '../core/store';
import { Chip, SectionLabel, T } from './kit';

/** Owner: share a place for editing with a whole crew or with picked crewmates; tapping an active crew stops sharing. */
export function PlaceCollabShare({ place }: { place: Place }) {
  const crews = useApp((s) => s.crews);
  const friends = useApp((s) => s.allFriends);
  const me = useApp((s) => s.me?.deviceId);
  useApp((s) => s.places);
  if (!me) return null;
  const stores = engine.crews.collabStores();
  return (
    <View style={{ gap: 10 }} testID="place-collab-share">
      <SectionLabel>{t('places.shareEdit')}</SectionLabel>
      {crews.map((c) => {
        const aud = sharedInfo(stores, place.id).find((i) => i.crewId === c.id)?.place.audience;
        const whole = !!aud && aud.members === null;
        const picked = aud?.members ?? [];
        return (
          <View key={c.id} style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Chip testID={`place-collab-crew-${c.name}`} label={`${c.name} · ${t('places.wholeCrew')}`} active={whole} onPress={() => shareTo(stores, place, me, c.id, whole ? null : { members: null })} />
              {aud && <Chip testID={`place-collab-stop-${c.name}`} label={t('places.unshare')} icon="close" onPress={() => shareTo(stores, place, me, c.id, null)} />}
            </View>
            {!whole && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {c.memberIds.filter((m) => m !== me).map((m) => {
                  const on = picked.includes(m);
                  const name = friends[m]?.profile.name ?? m.slice(0, 6);
                  return <Chip key={m} testID={`place-collab-member-${name}`} label={name} active={on} onPress={() => shareTo(stores, place, me, c.id, { members: on ? picked.filter((x) => x !== m) : [...picked, m] })} />;
                })}
              </View>
            )}
          </View>
        );
      })}
      {crews.length === 0 && <T soft>{t('places.empty')}</T>}
    </View>
  );
}
