import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { maskMapboxToken } from '@crewmap/shared/mapboxKey';
import { clearMapboxToken, hasMapboxToken, mapboxToken, saveMapboxToken } from '../../core/mapbox';
import { useApp } from '../../core/store';
import { Button, Card, Field, KeyboardScroll, ScreenHeader } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { type, useTheme } from '../../ui/theme';

export default function MapboxKeyScreen() {
  const th = useTheme();
  const lay = useLayoutMode();
  const insets = useSafeAreaInsets();
  const custom = useApp((s) => s.customMapboxKey);
  const trouble = useApp((s) => s.mapboxKeyTrouble);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const activeToken = mapboxToken();
  const masked = maskMapboxToken(activeToken);
  const statusText = custom
    ? `${t('mapboxKey.statusCustom')} (${masked})`
    : hasMapboxToken()
      ? `${t('mapboxKey.statusDefault')} (${masked})`
      : t('mapboxKey.statusNone');

  const onSave = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const trimmed = input.trim();
      if (trimmed.startsWith('pk.')) {
        try {
          const probe = await fetch(`https://api.mapbox.com/styles/v1/mapbox/streets-v12?access_token=${encodeURIComponent(trimmed)}`);
          if (probe.status === 401 || probe.status === 403) {
            setFeedback({ kind: 'err', text: t('mapboxKey.err.prefix') });
            return;
          }
        } catch {
          // Offline/transient network error: fall through to format check so offline save still works.
        }
      }
      const res = await saveMapboxToken(input);
      if (!res.ok) {
        setFeedback({ kind: 'err', text: t(`mapboxKey.err.${res.reason}`) });
        return;
      }
      setInput('');
      setFeedback({ kind: 'ok', text: t('mapboxKey.saved') });
    } catch (e) {
      setFeedback({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const onReset = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await clearMapboxToken();
      setInput('');
      setFeedback({ kind: 'ok', text: t('mapboxKey.resetDone') });
    } catch (e) {
      setFeedback({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardScroll
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 14, paddingBottom: insets.bottom + 30 }}
    >
      <ScreenHeader title={t('mapboxKey.title')} />

      <Card style={styles.card}>
        <Text testID="mapbox-key-status" style={[type.headline, { color: th.text }]}>
          {statusText}
        </Text>
        <Text style={[type.small, { color: trouble ? th.danger : th.textSoft }]}>
          {trouble ? t(`mapboxKey.trouble.${trouble}`) : t('mapboxKey.hint')}
        </Text>
      </Card>

      <Field
        testID="mapbox-key-input"
        label={t('mapboxKey.inputLabel')}
        placeholder={t('mapboxKey.placeholder')}
        value={input}
        onChangeText={(v) => {
          setInput(v);
          if (feedback) setFeedback(null);
        }}
        onClear={() => setInput('')}
        autoCapitalize="none"
        autoCorrect={false}
      />

      {feedback && (
        <Text
          testID="mapbox-key-feedback"
          style={[type.small, { color: feedback.kind === 'err' ? th.danger : th.ok, marginLeft: 4 }]}
        >
          {feedback.text}
        </Text>
      )}

      <View style={styles.actions}>
        <Button testID="mapbox-key-save" label={t('mapboxKey.save')} loading={busy} onPress={() => void onSave()} />
        {custom && (
          <Button
            testID="mapbox-key-clear"
            kind="secondary"
            label={t('mapboxKey.reset')}
            disabled={busy}
            onPress={() => void onReset()}
          />
        )}
      </View>
    </KeyboardScroll>
  );
}

const styles = StyleSheet.create({
  card: { gap: 6 },
  actions: { gap: 10 },
});
