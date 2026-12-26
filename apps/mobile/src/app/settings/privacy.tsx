import { useRef, useState } from 'react';
import { Alert, Share, Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File } from 'expo-file-system';
import { useRouter } from 'expo-router';
import { platform } from '@crewmap/platform';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { afterModal } from '../../ui/afterModal';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { deliverBackup } from '../../ui/backupFile';
import { Button, Field, Segmented } from '../../ui/kit';
import { Block, Fold, Group, ListRow, Page } from '../../ui/screens-common/Layout';
import { useNotice } from '../../ui/useNotice';
import { type, useTheme } from '../../ui/theme';

export default function PrivacySettings() {
  const router = useRouter();
  const th = useTheme();
  const retentionDays = useApp((x) => x.settings.retentionDays);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const [restoreKey, setRestoreKey] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [keyShown, setKeyShown] = useState<string | null>(null);
  /** Key of the backup just saved: without it the file cannot be opened. */
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [delAsk, setDelAsk] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { notice, show, attempt } = useNotice();
  /** A shorter retention deletes data at once (D144): confirm first. */
  const [shorter, setShorter] = useState<number | null>(null);
  const keyShort = restoreKey.trim().length < 40;

  const pickRetention = (days: number) => {
    if (days < retentionDays) setShorter(days);
    else if (days !== retentionDays) set({ retentionDays: days });
  };

  const fail = (title: string, e: unknown) => Alert.alert(title, e instanceof Error ? e.message : String(e));

  const backup = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const { file, recoveryKey } = await engine.exportBackup();
      // Keep the recovery key reachable on iOS before opening Share.share: if a share extension hangs or cancels
      // after saving, the user must never lose the key for their encrypted backup.
      if (platform.os === 'ios') {
        setLastKey(recoveryKey);
        busyRef.current = false;
        setBusy(false);
      }
      const saved = await deliverBackup(file, {
        ios: platform.os === 'ios',
        share: async (url) => (await Share.share({ url })).action !== Share.dismissedAction,
        pickFolder: () => Directory.pickDirectoryAsync(),
      });
      if (!saved) return;
      setLastKey(recoveryKey);
      afterModal(() => setKeyShown(recoveryKey));
    } catch (e) {
      fail(t('set.backup'), e);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const restore = async () => {
    let res: DocumentPicker.DocumentPickerResult;
    try {
      res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    } catch {
      return show(t('err.title'), 'danger');
    }
    if (res.canceled || !res.assets[0]) return;
    const picked = new File(res.assets[0].uri);
    setBusy(true);
    try {
      await engine.importBackup(picked, restoreKey);
      setRestoreKey('');
      show(t('set.restored'));
    } catch {
      show(t('set.restoreFailed'), 'danger');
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
    <View style={{ flex: 1 }}>
      <Page title={t('set.sub.privacy')}>
        <Group>
          <Block label={t('set.retention')}>
            <Segmented
              testIDPrefix="retention-"
              value={String(retentionDays)}
              onChange={(v) => pickRetention(Number(v))}
              options={['7', '30', '90', '365'].map((d) => ({ key: d, label: t('set.days', { n: d }) }))}
            />
            <Text style={[type.caption, { color: th.textSoft }]}>{t('set.retentionNote')}</Text>
          </Block>
        </Group>

        <Group>
          <ListRow testID="set-backup" label={t('set.backup')} disabled={busy} onPress={() => void backup()} />
          {lastKey !== null && <ListRow testID="set-backup-key" label={t('set.recoveryKey')} onPress={() => setKeyShown(lastKey)} />}
          <Fold testID="set-restore-open" label={t('set.restore')}>
            <Block>
              <Field testID="set-restore-key" label={t('set.recoveryKey')} value={restoreKey} onChangeText={setRestoreKey} autoCapitalize="none" autoCorrect={false} />
              {keyShort && <Text style={[type.caption, { color: th.textSoft }]}>{t('set.restoreShort')}</Text>}
              <Button testID="set-restore" kind="secondary" label={t('set.restore')} disabled={keyShort || busy} onPress={() => void restore()} />
            </Block>
          </Fold>
        </Group>

        <Group>
          <ListRow testID="set-delete" danger disabled={deleting} label={t('set.delete')} onPress={() => setDelAsk(true)} />
        </Group>
      </Page>

      <ConfirmSheet
        visible={keyShown !== null}
        title={t('set.recoveryKey')}
        message={keyShown ?? ''}
        confirmLabel={t('circle.share')}
        destructive={false}
        onConfirm={() => {
          // Comes back when nothing was sent; the row under Backup opens it again until this screen is left.
          const key = keyShown;
          if (!key) return;
          if (platform.os === 'android') setKeyShown(null);
          void Share.share({ message: key }).then(
            (r) => r.action === Share.dismissedAction && afterModal(() => setKeyShown(key)),
            () => afterModal(() => setKeyShown(key)),
          );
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
          setDeleting(true);
          void attempt(() => engine.deleteAccount()).then((ok) => {
            setDeleting(false);
            if (ok) router.replace('/onboarding');
          });
        }}
        onCancel={() => setDelAsk(false)}
      />
      {notice}
    </View>
  );
}
