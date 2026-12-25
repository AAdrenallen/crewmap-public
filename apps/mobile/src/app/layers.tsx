import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../core/engine';
import { useApp } from '../core/store';
import { H } from '../ui/kit';
import { pageX, useLayoutMode } from '../ui/layout';
import { MAP_CUSTOM_LEVELS } from '../ui/map/mapAppearance';
import { Block, ChoiceRow, Group, SwitchRow } from '../ui/screens-common/Layout';
import { radius, space, type, useTheme } from '../ui/theme';

/** What the map shows and how it looks (D152): the one place for it, opened from the map and from Settings → Map. */
export default function Layers() {
  const th = useTheme();
  const lay = useLayoutMode();
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const look = s.mapTheme ?? 'adaptive';
  return (
    <ScrollView nestedScrollEnabled style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: space(7), paddingBottom: space(8), gap: space(5) }}>
      <H style={{ marginLeft: space(1) }}>{t('layers.title')}</H>
      <Group>
        <SwitchRow testID="set-explore-map" icon="compass" label={t('set.exploreMap')} value={s.exploreMap} onChange={(v) => set({ exploreMap: v })} />
        <SwitchRow testID="set-map-pois" icon="store" label={t('set.mapPois')} value={s.mapPois} onChange={(v) => set({ mapPois: v })} />
        <SwitchRow testID="set-rain-radar" icon="rain" label={t('set.rainRadar')} value={s.rainRadar} onChange={(v) => set({ rainRadar: v })} />
      </Group>
      <Group>
        <ChoiceRow
          label={t('set.mapTheme')}
          testIDPrefix="map-theme-"
          value={look}
          onChange={(v) => set({ mapTheme: v })}
          options={[
            { key: 'adaptive', label: t('set.mapAdaptive') },
            { key: 'light', label: t('set.mapLight') },
            { key: 'dark', label: t('set.mapDark') },
            { key: 'custom', label: t('set.mapCustom') },
          ]}
        />
        {look === 'custom' && (
          <Block label={t('set.mapCustomLevel')}>
            <View style={styles.levels}>
              {MAP_CUSTOM_LEVELS.map((lvl) => {
                const active = (s.mapCustomLevel ?? 'dusk') === lvl.key;
                return (
                  <Pressable
                    key={lvl.key}
                    testID={`map-level-${lvl.key}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={t(lvl.labelKey)}
                    onPress={() => set({ mapCustomLevel: lvl.key })}
                    style={[styles.level, { backgroundColor: active ? th.accentSoft : 'transparent' }]}
                  >
                    <View style={styles.swatch}>
                      <View style={{ flex: 1, backgroundColor: lvl.swatch[0] }} />
                      <View style={{ flex: 1, backgroundColor: lvl.swatch[1] }} />
                    </View>
                    <Text numberOfLines={1} style={[type.caption, { color: active ? th.accent : th.text }]}>
                      {t(lvl.labelKey)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Block>
        )}
        {look === 'custom' && (
          <ChoiceRow
            label={t('set.mapCustomTone')}
            testIDPrefix="map-tone-"
            value={s.mapCustomTone ?? 'default'}
            onChange={(v) => set({ mapCustomTone: v })}
            options={[
              { key: 'default', label: t('set.mapToneDefault') },
              { key: 'faded', label: t('set.mapToneFaded') },
              { key: 'monochrome', label: t('set.mapToneMono') },
            ]}
          />
        )}
      </Group>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  levels: { flexDirection: 'row', flexWrap: 'wrap', gap: space(1) },
  level: { flexGrow: 1, minWidth: 60, minHeight: 56, alignItems: 'center', justifyContent: 'center', padding: space(1.5), borderRadius: radius.s, gap: space(1) },
  swatch: { width: 22, height: 22, borderRadius: 11, overflow: 'hidden' },
});
