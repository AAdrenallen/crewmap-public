import { useCoarseFix } from '../../ui/useCoarseFix';
import { useNotice } from '../../ui/useNotice';
import { COLLAB_ICON_GLYPH } from '../../ui/places';
import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { COLLAB_ICONS, COLLAB_NOTES_MAX, PLACE_MAX_RADIUS_M, PLACE_MIN_RADIUS_M, PLACE_NAME_MAX, validPlaceName, type PlaceIcon } from '@crewmap/shared/places';
import { engine } from '../../core/engine';
import { editShared, sharedInfo } from '../../core/placeCollab';
import { useApp } from '../../core/store';
import { goBack } from '../../ui/goBack';
import { Button, Chip, EmptyState, Field, KeyboardScroll, ScreenHeader, SectionLabel, T } from '../../ui/kit';
import { useTheme } from '../../ui/theme';

/** Edit a place shared with me (name, pin, radius, notes, icon). Last writer per field wins; the last editor is shown. */
export default function SharedPlaceEdit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const me = useApp((s) => s.me?.deviceId);
  const fix = useCoarseFix();
  const friends = useApp((s) => s.allFriends);
  const { notice, show } = useNotice();
  const info = me && id ? sharedInfo(engine.crews.collabStores(), id)[0] : undefined;
  const sp = info?.place;
  const [name, setName] = useState(sp?.name ?? '');
  const [notes, setNotes] = useState(sp?.notes ?? '');
  const [radius, setRadius] = useState(sp?.radiusM ?? 150);
  const [icon, setIcon] = useState<PlaceIcon>(sp?.icon ?? 'star');
  const [pos, setPos] = useState(sp ? { lat: sp.lat, lng: sp.lng } : null);
  if (!sp || !me || !id)
    return (
      <View style={{ flex: 1, backgroundColor: th.bg, padding: 16, paddingTop: insets.top + 8 }}>
        <ScreenHeader title={t('places.title')} />
        <EmptyState testID="shared-gone" icon="pin" title={t('common.gone')} action={{ label: t('common.close'), onPress: () => goBack(router) }} />
      </View>
    );
  const by = sp.lastEditor === me ? t('places.you') : friends[sp.lastEditor]?.profile.name ?? '';
  const save = () => {
    try {
      // False only means that nothing was different.
      editShared(engine.crews.collabStores(), id, me, { name, notes, radiusM: radius, icon, ...(pos ?? {}) });
    } catch {
      return show(t('err.title'), 'danger');
    }
    goBack(router);
  };
  return (
    <View style={{ flex: 1, backgroundColor: th.bg }}>
    <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 8, gap: 16, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
      <ScreenHeader title={sp.name} />
      <T soft testID="shared-last-edit">{t('places.lastEdit', { name: by })}</T>
      <Field testID="shared-name" label={t('places.name')} value={name} onChangeText={setName} maxLength={PLACE_NAME_MAX} />
      <Field testID="shared-notes" label={t('places.notes')} value={notes} onChangeText={setNotes} maxLength={COLLAB_NOTES_MAX} multiline />
      <View style={{ gap: 8 }}>
        <SectionLabel>{`${t('places.radius')} · ${radius} m`}</SectionLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {[PLACE_MIN_RADIUS_M, 100, 150, 250, 500, PLACE_MAX_RADIUS_M].map((r) => (
            <Chip key={r} testID={`shared-radius-${r}`} label={`${r} m`} active={radius === r} onPress={() => setRadius(r)} />
          ))}
        </View>
      </View>
      <View style={{ gap: 8 }}>
        <SectionLabel>{t('places.icon')}</SectionLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {COLLAB_ICONS.map((i) => (
            <Chip key={i} testID={`shared-icon-${i}`} icon={COLLAB_ICON_GLYPH[i]} label={t(`placeIcon.${i}`)} active={icon === i} onPress={() => setIcon(i)} />
          ))}
        </View>
      </View>
      {fix && <Button testID="shared-here" kind="secondary" label={t('places.here')} onPress={() => { const f = useApp.getState().fix ?? fix; setPos({ lat: f.lat, lng: f.lng }); show(t('places.moved')); }} />}
      <Button testID="shared-save" label={t('places.save')} disabled={!validPlaceName(name)} onPress={save} />
    </KeyboardScroll>
    {notice}
    </View>
  );
}
