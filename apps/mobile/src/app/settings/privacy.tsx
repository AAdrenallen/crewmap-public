import { useState } from 'react';
import { Alert, Share, StyleSheet, Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { Field, KeyboardScroll, ScreenHeader, Segmented } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Group, ListRow } from '../../ui/screens-common/Layout';
import { type, useTheme } from '../../ui/theme';

export default function PrivacySettings() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const retentionDays = useApp((x) => x.settings.retentionDays);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const [restoreKey, setRestoreKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [keyShown, setKeyShown] = useState<string | null>(null);
  const [delAsk, setDelAsk] = useState(false);
  /** A shorter retention deletes data at once (D144): confirm first. */
  const [shorter, setShorter] = useState<number | null>(null);
  const keyShort = restoreKey.trim().length < 40;

  const pickRetention = (days: number) => {
    if (days < retentionDays) setShorter(days);
    else if (days !== retentionDays) set({ retentionDays: days });
  };

  const fail = (title: string, e: unknown) => Alert.alert(title, e instanceof Error ? e.message : String(e));

  const backup = async () => {
    setBusy(true);
    try {
      const { file, recoveryKey } = await engine.exportBackup();
      setKeyShown(recoveryKey);
      await Share.share(platform.os === 'ios' ? { url: file.uri } : { url: file.uri, message: file.uri });
    } catch (e) {
      fail(t('set.backup'), e);
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (res.canceled || !res.assets[0]) return;
    const picked = new File(res.assets[0].uri);
    setBusy(true);
    try {
      await engine.importBackup(picked, restoreKey);
      setRestoreKey('');
    } catch (e) {
      fail(t('set.restore'), e);
    } finally {
      try {
        picked.delete();
      } catch {
        /* ignore */
      }
      setBusy(false);
    }
  };

  return (
    <>
      <KeyboardScroll
        style={{ backgroundColor: th.bg }}
        contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 18, paddingBottom: insets.bottom + 32 }}
      >
        <ScreenHeader title={t('set.sub.privacy')} />

        <Group>
          <View style={styles.inset}>
            <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.retention')}</Text>
            <Segmented
              value={String(retentionDays)}
              onChange={(v) => pickRetention(Number(v))}
              options={['7', '30', '90', '365'].map((d) => ({ key: d, label: t('set.days', { n: d }) }))}
            />
            <Text style={[type.caption, { color: th.textSoft }]}>{t('set.retentionNote')}</Text>
          </View>
          <ListRow icon="cloud" tint={th.accent} label={t('set.backup')} onPress={busy ? undefined : () => void backup()} />
          <View style={styles.inset}>
            <Field label={t('set.recoveryKey')} value={restoreKey} onChangeText={setRestoreKey} autoCapitalize="none" autoCorrect={false} />
            {keyShort && <Text style={[type.caption, { color: th.textSoft }]}>{t('set.restoreShort')}</Text>}
          </View>
          <ListRow
            icon="download"
            tint={th.accent}
            label={t('set.restore')}
            onPress={keyShort || busy ? undefined : () => void restore()}
            last
          />
        </Group>

        <Group title={t('set.dangerZone')}>
          <ListRow testID="set-delete" icon="trash" danger label={t('set.delete')} onPress={() => setDelAsk(true)} last />
        </Group>
      </KeyboardScroll>

      <ConfirmSheet
        visible={keyShown !== null}
        title={t('set.recoveryKey')}
        message={keyShown ?? ''}
        confirmLabel={t('circle.share')}
        destructive={false}
        onConfirm={() => {
          void Share.share({ message: keyShown ?? '' });
          setKeyShown(null);
        }}
        onCancel={() => setKeyShown(null)}
      />
      <ConfirmSheet
        visible={shorter !== null}
        title={t('set.retentionAsk', { n: shorter ?? 0 })}
        message={t('set.retentionAskBody')}
        confirmLabel={t('set.retentionAskOk')}
        onConfirm={() => {
          if (shorter !== null) set({ retentionDays: shorter });
          setShorter(null);
        }}
        onCancel={() => setShorter(null)}
      />
      <ConfirmSheet
        visible={delAsk}
        title={t('set.delete')}
        confirmLabel={t('set.deleteConfirm')}
        onConfirm={() => {
          setDelAsk(false);
          void engine.deleteAccount().then(() => router.replace('/onboarding'));
        }}
        onCancel={() => setDelAsk(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  inLabel: { fontSize: 13, fontWeight: '600' },
});
