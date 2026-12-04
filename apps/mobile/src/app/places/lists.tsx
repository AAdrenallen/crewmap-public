import { useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { allLists, newList, toggleInList } from '../../core/placeCollab';
import { useApp } from '../../core/store';
import { Button, Card, Chip, Field, KeyboardScroll, ScreenHeader, SectionLabel } from '../../ui/kit';
import { useTheme } from '../../ui/theme';
import { goBack } from '../../ui/goBack';
import { useRouter } from 'expo-router';

/** Shared named lists of places (D89): a list lives in one crew's doc; members add and remove places they can edit. */
export default function PlaceLists() {
  const th = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const me = useApp((s) => s.me?.deviceId);
  const crews = useApp((s) => s.crews);
  const places = useApp((s) => s.places);
  const [name, setName] = useState('');
  const [crewId, setCrewId] = useState<string | null>(null);
  useApp((s) => s.places);
  if (!me) return null;
  const stores = engine.crews.collabStores();
  const target = crewId ?? crews[0]?.id;
  const lists = allLists(stores, me);
  return (
    <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 8, gap: 16, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
      <ScreenHeader testID="lists-back" title={t('places.lists')} onBack={() => goBack(router)} />
      {lists.map((l) => (
        <Card key={`${l.crewId}-${l.id}`} style={{ gap: 8 }}>
          <SectionLabel>{l.name}</SectionLabel>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {places.filter((p) => p.visibility === 'shared' || p.owner === me).map((p) => {
              const on = l.placeIds.includes(p.id);
              return <Chip key={p.id} testID={`list-${l.name}-${p.name}`} label={p.name} active={on} onPress={() => toggleInList(stores, l.crewId, l.id, p.id, me, !on)} />;
            })}
          </View>
        </Card>
      ))}
      {crews.length > 1 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {crews.map((c) => (
            <Chip key={c.id} label={c.name} active={target === c.id} onPress={() => setCrewId(c.id)} />
          ))}
        </View>
      )}
      <Field testID="list-name" label={t('places.listName')} value={name} onChangeText={setName} maxLength={40} />
      <Button
        testID="list-add"
        label={t('places.newList')}
        disabled={!target || !name.trim()}
        onPress={() => {
          if (target && newList(stores, target, me, name)) setName('');
        }}
      />
    </KeyboardScroll>
  );
}
