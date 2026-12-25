import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../core/engine';
import { useApp } from '../core/store';
import { ActionTiles, Bouncy, Icon } from '../ui/kit';
import { pageX, useLayoutMode } from '../ui/layout';
import { AvatarStill } from '../ui/map/Sprites';
import { Group, ListRow, SwitchRow } from '../ui/screens-common/Layout';
import { space, type, useTheme } from '../ui/theme';

/** Everything that is mine (D152): look, ghost mode, stats, drives, places, memories, settings. Opened by the avatar on the map. */
export default function Menu() {
  const router = useRouter();
  const th = useTheme();
  const lay = useLayoutMode();
  const me = useApp((s) => s.me);
  const ghost = useApp((s) => s.settings.ghost);
  /** The menu gives way to the screen it opens, so going back lands on the map. */
  const go = (href: Href) => () => router.replace(href);
  return (
    <ScrollView nestedScrollEnabled style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: space(6), paddingBottom: space(8), gap: space(4) }}>
      {me && (
        <Bouncy testID="menu-avatar" accessibilityLabel={`${me.name}, ${t('onb.avatar')}`} onPress={go('/avatar')} style={styles.me}>
          <View style={[styles.avatar, { backgroundColor: th.cardAlt }]}>
            <AvatarStill avatar={me.avatar} size={52} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[type.title, { color: th.text }]} numberOfLines={1}>
              {me.name}
            </Text>
            <Text style={[type.small, { color: th.textSoft }]}>{t('onb.avatar')}</Text>
          </View>
          <Icon name="chevronRight" size={18} color={th.textFaint} />
        </Bouncy>
      )}
      <ActionTiles
        items={[
          { key: 'stats', testID: 'open-stats', icon: 'trophy', label: t('stats.title'), onPress: go('/stats') },
          { key: 'trips', testID: 'open-trips', icon: 'car', label: t('trips.title'), onPress: go('/trips') },
          { key: 'places', testID: 'open-places', icon: 'pin', label: t('places.title'), onPress: go('/places') },
          { key: 'memories', testID: 'menu-memories', icon: 'heart', label: t('mem.title'), onPress: go('/memories') },
        ]}
      />
      <Group>
        <SwitchRow testID="menu-ghost" icon="ghost" label={t('set.ghost')} value={ghost} onChange={(v) => void engine.saveSettings({ ghost: v })} />
        <ListRow testID="menu-drive-along" icon="users" label={t('da.title')} onPress={go('/drive-along')} />
        <ListRow testID="open-settings" icon="settings" label={t('set.title')} onPress={go('/settings')} />
      </Group>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  me: { flexDirection: 'row', alignItems: 'center', gap: space(3.5), paddingHorizontal: space(1), minHeight: 64 },
  avatar: { width: 60, height: 60, borderRadius: 30, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
});
