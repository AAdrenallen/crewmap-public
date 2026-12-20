import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { staleDuplicates } from '../../core/crewRoles';
import { useApp } from '../../core/store';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { Chip, Toggle } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Group, ScreenHeader } from '../../ui/screens-common/Layout';
import { useTheme } from '../../ui/theme';

/**
 * D137 Edit crew (owner only): who can invite (and answer join requests while the owner is away), and removal of an
 * old device left behind by a reinstall (same name as a newer member).
 */
export default function CrewEdit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const lay = useLayoutMode();
  const crew = useApp((s) => s.crews.find((c) => c.id === id));
  const [confirm, setConfirm] = useState<{ name: string; deviceId: string } | null>(null);
  const st = engine.crews.manager(id)?.state ?? null;
  if (!crew || !st) return <View style={{ flex: 1, backgroundColor: th.bg }} />;
  // Full admins are not toggled here (their rights are wider than inviting).
  const members = [...st.members.values()].filter((m) => m.role === 'member' || m.scope === 'invite');
  const stale = staleDuplicates(members);
  const mgr = () => engine.crews.manager(id);

  return (
    <ScrollView style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 16, paddingBottom: insets.bottom + 30 }}>
      <ScreenHeader title={crew.name} />
      {crew.isOwner && members.length > 0 && (
        <Group title={t('crew.canInvite')} index={0}>
          {members.map((m) => (
            <View key={m.deviceId} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Toggle
                  testID={`inviter-${m.name}`}
                  label={m.name}
                  value={crew.inviters.includes(m.deviceId)}
                  onChange={(on) => void mgr()?.setInviter(m.deviceId, on).catch(() => undefined)}
                />
              </View>
              {stale.has(m.deviceId) && crew.isAdmin && (
                <Chip testID={`stale-${m.name}`} icon="alert" label={t('crew.oldDevice')} onPress={() => setConfirm({ name: m.name, deviceId: m.deviceId })} />
              )}
            </View>
          ))}
        </Group>
      )}
      <ConfirmSheet
        visible={!!confirm}
        title={confirm?.name ?? ''}
        confirmLabel={t('circle.remove')}
        onConfirm={() => {
          if (confirm) void mgr()?.remove(confirm.deviceId).catch(() => undefined);
          setConfirm(null);
        }}
        onCancel={() => setConfirm(null)}
      />
    </ScrollView>
  );
}
