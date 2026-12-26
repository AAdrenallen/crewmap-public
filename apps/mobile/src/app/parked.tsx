import { useCoarseFix } from '../ui/useCoarseFix';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haversineM } from '@crewmap/shared/geo';
import { lang, t } from '@crewmap/shared/i18n';
import { PARKING } from '@crewmap/shared/parking';
import { formatClock, formatDistance, formatMinutes } from '@crewmap/shared/units';
import { engine } from '../core/engine';
import { forgetParked, noteParked, shareParked, stopWalk, useParking, walkToParked } from '../core/parking';
import { useApp } from '../core/store';
import { useBackClose } from '../ui/useBackClose';
import { Button, Card, Field, H, KeyboardScroll, T } from '../ui/kit';
import { IconTile } from '../ui/screens-common/Icon';
import { ConfirmSheet } from '../ui/ConfirmSheet';
import { useNotice } from '../ui/useNotice';
import { useTheme } from '../ui/theme';

/** Tapped parked car (D67): when, where, how far; Walk there, a note, Forget, and an explicit share with the crew. */
export default function ParkedSheet() {
  const router = useRouter();
  const th = useTheme();
  const insets = useSafeAreaInsets();
  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
  useBackClose(close);
  const spot = useParking((s) => s.state.spot);
  const walking = useParking((s) => s.walk !== null);
  const fix = useCoarseFix();
  const crew = useApp((s) => s.circle);
  const [note, setNote] = useState(spot?.note ?? '');
  const [shared, setShared] = useState(false);
  const [forgetAsk, setForgetAsk] = useState(false);
  const { notice, attempt } = useNotice('top');
  const [leaving, setLeaving] = useState(false);
  useEffect(() => setNote(spot?.note ?? ''), [spot?.tripId]);
  if (!spot && leaving) return <View style={{ flexGrow: 1, backgroundColor: th.bg }} />;
  if (!spot) {
    return (
      <View style={{ flexGrow: 1, backgroundColor: th.bg, justifyContent: 'center', padding: 24, gap: 16 }}>
        <H>{t('park.title')}</H>
        <Button label={t('common.close')} onPress={close} />
      </View>
    );
  }
  const distM = fix ? haversineM(fix, spot) : null;
  const meta = [
    t('park.parkedAt', { time: formatClock(spot.at) }),
    distM !== null ? `${formatDistance(distM, lang())} · ${formatMinutes(distM / 1.3)}` : null,
  ].filter(Boolean).join(' · ');
  const saveNote = () => {
    return note.trim() !== spot.note ? noteParked(note) : Promise.resolve();
  };
  return (
    <>
    <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 16 }} keyboardShouldPersistTaps="handled">
      <Card style={{ gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <IconTile name="car" color={th.accent} size={46} />
          <View style={{ flex: 1, gap: 2 }}>
            <H>{spot.street ?? (spot.kind === 'lot' ? t('park.lot') : t('park.title'))}</H>
            <T soft numberOfLines={1}>{meta}</T>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            {walking ? (
              <Button testID="parked-walk-stop" kind="secondary" label={t('park.walkStop')} onPress={stopWalk} />
            ) : (
              <Button
                testID="parked-walk"
                icon="walk"
                label={t('park.walk')}
                disabled={!fix}
                onPress={() => {
                  if (!fix) return;
                  void walkToParked(useApp.getState().fix ?? fix).then(close);
                }}
              />
            )}
          </View>
          <View style={{ flex: 1 }}>
            <Button
              testID="parked-forget"
              kind="ghost"
              label={t('park.forget')}
              onPress={() => setForgetAsk(true)}
            />
          </View>
        </View>
        <Field
          testID="parked-note"
          label={t('park.note')}
          value={note}
          maxLength={PARKING.noteMax}
          onChangeText={setNote}
          onBlur={() => void saveNote()}
          onSubmitEditing={() => void saveNote()}
          returnKeyType="done"
        />
        {crew && (
          <Button
            testID="parked-share"
            kind="secondary"
            icon="users"
            label={t('park.shareWith', { crew: crew.name })}
            disabled={shared}
            onPress={() => {
              setShared(true);
              void attempt(() => saveNote().then(() => shareParked((thread, text) => engine.chat.send(thread, text), crew.id)), t('chat.failed')).then((ok) => {
                if (!ok) setShared(false);
              });
            }}
          />
        )}
      </Card>
    </KeyboardScroll>
    <ConfirmSheet
      visible={forgetAsk}
      title={t('park.forgetQ')}
      message={spot.note || undefined}
      confirmLabel={t('park.forget')}
      onCancel={() => setForgetAsk(false)}
      onConfirm={() => {
        setForgetAsk(false);
        setLeaving(true);
        void attempt(forgetParked).then((ok) => (ok ? close() : setLeaving(false)));
      }}
    />
    {notice}
    </>
  );
}
