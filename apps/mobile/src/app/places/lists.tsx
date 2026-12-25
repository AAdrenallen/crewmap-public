import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { canManageList, deleteList, renameList } from '@crewmap/shared/places';
import { engine } from '../../core/engine';
import { allLists, newList, toggleInList } from '../../core/placeCollab';
import { useApp } from '../../core/store';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { Button, Card, Chip, EmptyState, Field, IconButton, KeyboardScroll, ScreenHeader, SectionLabel } from '../../ui/kit';
import { type, useTheme } from '../../ui/theme';
import { goBack } from '../../ui/goBack';
import { useNotice } from '../../ui/useNotice';
import { useRouter } from 'expo-router';

type List = ReturnType<typeof allLists>[number];

/** Shared named lists of places (D89): a list lives in one crew's doc; members add and remove places they can edit, its maker renames and deletes it (D159). */
export default function PlaceLists() {
  const th = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { notice, show, attempt } = useNotice();
  const me = useApp((s) => s.me?.deviceId);
  const crews = useApp((s) => s.crews);
  const places = useApp((s) => s.places);
  const [name, setName] = useState('');
  const [crewId, setCrewId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [toDelete, setToDelete] = useState<List | null>(null);
  // Lists live in the crew docs, not in the store: re-read them after each change made here.
  const [, bump] = useState(0);
  if (!me) return null;
  const stores = engine.crews.collabStores();
  const target = crewId ?? crews[0]?.id;
  const lists = allLists(stores, me);
  const storeOf = (l: List) => stores.find((s) => s.crewId === l.crewId);
  const crewName = (id: string) => crews.find((c) => c.id === id)?.name ?? '';
  const change = (run: () => boolean, failed?: string) => void attempt(run, failed).then(() => bump((n) => n + 1));
  return (
    <View style={{ flex: 1, backgroundColor: th.bg }}>
      <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 8, gap: 16, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
        <ScreenHeader testID="lists-back" title={t('places.lists')} onBack={() => goBack(router)} />
        {lists.length === 0 && <EmptyState testID="lists-empty" icon="pin" title={t('places.listsEmpty')} action={crews.length === 0 ? { label: t('crew.new'), onPress: () => router.push('/crew') } : undefined} />}
        {lists.map((l) => {
          const store = storeOf(l);
          const manage = !!store && canManageList(l, me, (m) => store.isMember(m));
          const edit = renaming?.id === l.id ? renaming : null;
          return (
            <Card key={`${l.crewId}-${l.id}`} style={{ gap: 8 }}>
              {edit ? (
                <>
                  <Field testID="list-rename" label={t('places.listName')} value={edit.text} maxLength={40} autoFocus onChangeText={(text) => setRenaming({ id: l.id, text })} />
                  <Button
                    testID="list-rename-save"
                    compact
                    label={t('common.save')}
                    disabled={!edit.text.trim()}
                    onPress={() => {
                      change(() => !!store && renameList(store.store, l.id, me, edit.text, Date.now()));
                      setRenaming(null);
                    }}
                  />
                  <Button testID="list-rename-cancel" compact kind="ghost" label={t('common.cancel')} onPress={() => setRenaming(null)} />
                </>
              ) : (
                <View style={styles.head}>
                  <View style={{ flex: 1 }}>
                    <SectionLabel>{l.name}</SectionLabel>
                    {crews.length > 1 && <Text style={[type.caption, { color: th.textSoft }]}>{crewName(l.crewId)}</Text>}
                  </View>
                  {manage && (
                    <>
                      <IconButton testID={`list-edit-${l.name}`} icon="sliders" tone="plain" label={`${t('quip.rename')} ${l.name}`} onPress={() => setRenaming({ id: l.id, text: l.name })} />
                      <IconButton testID={`list-delete-${l.name}`} icon="trash" tone="plain" label={`${t('places.delete')} ${l.name}`} onPress={() => setToDelete(l)} />
                    </>
                  )}
                </View>
              )}
              <View style={styles.wrap}>
                {places.filter((p) => p.visibility === 'shared' || p.owner === me).map((p) => {
                  const on = l.placeIds.includes(p.id);
                  return <Chip key={p.id} testID={`list-${l.name}-${p.name}`} label={p.name} active={on} onPress={() => change(() => toggleInList(stores, l.crewId, l.id, p.id, me, !on), p.owner === me ? t('places.shareFirst') : undefined)} />;
                })}
              </View>
            </Card>
          );
        })}
        {crews.length > 0 && (
          <>
            {crews.length > 1 && (
              <View style={styles.wrap}>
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
                else show(t('err.title'), 'danger');
              }}
            />
          </>
        )}
      </KeyboardScroll>
      <ConfirmSheet
        visible={toDelete !== null}
        title={t('places.listDeleteQ')}
        message={toDelete?.name}
        confirmLabel={t('places.delete')}
        onCancel={() => setToDelete(null)}
        onConfirm={() => {
          const l = toDelete;
          setToDelete(null);
          if (l) change(() => deleteList(storeOf(l)!.store, l.id, me, Date.now()));
        }}
      />
      {notice}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
