import { useEffect, useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { staleDuplicates } from '../../core/crewRoles';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { useNotice } from '../../ui/useNotice';
import { Button, EmptyState, Field, Toast } from '../../ui/kit';
import { Block, Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';
import { space } from '../../ui/theme';

const UNDO_MS = 6_000;

/**
 * Edit crew (D137, D152): rename (admin), who can invite (owner), remove people or the old device left behind by a
 * reinstall (admin), and leave (everyone).
 */
export default function CrewEdit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const crew = useApp((s) => s.crews.find((c) => c.id === id));
  const me = useApp((s) => s.me?.deviceId);
  const [confirm, setConfirm] = useState<{ title: string; message?: string; label: string; run: () => void } | null>(null);
  const [name, setName] = useState(crew?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<{ prev: string; name: string } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);
  const { notice, show, attempt } = useNotice();
  const [leaving, setLeaving] = useState(false);
  const mgr = () => engine.crews.manager(id);
  const st = mgr()?.state ?? null;
  // Left, or removed by an admin while this is open: keep the header, so there is a way back.
  if (!crew || !st) return <Page title={t('crew.edit')}>{leaving ? null : <EmptyState testID="crew-gone" icon="crew" title={t('common.gone')} />}</Page>;

  const all = [...st.members.values()];
  // Full admins are not toggled here (their rights are wider than inviting).
  const invitable = all.filter((m) => m.role === 'member' || m.scope === 'invite');
  const stale = staleDuplicates(invitable);
  const removable = crew.isAdmin ? all.filter((m) => m.deviceId !== me && m.deviceId !== crew.ownerId) : [];

  const rename = async () => {
    const n = name.trim();
    const prev = crew.name;
    if (!n || n === prev) return;
    // The undo toast sits at the bottom, where the keyboard is.
    Keyboard.dismiss();
    setBusy(true);
    try {
      await engine.crews.rename(id, n);
      setUndo({ prev, name: n });
    } catch {
      show(t('err.title'), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <Page title={t('crew.edit')}>
        {crew.isAdmin && (
          <Group>
            <Block>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Field testID="crew-rename" label={t('onb.crewName')} hideLabel value={name} onChangeText={setName} onSubmitEditing={() => void rename()} returnKeyType="done" />
                </View>
                <Button testID="crew-name-save" kind="secondary" loading={busy} disabled={!name.trim() || name.trim() === crew.name} label={t('common.save')} onPress={() => void rename()} />
              </View>
            </Block>
          </Group>
        )}
        {crew.isOwner && invitable.length > 0 && (
          <Group title={t('crew.canInvite')}>
            {invitable.map((m) => (
              <SwitchRow key={m.deviceId} testID={`inviter-${m.name}`} label={m.name} value={crew.inviters.includes(m.deviceId)} onChange={(on) => void attempt(() => mgr()?.setInviter(m.deviceId, on))} />
            ))}
          </Group>
        )}
        {removable.length > 0 && (
          <Group title={t('circle.remove')}>
            {removable.map((m) => (
              <ListRow
                key={m.deviceId}
                testID={`remove-${m.name}`}
                icon="trash"
                label={m.name}
                value={stale.has(m.deviceId) ? t('crew.oldDevice') : undefined}
                onPress={() => setConfirm({ title: m.name, label: t('circle.remove'), run: () => void attempt(() => mgr()?.remove(m.deviceId)) })}
              />
            ))}
          </Group>
        )}
        <Group>
          <ListRow
            testID="crew-leave"
            danger
            label={t('crew.leave')}
            onPress={() =>
              setConfirm({
                title: t('crew.leave'),
                message: t('crew.leaveConfirm', { name: crew.name }),
                label: t('crew.leave'),
                run: () => {
                  setLeaving(true);
                  void attempt(() => engine.crews.leave(id)).then((ok) => {
                    if (!ok) return setLeaving(false);
                    if (!nav.isFocused()) return;
                    if (router.canGoBack()) router.back();
                    else router.replace('/crew');
                  });
                },
              })
            }
          />
        </Group>
      </Page>
      <ConfirmSheet
        visible={!!confirm}
        title={confirm?.title ?? ''}
        message={confirm?.message}
        confirmLabel={confirm?.label ?? ''}
        onConfirm={() => {
          const c = confirm;
          setConfirm(null);
          c?.run();
        }}
        onCancel={() => setConfirm(null)}
      />
      {undo && (
        <Toast
          testID="crew-rename-undo"
          message={`${t('crew.renamed', { name: undo.name })} · ${t('common.undo')}`}
          style={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 20 }}
          onPress={() => {
            void attempt(() => engine.crews.rename(id, undo.prev));
            setName(undo.prev);
            setUndo(null);
          }}
        />
      )}
      {notice}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space(2.5) },
});
