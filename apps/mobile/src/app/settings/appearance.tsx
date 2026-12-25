import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { t, type Lang } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { LANGS } from '../../ui/langs';
import { Block, ChoiceRow, Group, ListRow, Page } from '../../ui/screens-common/Layout';
import { APP_THEMES, radius, space, type, useTheme } from '../../ui/theme';

export default function AppearanceSettings() {
  const router = useRouter();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  return (
    <Page title={t('set.appearance')}>
      <Group>
        <ListRow testID="set-avatar" icon="user" label={t('onb.avatar')} onPress={() => router.push('/avatar')} />
        <ListRow testID="set-ride" icon="car" label={t('avatar.car')} onPress={() => router.push({ pathname: '/avatar', params: { tab: 'car' } })} />
      </Group>
      <Group>
        <ChoiceRow label={t('set.textLang')} testIDPrefix="custom-text-lang-" value={s.lang} onChange={(v: Lang) => set({ lang: v })} options={LANGS} />
        <Block label={t('set.appTheme')}>
          <View style={styles.grid}>
            {APP_THEMES.map((item) => {
              const active = (s.appTheme ?? 'electric') === item.id;
              return (
                <Pressable
                  key={item.id}
                  testID={`app-theme-${item.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={t(item.labelKey)}
                  onPress={() => set({ appTheme: item.id })}
                  style={[styles.card, { backgroundColor: active ? th.accentSoft : 'transparent' }]}
                >
                  <View style={styles.swatch}>
                    {item.swatch.map((c) => (
                      <View key={c} style={{ flex: 1, backgroundColor: c }} />
                    ))}
                  </View>
                  <Text numberOfLines={1} style={[type.caption, { color: active ? th.accent : th.text }]}>
                    {t(item.labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Block>
      </Group>
    </Page>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space(1) },
  card: { flexBasis: '31%', flexGrow: 1, minHeight: 64, borderRadius: radius.s, paddingVertical: space(2.5), paddingHorizontal: space(2), alignItems: 'center', gap: space(1.5) },
  swatch: { width: 38, height: 20, borderRadius: radius.s, overflow: 'hidden', flexDirection: 'row' },
});
